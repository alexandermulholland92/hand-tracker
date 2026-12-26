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
import android.view.Surface;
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
import java.util.stream.IntStream;

/**
 * NeckbandCamera — the camera of VITURE's Pro Neckband, for every app's pages (the user, 2026-12-24: "when i tried using
 * hand tracker on the neckband the camera wouldn't load", "make a way to bypass the limitations and make the camera usable").
 *
 * The neckband leaves its camera out of the list Android gives any app but VITURE's own, and a page can only open what's
 * listed. Asked for by its number, Android's camera service opens it for an app that's allowed the camera, as any does: so
 * it's opened here, and assets/neckband-camera.js, put into each page as it starts, lists it there and hands its pictures
 * over as an ordinary camera's. Android asks the person first, as always. VITURE's hand gestures come before an app: while
 * they use the camera it can't be opened, and it's taken away when they want it. On any other device nothing of this is
 * there.
 *
 * On a neckband all of this is there, whatever Android says of the camera as the app starts: its software and its WebView
 * update themselves (the user, 2026-12-25, the morning after it had worked: "it still shows no camera in hand tracker";
 * its software of November 2026 refuses it in Java, by its number too). So it's looked for each time it's opened, in
 * Android's native way (NeckbandLens, which asks the camera service itself) and then in its Java one, and when neither
 * opens it the page says what Android answered.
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

    private static String said(Throwable e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    private static boolean listed(Context context, String number) {
        try {
            return Arrays.asList(manager(context).getCameraIdList()).contains(number);
        } catch (Exception e) {
            return false;
        }
    }

    // neckband-camera.js, told which camera it is, and whether Android lists it after all (a page then has it without this).
    private static String script(Context context) throws Exception {
        Size s = new Size(1280, 960);
        try {
            NeckbandLens.load();
            s = sizeFor(NeckbandLens.about(CAMERA)[0], Integer.MAX_VALUE);
        } catch (Exception | LinkageError e) {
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
        int[] sizes, speeds; // (all it has: a width and a height in turn; pictures a second, from and to in turn)
        Size size;
        int width, fps, asked, refused, last = TRIES; // (how often it's been asked for; the last time that was refused; when that's enough)
        boolean warm, over, lens; // (lens: open in the native way)
        long heard; // (when it last gave a picture)
        String first; // (why Android's native way didn't open it: it's tried in the Java one)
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
        final int w = o.size.getWidth(), h = o.size.getHeight(), size = w * h * 3 / 2;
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
    private static Size sizeFor(int[] all, int width) {
        int best = 0;
        for (int i = 2; i < all.length; i += 2) {
            long d = Math.abs((long) all[i] - width) - Math.abs((long) all[best] - width);
            if (d < 0 || (d == 0 && all[i + 1] > all[best + 1])) best = i;
        }
        return new Size(all[best], all[best + 1]);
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

    private static void start(Context context, Opening o) {
        if (o.over) return;
        final int nth = ++o.asked;
        if (o.first != null) {
            startJava(context, o, nth);
            return;
        }
        try {
            NeckbandLens.load();
            int no = NeckbandLens.open(CAMERA);
            if (no == NeckbandLens.IN_USE || no == NeckbandLens.TOO_MANY_IN_USE) taken(context, o, nth);
            else if (no != 0) failed(context, o, NeckbandLens.said(no));
            else {
                o.lens = true;
                int[][] about = NeckbandLens.about(CAMERA);
                o.sizes = about[0];
                o.speeds = about[1];
                o.size = sizeFor(o.sizes, o.width);
                roll(context, o, surface(o));
            }
        } catch (Exception | LinkageError e) {
            failed(context, o, said(e));
        }
    }

    // It gives no picture so: it's tried in Android's Java way, and after that the pages are told what Android said to both.
    private static void failed(Context context, Opening o, String why) {
        if (o.over) return;
        Log.w(LOG, (o.first == null ? "The native way: " : "The Java way: ") + why);
        if (o.latest != null) lost(o, 500, "The neckband's camera stopped: " + why + ".");
        else if (o.first != null) lost(o, 500, "The neckband's camera couldn't be opened: " + o.first + "; in Android's Java way: " + why + ".");
        else {
            shut(o);
            o.first = why;
            o.last = o.asked + TRIES;
            o.heard = SystemClock.uptimeMillis();
            start(context, o);
        }
    }

    // Android's Java way: the one its software of March 2026 opened it in.
    @SuppressLint("MissingPermission") // (looked at in heard())
    private static void startJava(Context context, Opening o, int nth) {
        try {
            CameraCharacteristics about = manager(context).getCameraCharacteristics(CAMERA);
            // (its software of November 2026 gives one that's plugged in instead)
            if (Integer.valueOf(CameraCharacteristics.LENS_FACING_EXTERNAL).equals(about.get(CameraCharacteristics.LENS_FACING))) throw new IllegalStateException("another camera");
            Size[] sizes = about.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP).getOutputSizes(ImageFormat.YUV_420_888);
            Range<Integer>[] speeds = about.get(CameraCharacteristics.CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES);
            o.sizes = Arrays.stream(sizes).flatMapToInt((s) -> IntStream.of(s.getWidth(), s.getHeight())).toArray();
            o.speeds = Arrays.stream(speeds).flatMapToInt((r) -> IntStream.of(r.getLower(), r.getUpper())).toArray();
            o.size = sizeFor(o.sizes, o.width);
            manager(context).openCamera(CAMERA, new CameraDevice.StateCallback() {
                @Override
                public void onOpened(CameraDevice camera) {
                    if (o.over) {
                        camera.close();
                        return;
                    }
                    o.device = camera;
                    film(context, o);
                }

                @Override
                public void onDisconnected(CameraDevice camera) {
                    camera.close();
                    lost(o, 409, BUSY);
                }

                @Override
                public void onError(CameraDevice camera, int error) {
                    camera.close();
                    if (error == ERROR_CAMERA_IN_USE || error == ERROR_MAX_CAMERAS_IN_USE) taken(context, o, nth);
                    else failed(context, o, "error " + error);
                }
            }, thread());
        } catch (Exception e) {
            int reason = e instanceof CameraAccessException ? ((CameraAccessException) e).getReason() : 0;
            if (reason == CameraAccessException.CAMERA_IN_USE || reason == CameraAccessException.MAX_CAMERAS_IN_USE) taken(context, o, nth);
            else failed(context, o, said(e));
        }
    }

    // In use: by an app of ours, it lets go of it or answers with its name; otherwise it's tried again for a moment (one
    // being closed just now), and then it's VITURE's gestures or an app that isn't ours.
    private static void taken(Context context, Opening o, int nth) {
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
                else lost(o, 409, BUSY);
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
                if (now == null || (now.device == null && !now.lens) || context.getPackageName().equals(ask.getStringExtra("from"))) return;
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

    // Where its pictures go, and what's done with each.
    private static Surface surface(Opening o) {
        o.reader = ImageReader.newInstance(o.size.getWidth(), o.size.getHeight(), ImageFormat.YUV_420_888, 3);
        o.reader.setOnImageAvailableListener((r) -> {
            Image next = o.over || r != o.reader ? null : r.acquireLatestImage();
            if (next == null) return;
            if (o.latest != null) o.latest.close();
            o.latest = next;
            o.heard = SystemClock.uptimeMillis();
            pictures++;
            give(o);
        }, thread());
        return o.reader.getSurface();
    }

    private static void film(Context context, Opening o) {
        try {
            Surface into = surface(o);
            o.request = o.device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            o.request.addTarget(into);
            o.device.createCaptureSession(Collections.singletonList(into), new CameraCaptureSession.StateCallback() {
                @Override
                public void onConfigured(CameraCaptureSession session) {
                    if (o.over) return;
                    o.session = session;
                    roll(context, o, null);
                }

                @Override
                public void onConfigureFailed(CameraCaptureSession session) {
                    failed(context, o, "it didn't start");
                }
            }, thread());
        } catch (Exception e) {
            failed(context, o, "it didn't start: " + said(e));
        }
    }

    // As many pictures a second as asked for (half of 30 once it's too warm), and fewer in the dark if it can, each one
    // brighter. (into: where to, for the native way to start.)
    private static void roll(Context context, Opening o, Surface into) {
        int fps = o.warm ? Math.min(o.fps, WARM_FPS) : o.fps, best = -1;
        for (int i = 0; i < o.speeds.length; i += 2) {
            int d = best < 0 ? -1 : Math.abs(o.speeds[i + 1] - fps) - Math.abs(o.speeds[best + 1] - fps);
            if (d < 0 || (d == 0 && o.speeds[i] < o.speeds[best])) best = i;
        }
        try {
            if (o.lens) {
                int no = best < 0 ? NeckbandLens.film(into, 0, 0) : NeckbandLens.film(into, o.speeds[best], o.speeds[best + 1]);
                if (no != 0) failed(context, o, "it didn't start: " + NeckbandLens.said(no));
                return;
            }
            if (best >= 0) o.request.set(CaptureRequest.CONTROL_AE_TARGET_FPS_RANGE, new Range<>(o.speeds[best], o.speeds[best + 1]));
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
        int told = o.lens ? NeckbandLens.state() : 0;
        if (told < 0) lost(o, 409, BUSY);
        else if (told > 0) failed(context, o, "error " + told);
        else if (t - o.heard > LATE_MS) failed(context, o, "it gives no picture");
        if (o.over) return;
        wanted.values().removeIf((w) -> !w.waits && t - w.asked > GONE_MS);
        if (wanted.isEmpty()) {
            end(o);
            return;
        }
        if (!o.warm && (o.session != null || o.lens) && tooWarm(context)) {
            o.warm = true;
            roll(context, o, null);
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
        if (o.lens) NeckbandLens.close();
        if (o.device != null) o.device.close();
        if (o.latest != null) o.latest.close();
        if (o.reader != null) o.reader.close();
        o.lens = false;
        o.device = null;
        o.session = null;
        o.latest = null;
        o.reader = null;
    }
}
