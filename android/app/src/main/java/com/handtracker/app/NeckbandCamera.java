package com.handtracker.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.ImageFormat;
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
 * The page asks through its neckbandCamera.postMessage, and hears back in its onmessage:
 *   { who, w, fps }        the next picture for that opening of it (a number the page made up), w wide or more: an
 *                          ArrayBuffer, NV12, and after it who, its width, its height (4 bytes each) and its time (8, in
 *                          microseconds); or { who, status, why }: 403 not allowed, 409 in use, 500 anything else
 *   { who, close: true }   done with it
 * Its pictures are the right way up while it's worn (Android says they're a quarter turn off: they aren't). It's open while
 * a page asks for them, and let go of 5 seconds after the last one asked for. It's worn round the neck: once Android says
 * it's too warm, there are 15 pictures a second until it's closed, half the work of 30.
 */
@CapacitorPlugin(name = "NeckbandCamera", permissions = {@Permission(alias = "camera", strings = {Manifest.permission.CAMERA})})
public class NeckbandCamera extends Plugin {
    private static final String CAMERA = "0", LOG = "NeckbandCamera";
    private static final int GONE_MS = 5000, LATE_MS = 8000, WARM_FPS = 15, TAIL = 20;
    // (the button: VITURE's software 3.0 and later, and before it)
    private static final String BUSY = "VITURE's hand gestures are using the neckband's camera. Turn them off with its Settings button (press it twice, or hold it on older software), then try again.";

    @Override
    public void load() {
        addTo(getContext(), getBridge().getWebView(), getBridge().getScheme() + "://" + getBridge().getHost());
    }

    /** The camera for this WebView's pages of that address, from the next one on. */
    static void addTo(Context context, WebView web, String origin) {
        if (!here(context)) return;
        for (String need : new String[] {WebViewFeature.DOCUMENT_START_SCRIPT, WebViewFeature.WEB_MESSAGE_LISTENER, WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER})
            if (!WebViewFeature.isFeatureSupported(need)) return;
        final Context app = context.getApplicationContext();
        final Set<String> pages = Collections.singleton(origin);
        try {
            String script = script(app);
            WebViewCompat.addWebMessageListener(web, "neckbandCamera", pages, (view, message, from, main, reply) -> {
                String what = message.getData();
                thread().post(() -> heard(app, what, reply));
            });
            WebViewCompat.addDocumentStartJavaScript(web, script, pages);
        } catch (Exception e) {
            Log.w(LOG, "Its pages find no camera", e);
        }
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

    private static Boolean here;

    /** Whether this is a neckband with a camera it doesn't list. */
    private static synchronized boolean here(Context context) {
        if (here == null) {
            boolean is = false;
            try {
                CameraManager m = manager(context);
                is = GlassesPlugin.neckband(context) && !Arrays.asList(m.getCameraIdList()).contains(CAMERA) && sizeFor(m.getCameraCharacteristics(CAMERA), 0) != null;
            } catch (Exception e) {
                Log.w(LOG, "No camera here", e);
            }
            here = is;
        }
        return here;
    }

    private static CameraManager manager(Context context) {
        return (CameraManager) context.getSystemService(Context.CAMERA_SERVICE);
    }

    // neckband-camera.js, told which camera it is.
    private static String script(Context context) throws Exception {
        Size s = sizeFor(manager(context).getCameraCharacteristics(CAMERA), Integer.MAX_VALUE);
        JSONObject camera = new JSONObject().put("id", "neckband-" + CAMERA).put("name", "Neckband's camera")
                .put("width", s.getWidth()).put("height", s.getHeight()).put("frameRate", 30);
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
        int who, width, fps, had; // (had: the last picture it was given)
        boolean waits;
        long asked;
    }

    // Its opening here, for all of theirs.
    private static final class Opening {
        CameraCharacteristics about;
        Size size;
        int fps;
        boolean warm, over;
        long heard; // (when it last gave a picture)
        CameraDevice device;
        CameraCaptureSession session;
        CaptureRequest.Builder request;
        ImageReader reader;
        Image latest;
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

    private static void heard(Context context, String what, JavaScriptReplyProxy page) {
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
            }
            w.width = ask.optInt("w", 1280);
            w.fps = ask.optInt("fps", 30);
            w.waits = true;
            w.asked = SystemClock.uptimeMillis();
            if (now == null || now.fps < w.fps || now.size.getWidth() < sizeFor(now.about, w.width).getWidth()) open(context);
            else if (now.latest != null) give(now);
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
        final int w = o.latest.getWidth(), h = o.latest.getHeight(), size = w * h * 3 / 2;
        final long at = o.latest.getTimestamp() / 1000;
        final byte[] out = spare.length == size + TAIL ? spare : new byte[size + TAIL];
        spare = new byte[0];
        pack(o.latest.getPlanes(), w, h, out);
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

    private static byte[] bytes(Image.Plane p, byte[] had) {
        ByteBuffer b = p.getBuffer().duplicate();
        byte[] to = had.length >= b.remaining() ? had : new byte[b.remaining()];
        b.get(to, 0, b.remaining());
        return to;
    }

    // Its size nearest to that width; of those as wide, the tallest: the most of what it sees.
    private static Size sizeFor(CameraCharacteristics about, int width) {
        Size best = null;
        for (Size s : about.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP).getOutputSizes(ImageFormat.YUV_420_888)) {
            if (best == null) best = s;
            long d = Math.abs((long) s.getWidth() - width) - Math.abs((long) best.getWidth() - width);
            if (d < 0 || (d == 0 && s.getHeight() > best.getHeight())) best = s;
        }
        return best;
    }

    // Opened for all who want it: as wide and as fast as the most any of them asks for.
    @SuppressLint("MissingPermission") // (looked at in heard())
    private static void open(Context context) {
        if (now != null) end(now);
        final Opening o = now = new Opening();
        o.heard = SystemClock.uptimeMillis();
        int width = 0;
        for (Want w : wanted.values()) {
            width = Math.max(width, w.width);
            o.fps = Math.max(o.fps, w.fps);
        }
        try {
            CameraManager m = manager(context);
            o.about = m.getCameraCharacteristics(CAMERA);
            o.size = sizeFor(o.about, width);
            m.openCamera(CAMERA, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice camera) {
                    o.device = camera;
                    if (o.over) camera.close();
                    else film(o);
                }

                @Override
                public void onDisconnected(CameraDevice camera) {
                    o.device = camera;
                    lost(o, 409, BUSY);
                }

                @Override
                public void onError(CameraDevice camera, int error) {
                    o.device = camera;
                    boolean busy = error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE;
                    lost(o, busy ? 409 : 500, busy ? BUSY : "The neckband's camera stopped (" + error + ").");
                }
            }, thread());
            thread().postDelayed(() -> watch(context, o), 1000);
        } catch (Exception e) {
            int reason = e instanceof CameraAccessException ? ((CameraAccessException) e).getReason() : 0;
            boolean busy = reason == CameraAccessException.CAMERA_IN_USE || reason == CameraAccessException.MAX_CAMERAS_IN_USE;
            lost(o, busy ? 409 : 500, busy ? BUSY : "The neckband's camera couldn't be opened: " + e.getMessage());
        }
    }

    private static void film(Opening o) {
        try {
            o.reader = ImageReader.newInstance(o.size.getWidth(), o.size.getHeight(), ImageFormat.YUV_420_888, 3);
            o.reader.setOnImageAvailableListener((r) -> {
                Image next = o.over ? null : r.acquireLatestImage();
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
                    o.session = session;
                    if (!o.over) roll(o);
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession session) {
                    lost(o, 500, "The neckband's camera didn't start.");
                }
            }, thread());
        } catch (Exception e) {
            lost(o, 500, "The neckband's camera didn't start: " + e.getMessage());
        }
    }

    // As many pictures a second as asked for (half of 30 once it's too warm), and fewer in the dark if it can, each one brighter.
    private static void roll(Opening o) {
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
            lost(o, 500, "The neckband's camera didn't start: " + e.getMessage());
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
        if (t - o.heard > LATE_MS) {
            lost(o, 500, "The neckband's camera gives no picture.");
            return;
        }
        wanted.values().removeIf((w) -> !w.waits && t - w.asked > GONE_MS);
        if (wanted.isEmpty()) {
            end(o);
            return;
        }
        if (!o.warm && o.session != null && tooWarm(context)) {
            o.warm = true;
            roll(o);
        }
        thread().postDelayed(() -> watch(context, o), 1000);
    }

    // Taken away, or it didn't open: the pages are told why, and the next to ask opens it again.
    private static void lost(Opening o, int status, String why) {
        if (o.over) return;
        end(o);
        for (Want w : wanted.values()) tell(w.page, w.who, status, why);
        wanted.clear();
    }

    private static void end(Opening o) {
        o.over = true;
        if (now == o) now = null;
        if (o.device != null) o.device.close();
        if (o.latest != null) o.latest.close();
        if (o.reader != null) o.reader.close();
    }
}
