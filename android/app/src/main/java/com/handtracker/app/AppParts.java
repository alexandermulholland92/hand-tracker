package com.handtracker.app;

import android.content.Context;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * AppParts: parts of the app left out of its APK to keep it small (the user, 2026-12-12: "optimize the code so that the
 * apk for hand tracker isn't so large"), downloaded the first time they're wanted and kept with the app's own files.
 * Each is a zip on one of the project's GitHub releases whose size and SHA-256 the app knows: checked as it comes, then
 * unpacked into a folder of its own (files/app-parts/<name>-<its SHA-256's first 12>/), an older one of the same name
 * deleted then. Its files are left read-only.
 * Used by AppPartsPlugin.java (the page's parts: app-parts.js) and BrushTrainer.java (Brush's trainer, for splats).
 */
final class AppParts {
    interface Progress {
        void tell(long got, long size);
    }

    private static final String FROM = "https://github.com/alexandermulholland92/hand-tracker/releases/download/";
    private static final Map<String, Object> LOCKS = new HashMap<>();

    private AppParts() {
    }

    private static File root(Context ctx) {
        return new File(ctx.getFilesDir(), "app-parts");
    }

    static File folder(Context ctx, String name, String sha256) {
        return new File(root(ctx), name + "-" + sha256.substring(0, 12));
    }

    // Whether it's here already (downloaded before, and whole).
    static boolean have(Context ctx, String name, String sha256) {
        return valid(name, sha256) && new File(folder(ctx, name, sha256), ".whole").isFile();
    }

    private static boolean valid(String name, String sha256) {
        return name != null && sha256 != null && name.matches("[a-z0-9-]{1,40}") && sha256.matches("[0-9a-f]{64}");
    }

    // Its folder, downloaded first if it isn't here yet (one download of a part at a time; a second asker waits for it).
    static File get(Context ctx, String name, String url, String sha256, long size, Progress progress) throws Exception {
        if (!valid(name, sha256)) throw new IOException("That isn't one of the app's parts.");
        if (url == null || !url.startsWith(FROM) || url.contains("..")) throw new IOException("That isn't one of the app's downloads.");
        Object lock;
        synchronized (LOCKS) {
            lock = LOCKS.get(name);
            if (lock == null) LOCKS.put(name, lock = new Object());
        }
        synchronized (lock) {
            File dir = folder(ctx, name, sha256);
            if (new File(dir, ".whole").isFile()) return dir;
            File parent = root(ctx);
            if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("There's no room for it on this phone.");
            File zip = new File(parent, name + ".zip.part"), tmp = new File(parent, dir.getName() + ".part");
            try {
                download(url, sha256, size, zip, progress);
                delete(tmp);
                unzip(zip, tmp);
                if (!new File(tmp, ".whole").createNewFile()) throw new IOException("It couldn't be kept.");
                readOnly(tmp);
                delete(dir);
                if (!tmp.renameTo(dir)) throw new IOException("It couldn't be kept.");
            } finally {
                //noinspection ResultOfMethodCallIgnored
                zip.delete();
                delete(tmp);
            }
            // (the same part as an older build of the app had it)
            Pattern older = Pattern.compile(Pattern.quote(name) + "-[0-9a-f]{12}");
            File[] old = parent.listFiles((f) -> f.isDirectory() && older.matcher(f.getName()).matches() && !f.getName().equals(dir.getName()));
            if (old != null) for (File o : old) delete(o);
            return dir;
        }
    }

    private static void download(String url, String sha256, long size, File out, Progress progress) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(60000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "HandTracker-Android");
        long got = 0;
        try {
            int status = c.getResponseCode();
            if (status != 200) throw new IOException("GitHub answered " + status + ".");
            try (InputStream in = c.getInputStream(); OutputStream os = new FileOutputStream(out)) {
                byte[] buf = new byte[65536];
                long told = 0;
                int r;
                while ((r = in.read(buf)) != -1) {
                    os.write(buf, 0, r);
                    md.update(buf, 0, r);
                    got += r;
                    if (size > 0 && got > size) throw new IOException("It came out bigger than it should be.");
                    if (progress != null && got - told >= 256 * 1024) {
                        told = got;
                        progress.tell(got, size);
                    }
                }
            }
        } catch (Exception e) {
            //noinspection ResultOfMethodCallIgnored
            out.delete();
            throw e;
        } finally {
            c.disconnect();
        }
        if (progress != null) progress.tell(got, size);
        if ((size > 0 && got != size) || !hex(md.digest()).equals(sha256)) {
            //noinspection ResultOfMethodCallIgnored
            out.delete();
            throw new IOException("It didn't come out as it should (its size or checksum differs).");
        }
    }

    // Its files into the folder (none outside it).
    private static void unzip(File zip, File into) throws IOException {
        String base = into.getCanonicalPath() + File.separator;
        if (!into.mkdirs()) throw new IOException("It couldn't be unpacked.");
        try (ZipInputStream in = new ZipInputStream(new java.io.FileInputStream(zip))) {
            byte[] buf = new byte[65536];
            for (ZipEntry e; (e = in.getNextEntry()) != null; ) {
                File f = new File(into, e.getName());
                if (!f.getCanonicalPath().startsWith(base)) throw new IOException("It has a file outside its folder.");
                if (e.isDirectory()) {
                    if (!f.isDirectory() && !f.mkdirs()) throw new IOException("It couldn't be unpacked.");
                    continue;
                }
                File up = f.getParentFile();
                if (up != null && !up.isDirectory() && !up.mkdirs()) throw new IOException("It couldn't be unpacked.");
                try (OutputStream os = new FileOutputStream(f)) {
                    for (int r; (r = in.read(buf)) != -1; ) os.write(buf, 0, r);
                }
            }
        }
    }

    private static void readOnly(File f) {
        File[] in = f.listFiles();
        if (in != null) for (File c : in) readOnly(c);
        //noinspection ResultOfMethodCallIgnored
        if (f.isFile()) f.setWritable(false, false);
    }

    static void delete(File f) {
        File[] in = f.listFiles();
        if (in != null) for (File c : in) delete(c);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }
}
