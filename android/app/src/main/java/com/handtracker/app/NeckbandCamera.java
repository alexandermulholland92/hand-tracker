package com.handtracker.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.ImageFormat;
import android.graphics.SurfaceTexture;
import android.hardware.Camera;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.media.Image;
import android.media.ImageReader;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.util.Range;
import android.util.Size;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * NeckbandCamera — the camera of VITURE's Pro Neckband, for every app's pages (the user, 2026-12-24: "when i tried using
 * hand tracker on the neckband the camera wouldn't load", "make a way to bypass the limitations and make the camera usable").
 *
 * The neckband leaves its camera out of the list Android gives any app but VITURE's own, and a page can only open what's
 * listed. Asked for by its number it opens for an app that's allowed the camera, as any does: so it's opened here, and
 * assets/neckband-camera.js, put into each page as it starts, lists it there and hands its pictures over as an ordinary
 * camera's. Android asks the person first, as always. VITURE's hand gestures come before an app: while they use the
 * camera it can't be opened, and it's taken away when they want it. On any other device nothing of this is there.
 *
 * On a neckband all of this is there, whatever Android says of the camera as the app starts: its software and its WebView
 * update themselves (the user, 2026-12-25, the morning after it had worked: "it still shows no camera in hand tracker"). So
 * it's looked for each time it's opened, in Android's newer way and then in its older one, and when neither opens it the
 * page says what Android answered.
 *
 * The page asks through its neckbandCamera.postMessage, and hears back in its onmessage:
 *   { who, w, fps, place } the next picture for that opening of it (a number the page made up), w wide or more: an
 *                          ArrayBuffer, NV12, and after it who, its width, its height (4 bytes each) and its time (8, in
 *                          microseconds); or { who, status, why }: 403 not allowed, 409 in use, 500 anything else. place:
 *                          2 in view, 1 in view but put out of it by another app since, 0 out of view
 *   { who, close: true }   done with it
 * Its pictures are the right way up while it's worn (Android says they're a quarter turn off: they aren't). It's open while
 * a page asks for them, and let go of 5 seconds after the last one asked for. It's worn round the neck: once Android says
 * it's too warm, there are 15 pictures a second until it's closed, half the work of 30.
 *
 * One app has it at a time. An ordinary phone gives its camera to the app in front, and puts out the one that had it; the
 * neckband leaves it to that one, out of view too. So an app of ours that finds it taken asks the others for it (taken()).
 */
@CapacitorPlugin(name = "NeckbandCamera", permissions = {@Permission(alias = "camera", strings = {Manifest.permission.CAMERA})})
public class NeckbandCamera extends Plugin {
    private static final String CAMERA = "0", LOG = "NeckbandCamera";
    private static final int GONE_MS = 5000, LATE_MS = 8000, WARM_FPS = 15, TAIL = 20, TRIES = 5, AGAIN_MS = 300;
    // (the button: VITURE's software 3.0 and later, and before it)
    private static final String BUSY = "Something else is using the neckband's camera. If it's VITURE's hand gestures, turn them off with its Settings button (press it twice, or hold it on older software), then try again.";
    private static final String LET_GO = "com.handtracker.NECKBAND_CAMERA"; // (what an app of ours asks the others)

    private String missing = "The page didn't take it."; // (why the app's own pages find no camera, if they don't)

    @Override
    public void load() {
        String why = addTo(getContext(), getBridge().getWebView(), getBridge().getScheme() + "://" + getBridge().getHost());
        if (why != null) missing = why;
    }

    /** The camera for this WebView's pages of that address, from the next one on. -> why not, or null */
    static String addTo(Context context, WebView web, String origin) {
        if (!GlassesPlugin.neckband(context)) return null;
        final Context app = context.getApplicationContext();
        final boolean over = context instanceof Service; // (PhoneControlService's, over the other apps)
        final Set<String> pages = Collections.singleton(origin);
        try {
            software = software(context);
            for (String need : new String[] {WebViewFeature.DOCUMENT_START_SCRIPT, WebViewFeature.WEB_MESSAGE_LISTENER, WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER})
                if (!WebViewFeature.isFeatureSupported(need)) return "Android System WebView has no " + need + ".";
            String script = script(app);
            WebViewCompat.addWebMessageListener(web, "neckbandCamera", pages, (view, message, from, main, reply) -> {
                String what = message.getData();
                thread().post(() -> heard(app, what, over, reply));
            });
            WebViewCompat.addDocumentStartJavaScript(web, script, pages);
            listen(app);
            return null;
        } catch (Exception e) {
            Log.w(LOG, "Its pages find no camera", e);
            return said(e);
        }
    }

    /** { why }: on a neckband, for a page of the app's that finds no camera; "" on any other device. */
    @PluginMethod
    public void missing(PluginCall call) {
        JSObject r = new JSObject();
        r.put("why", GlassesPlugin.neckband(getContext()) ? missing + software : "");
        call.resolve(r);
    }

    /** { ok }: Android asks the person, unless it's allowed already. */
    @PluginMethod
    public void allow(PluginCall call) {
        if (getPermissionState("camera") == PermissionState.GRANTED) answered(call);
        else requestPermissionForAlias("camera", call, "answered");
    }

    @PermissionCallback
    private void answered(PluginCall call) {
        JSObject r = new JSObject();
        r.put("ok", getPermissionState("camera") == PermissionState.GRANTED);
        call.resolve(r);
    }

    private static CameraManager manager(Context context) {
        return (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
    }

    // What a page says after Android's answer, so that a picture of it tells which software gave it.
    private static volatile String software = "";

    private static String software(Context context) {
        PackageInfo web = WebViewCompat.getCurrentWebViewPackage(context);
        return " (Neckband software " + Build.VERSION.INCREMENTAL + ", WebView " + (web == null ? "unknown" : web.versionName) + ")";
    }

    private static String said(Exception e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    private static boolean listed(Context context, String number) {
        try {
            return Arrays.asList(manager(context).getCameraIdList()).contains(number);
        } catch (Exception e) {
            return false;
        }
    }

    // Its number: 0, or, should its software number it otherwise, the first that's there and isn't listed.
    private static String number(Context context) {
        for (int i = 0; i < 10; i++) {
            String number = String.valueOf(i);
            try {
                if (sizes(manager(context).getCameraCharacteristics(number)).length > 0 && (i == 0 || !listed(context, number))) return number;
            } catch (Exception ignored) {
                // (none of that number, or not for this app)
            }
        }
        return CAMERA;
    }

    // neckband-camera.js, told which camera it is, and whether Android lists it after all (a page then has it without this).
    private static String script(Context context) throws Exception {
        Size s = new Size(1280, 960);
        try {
            s = sizeFor(sizes(manager(context).getCameraCharacteristics(number(context))), Integer.MAX_VALUE);
        } catch (Exception e) {
            Log.w(LOG, "Android doesn't know it now", e);
        }
        JSONObject camera = new JSONObject().put("id", "neckband-" + CAMERA).put("name", "Neckband's camera").put("listed", listed(context, CAMERA))
                .put("width", s.getWidth()).put("height", s.getHeight()).put("frameRate", 30).put("software", software);
        try (InputStream in = context.getAssets().open("neckband-camera.js"); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] some = new byte[8192];
            for (int n; (n = in.read(some)) > 0; ) out.write(some, 0, n);
            return "(function (camera) {" + new String(out.toByteArray(), StandardCharsets.UTF_8) + "\n})(" + camera + ");";
        }
    }

    // ---------- the camera: all of it on a thread of its own, where Android's answers come too ----------

    // One page's opening of it.
    private static final class Want {
        JavaScriptReplyProxy page;
        int who, width, fps, place, had; // (had: the last picture it was given)
        boolean waits, over;
        long asked;
    }

    // Its opening here, for all of theirs.
    private static final class Opening {
        CameraCharacteristics about;
        Size[] sizes; // (all it has)
        Size size;
        int width, fps, asked, refused, last = TRIES; // (how often it's been asked for; the last time that was refused; when that's enough)
        boolean warm, over;
        long heard; // (when it last gave a picture)
        String first; // (why Android's newer way didn't open it: it's tried in the older one)
        CameraDevice device;
        CameraCaptureSession session;
        CaptureRequest.Builder request;
        ImageReader reader;
        Image latest;
        Camera old; // (the older way, and what it needs: somewhere to show its pictures, and the latest, NV21)
        SurfaceTexture nowhere;
        byte[] picture;
        long at;
    }

    private static Handler thread;
    private static final Handler ui = new Handler(Looper.getMainLooper()); // (where a page is told anything)
    private static final Map<Integer, Want> wanted = new HashMap<>();
    private static Opening now;
    private static int pictures; // (counted on over every opening)
    private static byte[] us = new byte[0], vs = new byte[0], spare = new byte[0];

    private static synchronized Handler thread() {
        if (thread == null) {
            HandlerThread t = new HandlerThread("neckband-camera");
            t.start();
            thread = new Handler(t.getLooper());
        }
        return thread;
    }

    private static void heard(Context context, String what, boolean over, JavaScriptReplyProxy page) {
        try {
            JSONObject ask = new JSONObject(what);
            int who = ask.getInt("who");
            if (ask.optBoolean("close")) {
                wanted.remove(who);
                if (wanted.isEmpty() && now != null) end(now);
                return;
            }
            Want w = wanted.get(who);
            if (w == null) {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    tell(page, who, 403, "The camera isn't allowed.");
                    return;
                }
                wanted.put(who, w = new Want());
                w.page = page;
                w.who = who;
                w.over = over;
            }
            w.place = ask.optInt("place", 2);
            w.width = ask.optInt("w", 1280);
            w.fps = ask.optInt("fps", 30);
            w.waits = true;
            w.asked = SystemClock.uptimeMillis();
            if (now == null || now.fps < w.fps || (now.size != null && now.size.getWidth() < sizeFor(now.sizes, w.width).getWidth())) open(context);
            else if (now.latest != null || now.picture != null) give(now);
        } catch (JSONException e) {
            Log.w(LOG, "Not a question: " + what);
        }
    }

    private static void tell(JavaScriptReplyProxy page, int who, int status, String why) {
        try {
            String said = new JSONObject().put("who", who).put("status", status).put("why", why).toString();
            ui.post(() -> page.postMessage(said));
        } catch (JSONException ignored) {
            // (it can't be: two numbers and a sentence)
        }
    }

    // The latest picture, to each page that waits for one and hasn't had it.
    private static void give(Opening o) {
        List<Want> to = new ArrayList<>();
        for (Want w : wanted.values()) if (w.waits && w.had != pictures) to.add(w);
        if (to.isEmpty()) return;
        for (Want w : to) {
            w.waits = false;
            w.had = pictures;
        }
        final int w = o.size.getWidth(), h = o.size.getHeight(), size = w * h * 3 / 2;
        final long at = o.old == null ? o.latest.getTimestamp() / 1000 : o.at;
        final byte[] out = spare.length == size + TAIL ? spare : new byte[size + TAIL];
        spare = new byte[0];
        if (o.old == null) pack(o.latest.getPlanes(), w, h, out);
        else swap(o.picture, w * h, size, out);
        ui.post(() -> {
            for (Want one : to) {
                ByteBuffer.wrap(out, size, TAIL).putInt(one.who).putInt(w).putInt(h).putLong(at);
                one.page.postMessage(out); // (copied by the time it's back)
            }
            thread().post(() -> spare = out);
        });
    }

    // Android's picture (its brightness, and each of its two colours at half the size, with room between rows and dots) as
    // a page takes it: NV12, the brightness and then the colours in pairs, with nothing between.
    private static void pack(Image.Plane[] p, int w, int h, byte[] out) {
        ByteBuffer y = p[0].getBuffer().duplicate();
        for (int j = 0; j < h; j++) {
            y.position(j * p[0].getRowStride());
            y.get(out, j * w, w);
        }
        byte[] u = us = bytes(p[1], us), v = vs = bytes(p[2], vs);
        int row = p[1].getRowStride(), step = p[1].getPixelStride(), at = w * h;
        for (int j = 0; j < h / 2; j++)
            for (int i = 0, from = j * row; i < w / 2; i++, from += step) {
                out[at++] = u[from];
                out[at++] = v[from];
            }
    }

    // The older way's, NV21: the same, with each pair of colours the other way round.
    private static void swap(byte[] from, int colours, int size, byte[] out) {
        System.arraycopy(from, 0, out, 0, colours);
        for (int i = colours; i < size; i += 2) {
            out[i] = from[i + 1];
            out[i + 1] = from[i];
        }
    }

    private static byte[] bytes(Image.Plane p, byte[] had) {
        ByteBuffer b = p.getBuffer().duplicate();
        byte[] to = had.length >= b.remaining() ? had : new byte[b.remaining()];
        b.get(to, 0, b.remaining());
        return to;
    }

    private static Size[] sizes(CameraCharacteristics about) {
        return about.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP).getOutputSizes(ImageFormat.YUV_420_888);
    }

    // Its size nearest to that width; of those as wide, the tallest: the most of what it sees.
    private static Size sizeFor(Size[] all, int width) {
        Size best = null;
        for (Size s : all) {
            if (best == null) best = s;
            long d = Math.abs((long) s.getWidth() - width) - Math.abs((long) best.getWidth() - width);
            if (d < 0 || (d == 0 && s.getHeight() > best.getHeight())) best = s;
        }
        return best;
    }

    // Opened for all who want it: as wide and as fast as the most any of them asks for.
    private static void open(Context context) {
        if (now != null) end(now);
        final Opening o = now = new Opening();
        o.heard = SystemClock.uptimeMillis();
        for (Want w : wanted.values()) {
            o.width = Math.max(o.width, w.width);
            o.fps = Math.max(o.fps, w.fps);
        }
        start(context, o);
        thread().postDelayed(() -> watch(context, o), 1000);
    }

    @SuppressLint("MissingPermission") // (looked at in heard())
    private static void start(Context context, Opening o) {
        if (o.over) return;
        final int nth = ++o.asked;
        if (o.first != null) {
            startOld(context, o, nth);
            return;
        }
        try {
            String number = number(context);
            o.about = manager(context).getCameraCharacteristics(number);
            o.sizes = sizes(o.about);
            o.size = sizeFor(o.sizes, o.width);
            // (what it's told once it's being tried in the older way is of no use any more: Android says a refusal twice)
            manager(context).openCamera(number, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice camera) {
                    if (o.over || o.first != null) {
                        camera.close();
                        return;
                    }
                    o.device = camera;
                    film(context, o);
                }

                @Override
                public void onDisconnected(CameraDevice camera) {
                    camera.close();
                    if (o.first == null) lost(o, 409, BUSY);
                }

                @Override
                public void onError(CameraDevice camera, int error) {
                    camera.close();
                    if (o.first != null) return;
                    if (error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE) taken(context, o, nth, null);
                    else failed(context, o, "error " + error);
                }
            }, thread());
        } catch (Exception e) {
            int reason = e instanceof CameraAccessException ? ((CameraAccessException) e).getReason() : 0;
            if (reason == CameraAccessException.CAMERA_IN_USE || reason == CameraAccessException.MAX_CAMERAS_IN_USE) taken(context, o, nth, null);
            else failed(context, o, said(e));
        }
    }

    // It gives no picture so: it's tried in Android's older way, and after that the pages are told what Android said to both.
    private static void failed(Context context, Opening o, String why) {
        if (o.over) return;
        Log.w(LOG, (o.first == null ? "The newer way: " : "The older way: ") + why);
        if (o.latest != null || o.picture != null) lost(o, 500, "The neckband's camera stopped: " + why + ".");
        else if (o.first != null) lost(o, 500, "The neckband's camera couldn't be opened: " + o.first + "; in Android's older way: " + why + ".");
        else {
            shut(o);
            o.first = why;
            o.last = o.asked + TRIES;
            o.heard = SystemClock.uptimeMillis();
            start(context, o);
        }
    }

    // Android's older way (android.hardware.Camera): the same camera, by the same number, with the same permission. Not
    // tried on the neckband yet: with its software of March 2026 the newer way opens it.
    private static void startOld(Context context, Opening o, int nth) {
        try {
            o.old = Camera.open(Integer.parseInt(number(context)));
        } catch (Exception e) {
            taken(context, o, nth, said(e)); // (it doesn't say whether it's in use)
            return;
        }
        try {
            Camera.Parameters p = o.old.getParameters();
            List<Size> all = new ArrayList<>();
            for (Camera.Size s : p.getSupportedPreviewSizes()) all.add(new Size(s.width, s.height));
            Size size = sizeFor(all.toArray(new Size[0]), o.width);
            p.setPreviewSize(size.getWidth(), size.getHeight());
            p.setPreviewFormat(ImageFormat.NV21);
            o.old.setParameters(p);
            o.sizes = all.toArray(new Size[0]);
            o.size = size;
            rollOld(o);
            o.old.setErrorCallback((error, camera) -> {
                if (error == Camera.CAMERA_ERROR_EVICTED) lost(o, 409, BUSY);
                else failed(context, o, "error " + error);
            });
            o.old.setPreviewTexture(o.nowhere = new SurfaceTexture(0)); // (it films only with somewhere to show it)
            for (int i = 0; i < 3; i++) o.old.addCallbackBuffer(new byte[size.getWidth() * size.getHeight() * 3 / 2]);
            o.old.setPreviewCallbackWithBuffer((picture, camera) -> {
                if (o.over || picture == null) return;
                if (o.picture != null) camera.addCallbackBuffer(o.picture);
                o.picture = picture;
                o.at = SystemClock.elapsedRealtimeNanos() / 1000;
                o.heard = SystemClock.uptimeMillis();
                pictures++;
                give(o);
            });
            o.old.startPreview();
        } catch (Exception e) {
            failed(context, o, said(e));
        }
    }

    // roll()'s, for the older way.
    private static void rollOld(Opening o) {
        try {
            Camera.Parameters p = o.old.getParameters();
            int fps = 1000 * (o.warm ? Math.min(o.fps, WARM_FPS) : o.fps);
            int[] best = null;
            for (int[] r : p.getSupportedPreviewFpsRange()) {
                int d = best == null ? -1 : Math.abs(r[1] - fps) - Math.abs(best[1] - fps);
                if (d < 0 || (d == 0 && r[0] < best[0])) best = r;
            }
            p.setPreviewFpsRange(best[0], best[1]);
            o.old.setParameters(p);
        } catch (Exception e) {
            Log.w(LOG, "As many pictures a second as it likes", e);
        }
    }

    // In use: by an app of ours, it lets go of it or answers with its name; otherwise it's tried again for a moment (one
    // being closed just now), and then it's VITURE's gestures or an app that isn't ours (or why, where Android said more).
    private static void taken(Context context, Opening o, int nth, String why) {
        if (o.over || nth <= o.refused) return; // (Android says so twice)
        o.refused = nth;
        Intent ask = new Intent(LET_GO).addFlags(Intent.FLAG_RECEIVER_FOREGROUND | Intent.FLAG_RECEIVER_REGISTERED_ONLY)
                .putExtra("from", context.getPackageName()).putExtra("place", place(false));
        context.sendOrderedBroadcast(ask, null, new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent asked) {
                String has = getResultData();
                if (nth != o.asked) return;
                if (has != null) lost(o, 409, has + " is using the neckband's camera. Stop it there, then try again.");
                else if (nth < o.last) thread().postDelayed(() -> start(context, o), AGAIN_MS);
                else if (why == null) lost(o, 409, BUSY);
                else failed(context, o, why);
            }
        }, thread(), 0, null, null);
    }

    private static boolean listening;

    // Another app of ours asks for it (only one that's allowed the camera is heard).
    private static void listen(Context context) {
        if (listening) return;
        listening = true;
        ContextCompat.registerReceiver(context, new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent ask) {
                if (now == null || (now.device == null && now.old == null) || context.getPackageName().equals(ask.getStringExtra("from"))) return;
                if (ask.getIntExtra("place", 0) > place(true)) lost(now, 409, BUSY);
                else setResultData(context.getApplicationInfo().loadLabel(context.getPackageManager()).toString());
            }
        }, new IntentFilter(LET_GO), Manifest.permission.CAMERA, thread(), ContextCompat.RECEIVER_EXPORTED);
    }

    // What this app is to the others: the one asking gets it if it's more than the one that has it. A page in view asks as 2
    // and has it as 1, so the last to ask gets it (and the one put out asks as 1 from then on: they don't take it from each
    // other for ever); out of view it's 0. The hand mouse over other apps has it as 2: it may be all there is to point with.
    private static int place(boolean has) {
        int most = 0;
        for (Want w : wanted.values()) most = Math.max(most, w.over ? (has ? 2 : 1) : has ? Math.min(w.place, 1) : w.place);
        return most;
    }

    private static void film(Context context, Opening o) {
        try {
            o.reader = ImageReader.newInstance(o.size.getWidth(), o.size.getHeight(), ImageFormat.YUV_420_888, 3);
            o.reader.setOnImageAvailableListener((r) -> {
                Image next = o.over || o.first != null ? null : r.acquireLatestImage();
                if (next == null) return;
                if (o.latest != null) o.latest.close();
                o.latest = next;
                o.heard = SystemClock.uptimeMillis();
                pictures++;
                give(o);
            }, thread());
            o.request = o.device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            o.request.addTarget(o.reader.getSurface());
            o.device.createCaptureSession(Collections.singletonList(o.reader.getSurface()), new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(CameraCaptureSession session) {
                    if (o.over || o.first != null) return;
                    o.session = session;
                    roll(context, o);
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession session) {
                    if (o.first == null) failed(context, o, "it didn't start");
                }
            }, thread());
        } catch (Exception e) {
            failed(context, o, "it didn't start: " + said(e));
        }
    }

    // As many pictures a second as asked for (half of 30 once it's too warm), and fewer in the dark if it can, each one brighter.
    private static void roll(Context context, Opening o) {
        int fps = o.warm ? Math.min(o.fps, WARM_FPS) : o.fps;
        Range<Integer>[] all = o.about.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
        Range<Integer> best = null;
        for (Range<Integer> r : all == null ? new Range[0] : all) {
            int d = best == null ? -1 : Math.abs(r.getUpper() - fps) - Math.abs(best.getUpper() - fps);
            if (d < 0 || (d == 0 && r.getLower() < best.getLower())) best = r;
        }
        try {
            if (best != null) o.request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, best);
            o.session.setRepeatingRequest(o.request.build(), null, thread());
        } catch (Exception e) {
            failed(context, o, "it didn't start: " + said(e));
        }
    }

    private static boolean tooWarm(Context context) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && ((PowerManager) context.getSystemService(Context.POWER_SERVICE)).getCurrentThermalStatus() >= PowerManager.THERMAL_STATUS_SEVERE;
    }

    // Every second: closed when no page has asked for a picture for a while; slower once it's too warm.
    private static void watch(Context context, Opening o) {
        if (o.over) return;
        long t = SystemClock.uptimeMillis();
        if (t - o.heard > LATE_MS) failed(context, o, "it gives no picture");
        if (o.over) return;
        wanted.values().removeIf((w) -> !w.waits && t - w.asked > GONE_MS);
        if (wanted.isEmpty()) {
            end(o);
            return;
        }
        if (!o.warm && (o.session != null || o.old != null) && tooWarm(context)) {
            o.warm = true;
            if (o.old == null) roll(context, o);
            else rollOld(o);
        }
        thread().postDelayed(() -> watch(context, o), 1000);
    }

    // Taken away, or it didn't open: the pages are told why, and the next to ask opens it again.
    private static void lost(Opening o, int status, String why) {
        if (o.over) return;
        end(o);
        for (Want w : wanted.values()) tell(w.page, w.who, status, status == 500 ? why + software : why);
        wanted.clear();
    }

    private static void end(Opening o) {
        o.over = true;
        if (now == o) now = null;
        shut(o);
    }

    private static void shut(Opening o) {
        if (o.device != null) o.device.close();
        if (o.latest != null) o.latest.close();
        if (o.reader != null) o.reader.close();
        if (o.old != null) o.old.release();
        if (o.nowhere != null) o.nowhere.release();
        o.device = null;
        o.session = null;
        o.latest = null;
        o.reader = null;
    }
}
