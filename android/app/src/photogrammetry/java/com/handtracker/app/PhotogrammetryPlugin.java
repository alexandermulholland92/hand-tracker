package com.handtracker.app;

import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * PhotogrammetryPlugin: a 3D model built on the phone itself with COLMAP 3.11.1 and OpenMVS 2.4.0, as a computer builds one
 * (electron/photogrammetry.js; cluster/node/modules/jobs.py), not in the browser (the user, 2026-12-10: "why can't phones
 * make and render 3d models right from the app instead of colmap in this browser?", then "Native COLMAP on Android").
 * Their Android builds (.github/workflows/android-photogrammetry.yml: libcolmap.so, libopenmvs.so, with the NDK's
 * libomp.so and libc++_shared.so) are in the app as its native libraries (src/photogrammetry/jniLibs), so Android
 * unpacks them where it lets programs run (nativeLibraryDir: an app's own files can't be run, Android 10 on). Hand
 * Tracker and 3D Models have it (registered by name in MainActivity), on 64- and 32-bit ARM phones.
 *   tools() -> { ready, why, threads }
 *   start() -> { id }                                    a build's folder (in the app's cache)
 *   addImage({ id, name, data (base64) }) -> {}          one picture (JPEG)
 *   build({ id, splats }) -> { ok, files: [{ name, path }], images, registered, seconds, upright } | { ok: false, error, log }
 *        (its files read by the page from their paths; "progress" events { id, stage, progress 0..1, message } meanwhile)
 *        splats: Gaussian splats trained this many steps instead of OpenMVS's mesh (the user, 2026-12-10: "start on the
 *        phone splats", "Brush in the app": Brush's trainer, libbrush.so, .github/workflows/brush-android.yml, on the
 *        phone's graphics through Vulkan) -> { ok, splats (its PLY's path), cameras, views (COLMAP's cameras.bin and
 *        images.bin, the splats' frame), steps, images, registered, seconds, upright }; the page makes the mesh
 *   cancel({ id }), finish({ id }) (its folder deleted)
 */
@CapacitorPlugin(name = "Photogrammetry")
public class PhotogrammetryPlugin extends Plugin {
    private static final int MAX_SIZE = 1600;      // (the pictures used up to this big, as on a computer)
    private static final int MODEL_FACES = 200000; // (the mesh: at most this many triangles)
    // (Brush's pictures at most this big. On the LG Wing (Adreno 620), 2026-12-10: Brush's image-loss kernels, written
    // for Apple's chips, took ~650 ms of each step, and at full size long enough for Android to reset the graphics
    // ("Device is lost"); with them split into plain passes (.github/brush-split-ssim.py on branch brush-android) a step
    // at 640 takes ~0.1 s: Quick ~8 min, Best ~50 min there)
    private static final int SPLAT_SIZE = 640;
    private static final Pattern PLACED = Pattern.compile("Registered images:\\s*(\\d+)", Pattern.CASE_INSENSITIVE);

    private final Object lock = new Object();
    private Process running;
    private String runningId;
    private boolean cancelled;

    private File libs() {
        return new File(getContext().getApplicationInfo().nativeLibraryDir);
    }

    private File colmap() {
        return new File(libs(), "libcolmap.so");
    }

    private File openmvs() {
        return new File(libs(), "libopenmvs.so");
    }

    // Brush's trainer where it isn't one of the app's own libraries: Hand Tracker's APK leaves it out to be smaller (the
    // user, 2026-12-12: "optimize the code so that the apk for hand tracker isn't so large"; 3D Models' has it), so a
    // 64-bit phone downloads it the first time it builds splats, and keeps it (AppParts.java): the zip on the
    // photogrammetry-tools-android-1 pre-release, its size and SHA-256 as scripts/get-photogrammetry-android.js has them
    // (which checks these against its own). Android 10 on lets an app run no program from its own files, so there it's
    // run through the system's loader (/system/bin/linker64), which loads it as a library is loaded.
    static final String BRUSH_URL = "https://github.com/alexandermulholland92/hand-tracker/releases/download/photogrammetry-tools-android-1/brush-android-arm64-v8a.zip";
    static final String BRUSH_SHA256 = "1cc996c3c7a677c44dc7feea6155abd0ea1c36eb3e9f4e3c438b541c3fb8f4ac";
    static final long BRUSH_SIZE = 58353352L;
    private static final String LINKER64 = "/system/bin/linker64";

    private File brushHere() {
        return new File(libs(), "libbrush.so");
    }

    // Whether this phone can train splats: Brush is in the app, or it can be downloaded (a 64-bit ARM phone running the
    // app's 64-bit build; Brush is built for those only).
    private boolean splatsPossible() {
        return brushHere().isFile()
                || (android.os.Process.is64Bit() && Arrays.asList(android.os.Build.SUPPORTED_64_BIT_ABIS).contains("arm64-v8a") && new File(LINKER64).exists());
    }

    // How Brush is started: the app's own copy, else the downloaded one (downloaded now if it isn't here yet).
    private List<String> brush(String id) throws Exception {
        if (brushHere().isFile()) return new ArrayList<>(Arrays.asList(brushHere().getAbsolutePath()));
        if (!AppParts.have(getContext(), "brush", BRUSH_SHA256)) say(id, "download", 0.0, "Downloading Brush's trainer (" + BRUSH_SIZE / 1048576 + " MB, the first time only)…");
        File dir = AppParts.get(getContext(), "brush", BRUSH_URL, BRUSH_SHA256, BRUSH_SIZE, (got, size) ->
                say(id, "download", 0.03 * got / (double) Math.max(1, size), "Downloading Brush's trainer: " + got / 1048576 + " of " + size / 1048576 + " MB (the first time only)…"));
        File lib = new File(dir, "libbrush.so");
        if (!lib.isFile()) throw new Exception("Brush's download has no libbrush.so.");
        if (android.os.Build.VERSION.SDK_INT >= 29) return new ArrayList<>(Arrays.asList(LINKER64, lib.getAbsolutePath()));
        //noinspection ResultOfMethodCallIgnored
        lib.setExecutable(true, true);
        return new ArrayList<>(Arrays.asList(lib.getAbsolutePath()));
    }

    private File root() {
        return new File(getContext().getCacheDir(), "photogrammetry");
    }

    private File dir(String id) {
        return id != null && id.matches("[0-9a-f]{8,40}") ? new File(root(), id) : null;
    }

    // How small OpenMVS makes its depth maps (1: half the pictures' size, 2: a quarter, 3: an eighth): the most detail
    // that fits in half the memory free now (about 64 bytes a pixel, every picture's at once; 2026-12-10: the LG Wing's
    // app crashed there at half size with 90 pictures). As a computer's (electron/photogrammetry.js denseLevel).
    private int denseLevel(int pictures) {
        android.app.ActivityManager am = (android.app.ActivityManager) getContext().getSystemService(android.content.Context.ACTIVITY_SERVICE);
        android.app.ActivityManager.MemoryInfo mi = new android.app.ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        double pixels = MAX_SIZE * (double) MAX_SIZE * 0.75;
        for (int level = 1; level < 3; level++) if (pictures * (pixels / Math.pow(4, level)) * 64 <= mi.availMem / 2.0) return level;
        return 3;
    }

    private static int threads() {
        return Math.max(1, Runtime.getRuntime().availableProcessors());
    }

    @PluginMethod
    public void tools(PluginCall call) {
        JSObject r = new JSObject();
        boolean ready = colmap().isFile() && openmvs().isFile();
        r.put("ready", ready);
        r.put("why", ready ? "" : "COLMAP and OpenMVS aren't in this build of the app for this phone's processor");
        r.put("threads", threads());
        r.put("splats", ready && splatsPossible());
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) {
        String id = UUID.randomUUID().toString().replace("-", "").substring(0, 12);
        File images = new File(dir(id), "images");
        if (!images.mkdirs()) {
            call.reject("Couldn't make the build's folder.");
            return;
        }
        JSObject r = new JSObject();
        r.put("id", id);
        call.resolve(r);
    }

    @PluginMethod
    public void addImage(PluginCall call) {
        File d = dir(call.getString("id"));
        String name = call.getString("name", "");
        String data = call.getString("data");
        if (d == null || !d.isDirectory() || data == null || !name.matches("[A-Za-z0-9_.-]{1,64}\\.(jpe?g|png)")) {
            call.reject("No such build, or not a picture.");
            return;
        }
        try (OutputStream out = new FileOutputStream(new File(d, "images/" + name))) {
            out.write(Base64.decode(data, Base64.DEFAULT));
        } catch (IOException e) {
            call.reject("Couldn't keep the picture: " + e.getMessage());
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id");
        synchronized (lock) {
            if (id != null && id.equals(runningId)) {
                cancelled = true;
                if (running != null) running.destroy();
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void finish(PluginCall call) {
        File d = dir(call.getString("id"));
        if (d != null) delete(d);
        call.resolve();
    }

    private static void delete(File f) {
        File[] in = f.listFiles();
        if (in != null) for (File c : in) delete(c);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    @PluginMethod
    public void build(PluginCall call) {
        String id = call.getString("id");
        File d = dir(id);
        if (d == null || !d.isDirectory()) {
            call.reject("No such build.");
            return;
        }
        int steps = Math.max(0, call.getInt("splats", 0));
        if (steps > 0 && !splatsPossible()) {
            call.reject("Splats aren't in this build of the app for this phone's processor.");
            return;
        }
        synchronized (lock) {
            if (runningId != null) {
                call.reject("A model is being built on this phone already.");
                return;
            }
            runningId = id;
            cancelled = false;
        }
        new Thread(() -> {
            JSObject r;
            try {
                r = run(id, d, steps);
            } catch (Exception e) {
                r = new JSObject();
                r.put("ok", false);
                boolean stopped;
                synchronized (lock) {
                    stopped = cancelled;
                }
                r.put("error", stopped ? "Stopped." : e.getMessage());
                r.put("log", new File(d, "build.log").getAbsolutePath());
            } finally {
                synchronized (lock) {
                    runningId = null;
                    running = null;
                }
            }
            call.resolve(r);
        }, "photogrammetry").start();
    }

    private void say(String id, String stage, double progress, String message) {
        JSObject p = new JSObject();
        p.put("id", id);
        p.put("stage", stage);
        p.put("progress", progress);
        p.put("message", message);
        notifyListeners("progress", p);
    }

    interface Lines {
        void line(String l);
    }

    // One of the programs, its output into the build's log (and each line to `each`); an error with its last lines when
    // it fails.
    private void exec(File d, File cwd, List<String> args, String what, Lines each) throws Exception {
        synchronized (lock) {
            if (cancelled) throw new Exception("Stopped.");
        }
        ProcessBuilder pb = new ProcessBuilder(args).directory(cwd).redirectErrorStream(true);
        Map<String, String> env = pb.environment();
        env.put("LD_LIBRARY_PATH", libs().getAbsolutePath());
        env.put("TMPDIR", getContext().getCacheDir().getAbsolutePath());
        env.put("HOME", d.getAbsolutePath());
        // (Brush's compiled GPU kernels kept between builds: cubecl's cache, in the app's cache folder)
        env.put("XDG_CACHE_HOME", getContext().getCacheDir().getAbsolutePath());
        Process p = pb.start();
        synchronized (lock) {
            running = p;
        }
        ArrayList<String> tail = new ArrayList<>();
        try (OutputStream log = new FileOutputStream(new File(d, "build.log"), true);
             BufferedReader in = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            log.write(("\n===== " + String.join(" ", args) + "\n").getBytes(StandardCharsets.UTF_8));
            for (String l; (l = in.readLine()) != null; ) {
                log.write((l + "\n").getBytes(StandardCharsets.UTF_8));
                tail.add(l);
                if (tail.size() > 6) tail.remove(0);
                if (each != null) each.line(l);
            }
        }
        int code = p.waitFor();
        synchronized (lock) {
            running = null;
            if (cancelled) throw new Exception("Stopped.");
        }
        if (code != 0) throw new Exception(what + " stopped (" + code + "): " + String.join(" / ", tail));
    }

    private static int placed(String analyzerOutput) {
        Matcher m = PLACED.matcher(analyzerOutput);
        return m.find() ? Integer.parseInt(m.group(1)) : 0;
    }

    private JSObject run(String id, File d, int steps) throws Exception {
        long t0 = System.currentTimeMillis();
        String c = colmap().getAbsolutePath(), m = openmvs().getAbsolutePath(), T = String.valueOf(threads());
        File images = new File(d, "images");
        String[] names = images.list();
        int count = names == null ? 0 : names.length;
        if (count < 3) throw new Exception("Too few pictures.");
        // (Brush got first where it's downloaded: a phone that can't download it finds out before COLMAP's long steps)
        List<String> brushCmd = steps > 0 ? brush(id) : null;
        String db = new File(d, "database.db").getAbsolutePath();
        File sparse = new File(d, "sparse"), dense = new File(d, "dense");
        //noinspection ResultOfMethodCallIgnored
        sparse.mkdirs();

        final int[] seen = {0};
        say(id, "features", 0.03, "COLMAP: finding features (on this phone)…");
        exec(d, d, Arrays.asList(c, "feature_extractor", "--database_path", db, "--image_path", images.getAbsolutePath(),
                "--ImageReader.single_camera", "1", "--ImageReader.camera_model", "SIMPLE_RADIAL", "--SiftExtraction.use_gpu", "0",
                "--SiftExtraction.num_threads", T, "--SiftExtraction.max_image_size", String.valueOf(MAX_SIZE)), "COLMAP's features", (l) -> {
            if (l.matches("(?i).*(Processed file|Image #?\\d+).*")) {
                seen[0]++;
                say(id, "features", 0.03 + 0.15 * Math.min(1.0, seen[0] / (double) count), "COLMAP: finding features: " + Math.min(seen[0], count) + " of " + count);
            }
        });
        Pattern block = Pattern.compile("\\[(\\d+)/(\\d+)");
        List<String> match = new ArrayList<>(Arrays.asList(c, count <= 200 ? "exhaustive_matcher" : "sequential_matcher", "--database_path", db,
                "--SiftMatching.use_gpu", "0", "--SiftMatching.num_threads", T));
        if (count > 200) match.addAll(Arrays.asList("--SequentialMatching.overlap", "20"));
        say(id, "matching", 0.18, "COLMAP: matching the pictures…");
        exec(d, d, match, "COLMAP's matching", (l) -> {
            Matcher b = block.matcher(l);
            if (b.find()) say(id, "matching", 0.18 + 0.17 * Integer.parseInt(b.group(1)) / Math.max(1.0, Integer.parseInt(b.group(2))), "COLMAP: matching the pictures…");
        });
        say(id, "mapping", 0.36, "COLMAP: placing the cameras…");
        exec(d, d, Arrays.asList(c, "mapper", "--database_path", db, "--image_path", images.getAbsolutePath(), "--output_path", sparse.getAbsolutePath(),
                "--Mapper.num_threads", T), "COLMAP's mapper", null);
        // (the model with the most pictures placed)
        File best = null;
        int most = 0;
        File[] models = sparse.listFiles();
        for (File f : models == null ? new File[0] : models) {
            if (!f.isDirectory()) continue;
            StringBuilder out = new StringBuilder();
            try {
                exec(d, d, Arrays.asList(c, "model_analyzer", "--path", f.getAbsolutePath()), "COLMAP's model analyzer", (l) -> out.append(l).append('\n'));
            } catch (Exception e) {
                if ("Stopped.".equals(e.getMessage())) throw e;
                continue;
            }
            int n = placed(out.toString());
            if (n > most) {
                most = n;
                best = f;
            }
        }
        if (best == null || most < 3) throw new Exception("COLMAP couldn't work out where the pictures were taken: film the object all round, slowly, in sharp focus.");
        say(id, "upright", 0.45, "COLMAP: standing it upright…");
        File aligned = new File(d, "aligned");
        //noinspection ResultOfMethodCallIgnored
        aligned.mkdirs();
        boolean upright;
        try {
            exec(d, d, Arrays.asList(c, "model_orientation_aligner", "--image_path", images.getAbsolutePath(), "--input_path", best.getAbsolutePath(),
                    "--output_path", aligned.getAbsolutePath(), "--method", "IMAGE-ORIENTATION"), "COLMAP's upright", null);
            upright = new File(aligned, "images.bin").isFile();
        } catch (Exception e) {
            if ("Stopped.".equals(e.getMessage())) throw e;
            upright = false;
        }
        File use = upright ? aligned : best;
        exec(d, d, Arrays.asList(c, "image_undistorter", "--image_path", images.getAbsolutePath(), "--input_path", use.getAbsolutePath(),
                "--output_path", dense.getAbsolutePath(), "--output_type", "COLMAP", "--max_image_size", String.valueOf(MAX_SIZE)), "COLMAP's undistorter", null);
        if (steps > 0) return splats(id, d, dense, steps, count, most, upright, t0, brushCmd);
        List<String> P = Arrays.asList("--process-priority", "0", "--max-threads", T, "-w", dense.getAbsolutePath());
        say(id, "scene", 0.5, "OpenMVS: reading COLMAP's cameras…");
        exec(d, dense, with(Arrays.asList(m, "InterfaceCOLMAP", "-i", dense.getAbsolutePath(), "-o", new File(dense, "scene.mvs").getAbsolutePath(),
                "--image-folder", new File(dense, "images").getAbsolutePath()), P), "OpenMVS's scene", null);
        final int placedN = most;
        final long[] told = {0};
        say(id, "dense", 0.52, "OpenMVS: each picture's depth…");
        exec(d, dense, with(Arrays.asList(m, "DensifyPointCloud", "-i", "scene.mvs", "-o", "scene_dense.mvs", "--resolution-level", String.valueOf(denseLevel(most)),
                "--number-views", "4", "--iters", "2", "--geometric-iters", "1"), P), "OpenMVS's dense points", (l) -> {
            // (the depth maps made so far counted, every 2 s at most)
            long now = System.currentTimeMillis();
            if (now - told[0] < 2000) return;
            told[0] = now;
            String[] made = dense.list((dir, n) -> n.matches("(?i)depth\\d+\\.dmap"));
            int n = made == null ? 0 : made.length;
            say(id, "dense", 0.52 + 0.23 * Math.min(1.0, n / (double) Math.max(1, placedN)), "OpenMVS: each picture's depth: " + Math.min(n, placedN) + " of " + placedN);
        });
        say(id, "mesh", 0.76, "OpenMVS: making its surface…");
        exec(d, dense, with(Arrays.asList(m, "ReconstructMesh", "-i", "scene_dense.mvs", "-o", "scene_mesh.ply", "--target-face-num", String.valueOf(MODEL_FACES)), P),
                "OpenMVS's mesh", null);
        say(id, "texture", 0.88, "OpenMVS: colouring it from the pictures…");
        exec(d, dense, with(Arrays.asList(m, "TextureMesh", "-i", "scene_dense.mvs", "-m", "scene_mesh.ply", "-o", "model.obj", "--export-type", "obj",
                "--max-texture-size", "4096"), P), "OpenMVS's texture", null);
        File[] made = dense.listFiles((dir, n) -> n.matches("(?i)model[^/\\\\]*\\.(obj|mtl|png|jpe?g)"));
        if (made == null || Arrays.stream(made).noneMatch((f) -> f.getName().toLowerCase().endsWith(".obj"))) throw new Exception("OpenMVS didn't write the model.");
        JSArray files = new JSArray();
        for (File f : made) {
            JSObject o = new JSObject();
            o.put("name", f.getName());
            o.put("path", f.getAbsolutePath());
            files.put(o);
        }
        say(id, "done", 1, "Built.");
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("files", files);
        r.put("images", count);
        r.put("registered", most);
        r.put("seconds", Math.round((System.currentTimeMillis() - t0) / 1000.0));
        r.put("upright", upright);
        return r;
    }

    // Brush trained on the undistorted pictures and their cameras (dense: images/, sparse/), its splats exported once
    // at the end. Its progress from its log (each "<step>/<steps>" it shows), else from the time it's taken.
    private JSObject splats(String id, File d, File dense, int steps, int count, int most, boolean upright, long t0, List<String> brushCmd) throws Exception {
        File sp = new File(dense, "sparse"), zero = new File(sp, "0");
        // (Brush reads COLMAP's model from sparse/0 or sparse/: the undistorter writes it straight into sparse/)
        if (!zero.isDirectory() && zero.mkdirs()) {
            for (String n : new String[] {"cameras.bin", "images.bin", "points3D.bin"}) {
                //noinspection ResultOfMethodCallIgnored
                new File(sp, n).renameTo(new File(zero, n));
            }
        }
        File out = new File(d, "splats");
        //noinspection ResultOfMethodCallIgnored
        out.mkdirs();
        // (its snapshots every twentieth of the way: how far it's got, as it prints nothing; each older one deleted)
        final Pattern iter = Pattern.compile("splats_0*(\\d+)\\.ply");
        final boolean[] going = {true};
        final long started = System.currentTimeMillis();
        Thread watch = new Thread(() -> {
            while (true) {
                synchronized (going) {
                    if (!going[0]) return;
                    try {
                        going.wait(5000);
                    } catch (InterruptedException e) {
                        return;
                    }
                    if (!going[0]) return;
                }
                File[] snaps = out.listFiles((dir, n) -> iter.matcher(n).matches());
                if (snaps == null || snaps.length == 0) continue;
                File last = null;
                int at = 0;
                for (File f : snaps) {
                    Matcher m = iter.matcher(f.getName());
                    if (m.matches() && Integer.parseInt(m.group(1)) >= at) {
                        at = Integer.parseInt(m.group(1));
                        last = f;
                    }
                }
                for (File f : snaps) if (f != last) //noinspection ResultOfMethodCallIgnored
                    f.delete();
                long left = at > 0 ? (System.currentTimeMillis() - started) * (steps - at) / at / 60000 : -1;
                say(id, "splats", 0.5 + 0.4 * Math.min(1.0, at / (double) steps), "Brush: training the splats: step " + Math.min(at, steps) + " of " + steps
                        + (left >= 0 ? " (about " + Math.max(1, left) + " min left)" : ""));
            }
        }, "splat-progress");
        watch.start();
        say(id, "splats", 0.5, "Brush: training the splats (on this phone: keep it charging)…");
        try {
            List<String> args = new ArrayList<>(brushCmd);
            args.addAll(Arrays.asList(dense.getAbsolutePath(), "--total-train-iters", String.valueOf(steps),
                    "--max-resolution", String.valueOf(SPLAT_SIZE), "--export-every", String.valueOf(Math.max(1, steps / 20)),
                    "--export-path", out.getAbsolutePath(), "--export-name", "splats_{iter}.ply", "--eval-every", String.valueOf(steps * 10)));
            exec(d, dense, args, "Brush", null);
        } finally {
            synchronized (going) {
                going[0] = false;
                going.notifyAll();
            }
        }
        File[] made = out.listFiles((dir, n) -> iter.matcher(n).matches());
        if (made == null || made.length == 0) throw new Exception("Brush didn't write the splats.");
        File ply = made[0];
        for (File f : made) {
            Matcher m = iter.matcher(f.getName()), b = iter.matcher(ply.getName());
            if (m.matches() && b.matches() && Integer.parseInt(m.group(1)) > Integer.parseInt(b.group(1))) ply = f;
        }
        JSObject r = new JSObject();
        r.put("ok", true);
        r.put("splats", ply.getAbsolutePath());
        r.put("cameras", new File(zero, "cameras.bin").getAbsolutePath());
        r.put("views", new File(zero, "images.bin").getAbsolutePath());
        r.put("steps", steps);
        r.put("images", count);
        r.put("registered", most);
        r.put("seconds", Math.round((System.currentTimeMillis() - t0) / 1000.0));
        r.put("upright", upright);
        say(id, "splats", 0.9, "Splats trained.");
        return r;
    }

    private static List<String> with(List<String> a, List<String> b) {
        ArrayList<String> out = new ArrayList<>(a);
        out.addAll(b);
        return out;
    }
}
