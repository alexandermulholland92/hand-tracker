package com.handtracker.app;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;

/**
 * RigServer — remote recording on the phone itself: while it's on, another device (the PC's
 * Hand Tracker, from its Remote recording page, or any browser) starts and stops motion
 * capture with this phone's camera, the same way as on a computer running Hand Tracker
 * (electron/remote-record.js, whose rules this follows): the page (remote-client.html, from the
 * app's own files), its state, a preview of the camera (bigger and more often full screen),
 * and commands, which the page (remote-record-ui.js) carries out and answers.
 *
 * Over Tailscale no code is needed (only your own devices reach the phone there, encrypted);
 * on the local network every request carries the key (shown in the app). Without the key, a
 * request must be addressed to the phone by an address or name of its own (not a website's
 * name, "DNS rebinding"), and a command must be JSON from the page itself.
 *
 *   start({ key }) / stop() / status() / setKey({ key }) -> { on, port, addresses, urls, viewer }
 *   setState({ state: json }); setPreview({ i, jpeg: base64 }); result({ id, result: json })
 *   events: "command" { id, action, details?, settings? }, "wantPreviews" { on, focus }, "status"
 *   storage() -> { free, total, battery: { level, charging, hoursToFull?, currentUa?, chargeUah? },
 *       temperature: { c, of: "battery", overheat } }: the room left in Documents (where takes are
 *       saved), the battery (its time left is worked out by the page, remote-record-ui.js, from
 *       how fast it falls) and its temperature (the only one Android tells an app), overheat
 *       when Android says it's overheating
 *   bluetooth() -> { available, on, error, password: null | "set" }; setBluetoothPassword({ password })
 *       over Bluetooth Low Energy too (BtRigLink.java), while it's on and a Bluetooth password is
 *       set (8 to 63 characters; kept as its key only, encrypted with the app's Keystore key);
 *       "bluetooth" events
 */
@CapacitorPlugin(
    name = "RigServer",
    permissions = {
        @Permission(alias = "bluetooth", strings = { Manifest.permission.BLUETOOTH_ADVERTISE, Manifest.permission.BLUETOOTH_CONNECT }),
    }
)
public class RigServerPlugin extends Plugin {
    private static final int FIRST_PORT = 47821;
    private static final int PORTS_TRIED = 10;
    private static final long PREVIEW_WANTED_MS = 3000;
    private static final long PREVIEW_STALE_MS = 5000;
    private static final long FOCUS_MS = 1500;
    private static final long NEXT_WAIT_MS = 400; // a preview request waits this long for that camera's next picture
    private static final long VIEWER_GONE_MS = 10000;
    private static final long ANSWER_MS = 30000;
    private static final int HEAD_BYTES = 16 * 1024;
    private static final int BODY_BYTES = 8192;
    // (talking to the baby: a quarter of a second of 16 kHz µ-law, 4000 bytes, as base64; twice that at most)
    private static final int TALK_MAX_CHARS = 10700;
    private static final Pattern TALK_BASE64 = Pattern.compile("^[A-Za-z0-9+/]+={0,2}$");
    private static final Set<String> ACTIONS = new HashSet<>(java.util.Arrays.asList(
            "cameras", "record", "stop", "close", "details", "camera", "scan", "pick", "mode", "settings", "sentry", "baby", "timing", "restartApp", "upright", "forward", "plantName",
            "webcam"));
    private static final Set<String> ROLES = new HashSet<>(java.util.Arrays.asList("", "head", "chest", "wrist_left", "wrist_right", "north", "south", "east", "west"));
    private static final Set<String> MODES = new HashSet<>(java.util.Arrays.asList("ego", "stereo", "freeform"));
    // A picked camera's id: "cam:" and its name here ("cam:camera 0, facing back"), any printable
    // characters but quotes and angle brackets (electron/remote-record.js's PICK_ID).
    private static final String PICK_ID = "[^\\x00-\\x1f\\x7f<>\"'`]{1,200}";
    private static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src blob:; media-src blob:; connect-src 'self'; base-uri 'none'; form-action 'none'";

    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ScheduledExecutorService ticker;
    private volatile ServerSocket server;
    private volatile int port = 0;
    private volatile String key = "";
    private volatile String stateJson = "{}";
    private static class Frame {
        final byte[] jpeg;
        final long at;
        Frame(byte[] jpeg, long at) { this.jpeg = jpeg; this.at = at; }
    }
    private final Map<Integer, Frame> previews = new ConcurrentHashMap<>();
    private final Map<Integer, Long> lastSent = new ConcurrentHashMap<>();
    private volatile long wantUntil = 0, focusUntil = 0;
    private volatile boolean wanting = false;
    private volatile Integer focus = null;
    private final Map<Integer, CompletableFuture<String>> pending = new ConcurrentHashMap<>();
    private final AtomicInteger asked = new AtomicInteger();
    private volatile String viewerAddress = null;
    private volatile long viewerSeen = 0;

    // ---------- from the page ----------
    @PluginMethod
    public void start(PluginCall call) {
        String k = call.getString("key", "");
        if (k == null || !k.matches("[A-Za-z0-9_-]{8,64}")) {
            call.reject("A key is needed.");
            return;
        }
        key = k;
        if (server == null) {
            IOException last = null;
            for (int p = FIRST_PORT; p < FIRST_PORT + PORTS_TRIED && server == null; p++) {
                try {
                    ServerSocket s = new ServerSocket();
                    s.setReuseAddress(true);
                    s.bind(new InetSocketAddress(p));
                    server = s;
                    port = p;
                } catch (IOException e) {
                    last = e;
                }
            }
            if (server == null) {
                call.reject("No free port for remote recording" + (last != null ? " (" + last.getMessage() + ")" : "") + ".");
                return;
            }
            final ServerSocket s = server;
            pool.execute(() -> {
                while (!s.isClosed()) {
                    try {
                        final Socket client = s.accept();
                        pool.execute(() -> serve(client));
                    } catch (IOException e) {
                        // closed
                    }
                }
            });
            ticker = Executors.newSingleThreadScheduledExecutor();
            ticker.scheduleWithFixedDelay(this::tick, 1, 1, TimeUnit.SECONDS);
        }
        startBluetooth();
        JSObject st = status();
        notifyListeners("status", st);
        call.resolve(st);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        ServerSocket s = server;
        server = null;
        port = 0;
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
        if (ticker != null) ticker.shutdownNow();
        ticker = null;
        stopBluetooth();
        setWanting(false);
        previews.clear();
        viewerAddress = null;
        JSObject st = status();
        notifyListeners("status", st);
        call.resolve(st);
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(status());
    }

    @PluginMethod
    public void storage(PluginCall call) {
        JSObject o = new JSObject();
        try {
            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOCUMENTS);
            while (dir != null && !dir.exists()) dir = dir.getParentFile();
            StatFs fs = new StatFs((dir != null ? dir : getContext().getFilesDir()).getPath());
            o.put("free", fs.getAvailableBytes());
            o.put("total", fs.getTotalBytes());
        } catch (Exception ignored) {
        }
        Intent b = getContext().registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        int level = b == null ? -1 : b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
        int scale = b == null ? 0 : b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        if (b != null && b.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true) && level >= 0 && scale > 0) {
            JSObject bat = new JSObject();
            bat.put("level", level / (double) scale);
            int status = b.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            // (Plugged in, charging or full.)
            bat.put("charging", b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0 || status == BatteryManager.BATTERY_STATUS_CHARGING);
            BatteryManager bm = (BatteryManager) getContext().getSystemService(Context.BATTERY_SERVICE);
            if (bm != null) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    long ms = bm.computeChargeTimeRemaining();
                    if (ms > 0) bat.put("hoursToFull", ms / 3600000.0);
                }
                // How fast it's draining now and what's left (microamps, microamp-hours; some
                // phones say neither, some milliamps): the page's first guess at the time left.
                long now = bm.getLongProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW);
                long left = bm.getLongProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER);
                if (now != Long.MIN_VALUE && now != 0) bat.put("currentUa", now);
                if (left != Long.MIN_VALUE && left > 0) bat.put("chargeUah", left);
            }
            o.put("battery", bat);
        }
        int tenths = b == null ? Integer.MIN_VALUE : b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, Integer.MIN_VALUE);
        if (tenths != Integer.MIN_VALUE) {
            JSObject t = new JSObject();
            t.put("c", tenths / 10.0);
            t.put("of", "battery");
            t.put("overheat", b.getIntExtra(BatteryManager.EXTRA_HEALTH, -1) == BatteryManager.BATTERY_HEALTH_OVERHEAT);
            o.put("temperature", t);
        }
        call.resolve(o);
    }

    // ---------- over Bluetooth Low Energy (BtRigLink.java) ----------
    private volatile BtRigLink link;
    private volatile String btError = "";

    private boolean btAllowed() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || getPermissionState("bluetooth") == PermissionState.GRANTED;
    }

    private SharedPreferences btPrefs() {
        return getContext().getSharedPreferences("hand-tracker-rig-bluetooth", Context.MODE_PRIVATE);
    }

    // The Bluetooth password's key, kept encrypted with the app's Keystore key.
    private BtRigProtocol.Secret btSecret() {
        String v = btPrefs().getString("secret", null);
        if (v == null) return null;
        try {
            String[] parts = v.split(":", 2);
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, RemotePlugin.secretKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
            JSONObject o = new JSONObject(new String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8));
            return new BtRigProtocol.Secret(o.getString("salt"), o.getInt("iter"), Base64.decode(o.getString("key"), Base64.NO_WRAP));
        } catch (Exception e) {
            return null;
        }
    }

    private JSObject btStatus() {
        JSObject o = new JSObject();
        o.put("available", true);
        o.put("on", link != null && link.on());
        o.put("error", btError);
        o.put("password", btPrefs().contains("secret") ? "set" : JSObject.NULL);
        return o;
    }

    private void btTell() {
        notifyListeners("bluetooth", btStatus());
    }

    private synchronized void startBluetooth() {
        if (link != null || server == null) return;
        BtRigProtocol.Secret secret = btSecret();
        if (secret == null) {
            btError = "";
            btTell();
            return;
        }
        if (!btAllowed()) {
            btError = "Allow Nearby devices for " + getContext().getString(R.string.app_name) + " (Set the password again to be asked).";
            btTell();
            return;
        }
        BtRigLink l = new BtRigLink(getContext(), Build.MODEL, secret, this::relay);
        String why = l.start();
        btError = why == null ? "" : why;
        if (why == null) link = l;
        // (Advertising says it's on a moment later.)
        pool.execute(() -> {
            try {
                Thread.sleep(1500);
            } catch (InterruptedException ignored) {
            }
            btTell();
        });
        btTell();
    }

    private synchronized void stopBluetooth() {
        if (link != null) link.stop();
        link = null;
        btTell();
    }

    @PluginMethod
    public void bluetooth(PluginCall call) {
        call.resolve(btStatus());
    }

    @PluginMethod
    public void setBluetoothPassword(PluginCall call) {
        String pw = call.getString("password", "");
        if (pw == null || pw.length() < 8 || pw.length() > 63) {
            call.reject("A Bluetooth password is 8 to 63 characters.");
            return;
        }
        if (!btAllowed()) {
            requestPermissionForAlias("bluetooth", call, "afterBluetoothPermission");
            return;
        }
        keepBluetoothPassword(call);
    }

    @PermissionCallback
    private void afterBluetoothPermission(PluginCall call) {
        if (!btAllowed()) {
            call.reject(getContext().getString(R.string.app_name) + " needs the Nearby devices permission for Bluetooth.");
            return;
        }
        keepBluetoothPassword(call);
    }

    private void keepBluetoothPassword(PluginCall call) {
        String pw = call.getString("password", "");
        pool.execute(() -> {
            try {
                BtRigProtocol.Secret s = BtRigLink.makeSecret(pw);
                JSONObject o = new JSONObject();
                o.put("salt", s.salt);
                o.put("iter", s.iter);
                o.put("key", Base64.encodeToString(s.key, Base64.NO_WRAP));
                Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
                c.init(Cipher.ENCRYPT_MODE, RemotePlugin.secretKey());
                byte[] sealed = c.doFinal(o.toString().getBytes(StandardCharsets.UTF_8));
                btPrefs().edit().putString("secret", Base64.encodeToString(c.getIV(), Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP)).apply();
                stopBluetooth();
                startBluetooth();
                call.resolve(btStatus());
            } catch (Exception e) {
                call.reject("Couldn't keep it: " + e.getMessage());
            }
        });
    }

    // One request over Bluetooth, to this server as from a phone it trusts (the password was the proof).
    private BtRigProtocol.Answer relay(String method, String pathAndQuery, byte[] body) {
        Request r = new Request();
        r.method = method;
        int q = pathAndQuery.indexOf('?');
        r.path = q < 0 ? pathAndQuery : pathAndQuery.substring(0, q);
        r.query = q < 0 ? "" : pathAndQuery.substring(q + 1);
        r.headers.put("host", "localhost");
        if ("POST".equals(method)) r.headers.put("content-type", "application/json");
        r.body = body == null ? new byte[0] : body;
        r.localAddress = "127.0.0.1";
        r.remoteAddress = "Bluetooth";
        r.relayed = true;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try {
            handle(r, out);
        } catch (Exception e) {
            return new BtRigProtocol.Answer(502, "application/json; charset=utf-8", ("{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}").getBytes(StandardCharsets.UTF_8));
        }
        byte[] all = out.toByteArray();
        int end = find(all, all.length);
        if (end < 0) return new BtRigProtocol.Answer(502, "application/json; charset=utf-8", "{\"error\":\"No answer\"}".getBytes(StandardCharsets.UTF_8));
        String[] lines = new String(all, 0, end, StandardCharsets.ISO_8859_1).split("\r\n");
        int status = 502;
        try {
            status = Integer.parseInt(lines[0].split(" ")[1]);
        } catch (Exception ignored) {
        }
        String type = "";
        for (String l : lines) if (l.toLowerCase(Locale.ROOT).startsWith("content-type:")) type = l.substring(13).trim();
        return new BtRigProtocol.Answer(status, type, java.util.Arrays.copyOfRange(all, end, all.length));
    }

    @PluginMethod
    public void setKey(PluginCall call) {
        String k = call.getString("key", "");
        if (k == null || !k.matches("[A-Za-z0-9_-]{8,64}")) {
            call.reject("That isn't a key.");
            return;
        }
        key = k;
        viewerAddress = null;
        JSObject st = status();
        notifyListeners("status", st);
        call.resolve(st);
    }

    @PluginMethod
    public void setState(PluginCall call) {
        String s = call.getString("state", "{}");
        if (s != null && s.length() < 256 * 1024) stateJson = s;
        call.resolve();
    }

    // This phone recording or saving a take (the page says so as it starts and every 30 seconds
    // meanwhile, remote server on or not: remote-record-ui.js), for Cluster on the same phone,
    // which doesn't update the phone's apps meanwhile (AppStateProvider.java).
    @PluginMethod
    public void setBusy(PluginCall call) {
        AppStateProvider.tell(Boolean.TRUE.equals(call.getBoolean("busy", false)));
        call.resolve();
    }

    @PluginMethod
    public void setPreview(PluginCall call) {
        Integer i = call.getInt("i", -1);
        String b64 = call.getString("jpeg", "");
        if (i != null && i >= 0 && i < 16 && b64 != null && !b64.isEmpty()) {
            try {
                previews.put(i, new Frame(Base64.decode(b64, Base64.DEFAULT), System.currentTimeMillis()));
            } catch (IllegalArgumentException ignored) {
            }
        }
        call.resolve();
    }

    // ---------- the baby monitor's sound, live (baby-monitor.js: 16 kHz mono 16-bit PCM) ----------
    // A tenth of a second of it at a time from the page while someone listens: the last LISTEN_KEEP kept, each
    // numbered (/api/listen answers what came after a number, waiting a moment for it). Wanted while a page asked
    // in the last LISTEN_WANTED_MS ("wantListen" events, { on }).
    private static final int LISTEN_KEEP = 30;
    private static final long LISTEN_WANTED_MS = 5000, LISTEN_WAIT_MS = 1500;
    private final Object listenLock = new Object();
    private final java.util.ArrayDeque<Object[]> listenChunks = new java.util.ArrayDeque<>(); // { seq (Long), pcm (byte[]) }
    private long listenSeq = 0;
    private volatile long listenUntil = 0;
    private final android.os.Handler listenTimer = new android.os.Handler(android.os.Looper.getMainLooper());

    @PluginMethod
    public void listenChunk(PluginCall call) {
        String b64 = call.getString("pcm", "");
        if (b64 != null && !b64.isEmpty() && b64.length() < 100000) {
            try {
                byte[] pcm = Base64.decode(b64, Base64.DEFAULT);
                synchronized (listenLock) {
                    listenChunks.addLast(new Object[] { ++listenSeq, pcm });
                    while (listenChunks.size() > LISTEN_KEEP) listenChunks.removeFirst();
                    listenLock.notifyAll();
                }
            } catch (IllegalArgumentException ignored) {
            }
        }
        call.resolve();
    }
    private void wantListen() {
        long now = System.currentTimeMillis();
        boolean was = listenUntil > now;
        listenUntil = now + LISTEN_WANTED_MS;
        if (was) return;
        JSObject o = new JSObject();
        o.put("on", true);
        notifyListeners("wantListen", o);
        listenTimer.postDelayed(new Runnable() {
            @Override
            public void run() {
                long left = listenUntil - System.currentTimeMillis();
                if (left > 0) {
                    listenTimer.postDelayed(this, left + 50);
                    return;
                }
                JSObject off = new JSObject();
                off.put("on", false);
                notifyListeners("wantListen", off);
            }
        }, LISTEN_WANTED_MS + 50);
    }

    // The screen dimmed while the baby monitor listens (its black screen over the app, baby-monitor.js), or as
    // it was. The app keeps the screen awake already (MainActivity).
    @PluginMethod
    public void dim(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        if (getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                android.view.WindowManager.LayoutParams lp = getActivity().getWindow().getAttributes();
                lp.screenBrightness = on ? 0.02f : android.view.WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE;
                getActivity().getWindow().setAttributes(lp);
            });
        }
        call.resolve();
    }

    @PluginMethod
    public void result(PluginCall call) {
        Integer id = call.getInt("id", -1);
        CompletableFuture<String> f = id == null ? null : pending.remove(id);
        if (f != null) f.complete(call.getString("result", "{}"));
        call.resolve();
    }

    // ---------- status ----------
    private static boolean isTailscale(String a) {
        String[] p = a.replace("::ffff:", "").split("\\.");
        if (p.length != 4) return false;
        try {
            int x = Integer.parseInt(p[0]), y = Integer.parseInt(p[1]);
            return x == 100 && y >= 64 && y <= 127;
        } catch (NumberFormatException e) {
            return false;
        }
    }

    // This phone's addresses another device could use: [address, kind].
    private static List<String[]> addresses() {
        List<String[]> out = new ArrayList<>();
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!ni.isUp() || ni.isLoopback()) continue;
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (!(a instanceof Inet4Address) || a.isLinkLocalAddress()) continue;
                    String ip = a.getHostAddress();
                    String kind = isTailscale(ip) ? "Tailscale" : ni.getName().startsWith("wlan") ? "Wi-Fi" : a.isSiteLocalAddress() ? "local network" : null;
                    if (kind != null) out.add(new String[] { ip, kind });
                }
            }
        } catch (Exception ignored) {
        }
        out.sort((x, y) -> Boolean.compare("Tailscale".equals(x[1]), "Tailscale".equals(y[1])));
        return out;
    }

    private JSObject status() {
        JSObject st = new JSObject();
        boolean on = server != null;
        st.put("on", on);
        st.put("port", on ? port : null);
        JSArray list = new JSArray();
        JSArray urls = new JSArray();
        if (on) {
            for (String[] a : addresses()) {
                JSObject o = new JSObject();
                o.put("address", a[0]);
                o.put("kind", a[1]);
                list.put(o);
                boolean keyed = !"Tailscale".equals(a[1]);
                JSObject u = new JSObject();
                u.put("kind", a[1]);
                u.put("url", "http://" + a[0] + ":" + port + "/" + (keyed ? "#k=" + key : ""));
                u.put("keyed", keyed);
                urls.put(u);
            }
        }
        st.put("addresses", list);
        st.put("urls", urls);
        if (viewerAddress != null && System.currentTimeMillis() - viewerSeen < VIEWER_GONE_MS) {
            JSObject v = new JSObject();
            v.put("address", viewerAddress);
            v.put("seen", viewerSeen);
            st.put("viewer", v);
        } else {
            st.put("viewer", JSObject.NULL);
        }
        return st;
    }

    private void tick() {
        long now = System.currentTimeMillis();
        if (focus != null && now > focusUntil) setFocus(null);
        if (wanting && now > wantUntil) setWanting(false);
        if (viewerAddress != null && now - viewerSeen > VIEWER_GONE_MS) {
            viewerAddress = null;
            notifyListeners("status", status());
        }
    }

    private void setFocus(Integer i) {
        if (i == null ? focus == null : i.equals(focus)) return;
        focus = i;
        // Newly full screen: its next picture is the bigger one (not the small one already here).
        if (i != null) lastSent.put(i, System.currentTimeMillis());
        if (wanting) wantEvent();
    }

    private void setWanting(boolean on) {
        if (wanting == on) return;
        wanting = on;
        wantEvent();
    }

    private void wantEvent() {
        JSObject w = new JSObject();
        w.put("on", wanting);
        w.put("focus", wanting && focus != null ? focus : JSObject.NULL);
        notifyListeners("wantPreviews", w);
    }

    // ---------- requests ----------
    private static class Request {
        String method, path, query;
        Map<String, String> headers = new HashMap<>();
        byte[] body = new byte[0];
        String localAddress, remoteAddress;
        boolean relayed; // over Bluetooth (BtRigLink): its password was the proof
    }

    private void serve(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(15000);
            Request req = read(s);
            if (req == null) return;
            handle(req, s.getOutputStream());
        } catch (Exception ignored) {
            // the other side went away
        }
    }

    private static int find(byte[] b, int len) {
        for (int i = 3; i < len; i++) if (b[i - 3] == '\r' && b[i - 2] == '\n' && b[i - 1] == '\r' && b[i] == '\n') return i + 1;
        return -1;
    }

    private Request read(Socket s) throws IOException {
        InputStream in = s.getInputStream();
        byte[] buf = new byte[HEAD_BYTES];
        int len = 0, end = -1;
        while (end < 0) {
            if (len == buf.length) return null;
            int n = in.read(buf, len, buf.length - len);
            if (n < 0) return null;
            len += n;
            end = find(buf, len);
        }
        String[] lines = new String(buf, 0, end, StandardCharsets.ISO_8859_1).split("\r\n");
        String[] first = lines[0].split(" ");
        if (first.length < 3) return null;
        Request r = new Request();
        r.method = first[0];
        int q = first[1].indexOf('?');
        r.path = q < 0 ? first[1] : first[1].substring(0, q);
        r.query = q < 0 ? "" : first[1].substring(q + 1);
        for (int i = 1; i < lines.length; i++) {
            int c = lines[i].indexOf(':');
            if (c > 0) r.headers.put(lines[i].substring(0, c).trim().toLowerCase(Locale.ROOT), lines[i].substring(c + 1).trim());
        }
        int want = 0;
        try {
            want = Integer.parseInt(r.headers.getOrDefault("content-length", "0"));
        } catch (NumberFormatException e) {
            return null;
        }
        if (want < 0 || want > BODY_BYTES) want = BODY_BYTES + 1;
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        body.write(buf, end, Math.min(len - end, Math.max(want, 0)));
        while (body.size() < want && body.size() <= BODY_BYTES) {
            int n = in.read(buf);
            if (n < 0) break;
            body.write(buf, 0, Math.min(n, want - body.size()));
        }
        r.body = body.toByteArray();
        r.localAddress = s.getLocalAddress().getHostAddress();
        r.remoteAddress = s.getInetAddress().getHostAddress();
        return r;
    }

    private static void send(OutputStream out, int code, String type, byte[] body, String csp) throws IOException {
        String reason = code == 200 ? "OK" : code == 204 ? "No Content" : code == 400 ? "Bad Request" : code == 401 ? "Unauthorized" : code == 403 ? "Forbidden" : code == 404 ? "Not Found" : code == 413 ? "Too Large" : "Error";
        StringBuilder h = new StringBuilder();
        h.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n")
                .append("Content-Type: ").append(type).append("\r\n")
                .append("Content-Length: ").append(body.length).append("\r\n")
                .append("Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n");
        if (csp != null) h.append("Content-Security-Policy: ").append(csp).append("\r\n");
        h.append("\r\n");
        out.write(h.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.write(body);
        out.flush();
    }

    private static void json(OutputStream out, int code, JSONObject o) throws IOException {
        send(out, code, "application/json; charset=utf-8", o.toString().getBytes(StandardCharsets.UTF_8), null);
    }

    private static JSONObject error(String message) {
        JSONObject o = new JSONObject();
        try {
            o.put("error", message);
        } catch (Exception ignored) {
        }
        return o;
    }

    private byte[] asset(String name) throws IOException {
        try (InputStream in = getContext().getAssets().open("public/" + name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[16 * 1024];
            int n;
            while ((n = in.read(b)) > 0) out.write(b, 0, n);
            return out.toByteArray();
        }
    }

    // The names this phone goes by: its addresses, "localhost", a bare name (as Tailscale's
    // short names are) or a Tailscale name (….ts.net). A website's own name is none of these.
    private static boolean ownHost(String hostHeader) {
        String host = hostHeader == null ? "" : hostHeader.toLowerCase(Locale.ROOT).replaceAll(":\\d+$", "").replaceAll("^\\[|\\]$", "");
        if (host.isEmpty()) return false;
        if (host.equals("localhost") || host.endsWith(".ts.net") || host.matches("[a-z0-9]([a-z0-9-]*[a-z0-9])?")) return true;
        for (String[] a : addresses()) if (a[0].equals(host)) return true;
        return host.equals("127.0.0.1");
    }

    // HTTP Basic auth (Home Assistant's MJPEG camera): any username, this phone's key as the password.
    private boolean basicOk(Request r) {
        String a = r.headers.getOrDefault("authorization", "");
        if (!a.startsWith("Basic ")) return false;
        try {
            String up = new String(Base64.decode(a.substring(6).trim(), Base64.DEFAULT), StandardCharsets.UTF_8);
            byte[] pass = up.substring(up.indexOf(':') + 1).getBytes(StandardCharsets.UTF_8);
            byte[] k = key.getBytes(StandardCharsets.UTF_8);
            return k.length > 0 && MessageDigest.isEqual(pass, k);
        } catch (Exception e) {
            return false;
        }
    }

    private boolean authorized(Request r) {
        if (r.relayed) return true;
        if (isTailscale(r.localAddress) && isTailscale(r.remoteAddress) && ownHost(r.headers.get("host"))) return true;
        byte[] given = r.headers.getOrDefault("x-key", "").getBytes(StandardCharsets.UTF_8);
        byte[] k = key.getBytes(StandardCharsets.UTF_8);
        return k.length > 0 && MessageDigest.isEqual(given, k);
    }

    private static String param(String query, String name) {
        for (String part : query.split("&")) {
            int e = part.indexOf('=');
            String k = e < 0 ? part : part.substring(0, e);
            if (k.equals(name)) {
                try {
                    return URLDecoder.decode(e < 0 ? "" : part.substring(e + 1), "UTF-8");
                } catch (Exception ex) {
                    return "";
                }
            }
        }
        return null;
    }

    private static String clean(Object v, int max) {
        String s = v == null || v == JSONObject.NULL ? "" : String.valueOf(v);
        s = s.replaceAll("[\\u0000-\\u001f\\u007f]+", " ").trim();
        return s.length() > max ? s.substring(0, max) : s;
    }

    private void handle(Request r, OutputStream out) throws Exception {
        if ("GET".equals(r.method) && ("/".equals(r.path) || "/index.html".equals(r.path))) {
            send(out, 200, "text/html; charset=utf-8", asset("remote-client.html"), CSP);
            return;
        }
        if ("GET".equals(r.method) && ("/remote-client.js".equals(r.path) || "/screen-modes.js".equals(r.path) || "/view-zoom.js".equals(r.path) || "/appearance.js".equals(r.path) || "/plant-namer-ui.js".equals(r.path)
                || "/glasses.js".equals(r.path) || "/glasses-view.js".equals(r.path))) {
            // (screen-modes.js: full screen and picture-in-picture for a camera; view-zoom.js: a picture zoomed on that
            // screen; appearance.js: the page's look;
            // plant-namer-ui.js: the plant namer's look, a beta; glasses.js, glasses-view.js: XR glasses)
            send(out, 200, "text/javascript; charset=utf-8", asset(r.path.substring(1)), null);
            return;
        }
        if ("GET".equals(r.method) && "/theme.css".equals(r.path)) {
            send(out, 200, "text/css; charset=utf-8", asset("theme.css"), null);
            return;
        }
        if (!r.path.startsWith("/api/")) {
            json(out, 404, error("Not found"));
            return;
        }
        // (Home Assistant's MJPEG camera can't send X-Key: any username, the key as its password, for /api/ha/ only)
        if (!authorized(r) && !(r.path.startsWith("/api/ha/") && basicOk(r))) {
            if (r.path.startsWith("/api/ha/")) {
                byte[] body = error("This phone's key is the password.").toString().getBytes(StandardCharsets.UTF_8);
                out.write(("HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + body.length
                        + "\r\nWWW-Authenticate: Basic realm=\"Hand Tracker\"\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
                out.write(body);
                out.flush();
                return;
            }
            json(out, 401, error("This page's key isn't the one Hand Tracker shows now."));
            return;
        }
        String address = r.remoteAddress;
        boolean newViewer = viewerAddress == null || !viewerAddress.equals(address);
        viewerAddress = address;
        viewerSeen = System.currentTimeMillis();
        if (newViewer) notifyListeners("status", status());

        if ("GET".equals(r.method) && "/api/state".equals(r.path)) {
            JSONObject st;
            try {
                st = new JSONObject(stateJson);
            } catch (Exception e) {
                st = new JSONObject();
            }
            st.put("host", Build.MODEL);
            st.put("wifi", JSONObject.NULL);
            st.put("ha", true); // (its cameras can be Home Assistant's MJPEG cameras: /api/ha/mjpeg)
            json(out, 200, st);
            return;
        }
        // Each camera as Home Assistant's MJPEG camera (the user, 2026-11-26): one picture (/api/ha/still?i=N), or its
        // pictures as they come (/api/ha/mjpeg?i=N), as electron/remote-record.js serves them. Previews are made while
        // it's watched; a stream with no picture for 30 s ends (Home Assistant asks again).
        if ("GET".equals(r.method) && ("/api/ha/still".equals(r.path) || "/api/ha/mjpeg".equals(r.path))) {
            int i;
            try {
                i = Integer.parseInt(String.valueOf(param(r.query, "i")));
            } catch (NumberFormatException e) {
                i = 0;
            }
            if (i < 0 || i >= 16) {
                json(out, 400, error("Which camera? (i=0 for the first)"));
                return;
            }
            if ("/api/ha/still".equals(r.path)) {
                wantUntil = System.currentTimeMillis() + PREVIEW_WANTED_MS;
                setWanting(true);
                for (long t = 0; t < 3000; t += 30) {
                    Frame f = previews.get(i);
                    if (f != null && System.currentTimeMillis() - f.at < PREVIEW_STALE_MS) break;
                    Thread.sleep(30);
                }
                Frame p = previews.get(i);
                if (p == null || System.currentTimeMillis() - p.at > PREVIEW_STALE_MS) json(out, 503, error("That camera isn't running."));
                else send(out, 200, "image/jpeg", p.jpeg, null);
                return;
            }
            out.write("HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n"
                    .getBytes(StandardCharsets.ISO_8859_1));
            out.flush();
            long last = 0, lastSentAt = System.currentTimeMillis();
            while (System.currentTimeMillis() - lastSentAt < 30000) {
                wantUntil = System.currentTimeMillis() + PREVIEW_WANTED_MS;
                setWanting(true);
                Frame f = previews.get(i);
                if (f != null && f.at > last) {
                    last = f.at;
                    lastSentAt = System.currentTimeMillis();
                    out.write(("--frame\r\nContent-Type: image/jpeg\r\nContent-Length: " + f.jpeg.length + "\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
                    out.write(f.jpeg);
                    out.write("\r\n".getBytes(StandardCharsets.ISO_8859_1));
                    out.flush();
                } else Thread.sleep(30);
            }
            return;
        }
        // The baby monitor's sound, live, while its Listen live is on (the page's state says): what came after
        // &after= (a number), waiting a moment for it; its last number in the type, as electron/remote-record.js does.
        if ("GET".equals(r.method) && "/api/listen".equals(r.path)) {
            JSONObject st;
            try {
                st = new JSONObject(stateJson);
            } catch (Exception e) {
                st = new JSONObject();
            }
            JSONObject baby = st.optJSONObject("baby");
            if (baby == null || !baby.optBoolean("armed", false) || !baby.optBoolean("listen", false)) {
                json(out, 409, error("The baby monitor isn't listening live."));
                return;
            }
            wantListen();
            long after;
            try {
                after = Long.parseLong(String.valueOf(param(r.query, "after")));
            } catch (NumberFormatException e) {
                after = -1;
            }
            java.io.ByteArrayOutputStream got = new java.io.ByteArrayOutputStream();
            long seq = -1;
            synchronized (listenLock) {
                long until = System.currentTimeMillis() + LISTEN_WAIT_MS;
                while ((listenChunks.isEmpty() || (after >= 0 && (Long) listenChunks.peekLast()[0] <= after)) && System.currentTimeMillis() < until) {
                    listenLock.wait(Math.max(1, until - System.currentTimeMillis()));
                }
                java.util.List<Object[]> list = new java.util.ArrayList<>(listenChunks);
                if (after < 0) list = list.subList(Math.max(0, list.size() - 5), list.size());
                for (Object[] c : list) {
                    long s = (Long) c[0];
                    if (after >= 0 && s <= after) continue;
                    got.write((byte[]) c[1]);
                    seq = s;
                }
            }
            if (seq < 0) send(out, 204, "application/json; charset=utf-8", new byte[0], null);
            else send(out, 200, "application/octet-stream; seq=" + seq + "; rate=16000", got.toByteArray(), null);
            return;
        }
        if ("GET".equals(r.method) && "/api/preview".equals(r.path)) {
            int i;
            try {
                i = Integer.parseInt(String.valueOf(param(r.query, "i")));
            } catch (NumberFormatException e) {
                i = -1;
            }
            boolean full = "1".equals(param(r.query, "full")) && i >= 0 && i < 16;
            wantUntil = System.currentTimeMillis() + PREVIEW_WANTED_MS;
            if (full) {
                focusUntil = System.currentTimeMillis() + FOCUS_MS;
                setFocus(i);
            }
            setWanting(true);
            // Each request waits for that camera's next picture (the page asks again as soon as it
            // has one, and gets each picture once).
            long since = lastSent.containsKey(i) ? lastSent.get(i) : 0;
            for (long t = 0; t < NEXT_WAIT_MS; t += 15) {
                Frame f = previews.get(i);
                if (f != null && f.at > since) break;
                Thread.sleep(15);
            }
            Frame next = previews.get(i);
            if (next != null) lastSent.put(i, next.at);
            Frame p = previews.get(i);
            if (p == null || System.currentTimeMillis() - p.at > PREVIEW_STALE_MS) send(out, 204, "application/json; charset=utf-8", new byte[0], null);
            else send(out, 200, "image/jpeg", p.jpeg, null);
            return;
        }
        // Talking to the baby (the user, 2026-11-27), as electron/remote-record.js has it: { seq, ulaw: base64 16 kHz
        // G.711 µ-law } a quarter of a second at a time, { stop: true } at the end, for the page's baby monitor to play
        // (baby-monitor.js talkChunk, its alerts paused meanwhile).
        if ("POST".equals(r.method) && "/api/talk".equals(r.path)) {
            String origin = r.headers.get("origin");
            String type = r.headers.getOrDefault("content-type", "");
            if (!type.toLowerCase(Locale.ROOT).startsWith("application/json") || (origin != null && !origin.equals("http://" + r.headers.get("host")))) {
                json(out, 403, error("Only Hand Tracker's own page can do that."));
                return;
            }
            if (r.body.length > 2 * BODY_BYTES) {
                json(out, 413, error("Too long"));
                return;
            }
            JSONObject msg;
            try {
                msg = new JSONObject(new String(r.body, StandardCharsets.UTF_8));
            } catch (Exception e) {
                json(out, 400, error("Not JSON"));
                return;
            }
            JSONObject st;
            try {
                st = new JSONObject(stateJson);
            } catch (Exception e) {
                st = new JSONObject();
            }
            JSONObject baby = st.optJSONObject("baby");
            if (baby == null || !baby.optBoolean("armed", false)) {
                json(out, 409, error("The baby monitor isn't on."));
                return;
            }
            if (!baby.optBoolean("canTalk", false)) {
                json(out, 409, error("This Hand Tracker can't play your voice: update it."));
                return;
            }
            JSObject t = new JSObject();
            if (msg.optBoolean("stop", false)) {
                t.put("stop", true);
            } else {
                String ulaw = msg.optString("ulaw", "");
                long seq = msg.optLong("seq", -1);
                if (seq < 0 || ulaw.isEmpty() || ulaw.length() > TALK_MAX_CHARS || !TALK_BASE64.matcher(ulaw).matches()) {
                    json(out, 400, error("That isn't a piece of sound."));
                    return;
                }
                t.put("seq", seq);
                t.put("ulaw", ulaw);
            }
            notifyListeners("talk", t);
            JSONObject ok = new JSONObject();
            ok.put("ok", true);
            json(out, 200, ok);
            return;
        }
        if ("POST".equals(r.method) && "/api/command".equals(r.path)) {
            // From the page itself: JSON, and (if the browser says where from) this address.
            String origin = r.headers.get("origin");
            String type = r.headers.getOrDefault("content-type", "");
            if (!type.toLowerCase(Locale.ROOT).startsWith("application/json") || (origin != null && !origin.equals("http://" + r.headers.get("host")))) {
                json(out, 403, error("Only Hand Tracker's own page can do that."));
                return;
            }
            if (r.body.length > BODY_BYTES) {
                json(out, 413, error("Too long"));
                return;
            }
            JSONObject msg;
            try {
                msg = new JSONObject(new String(r.body, StandardCharsets.UTF_8));
            } catch (Exception e) {
                json(out, 400, error("Not JSON"));
                return;
            }
            String action = msg.optString("action", "");
            if (!ACTIONS.contains(action)) {
                json(out, 400, error("Unknown action: " + action));
                return;
            }
            JSObject cmd = new JSObject();
            int id = asked.incrementAndGet();
            cmd.put("id", id);
            cmd.put("action", action);
            JSONObject d = msg.optJSONObject("details");
            if (d != null) {
                JSObject details = new JSObject();
                for (String k : new String[] { "contributor", "location", "task" }) details.put(k, clean(d.opt(k), 200));
                cmd.put("details", details);
            }
            // Settings: whether the take details are needed, each camera's video (and its sound)
            // and photo with the take, as booleans; the video's quality, one of camera-video.js's.
            JSONObject st = msg.optJSONObject("settings");
            if (st != null) {
                JSObject settings = new JSObject();
                for (String k : new String[] { "detailsRequired", "video", "sound", "photo" }) {
                    if (st.opt(k) instanceof Boolean) settings.put(k, st.optBoolean(k));
                }
                String q = st.opt("videoQuality") instanceof String ? st.optString("videoQuality") : "";
                if (q.matches("low|standard|high|best")) settings.put("videoQuality", q);
                if (settings.length() > 0) cmd.put("settings", settings);
            }
            // Sentry mode (sentry.js): checked as the computer checks it (cleanSentry in
            // electron/remote-record.js).
            JSObject sentry = cleanSentry(msg.optJSONObject("sentry"));
            if (sentry != null) cmd.put("sentry", sentry);
            // The baby monitor (baby-monitor.js): likewise (cleanBaby in electron/remote-record.js).
            JSObject baby = cleanBaby(msg.optJSONObject("baby"));
            if (baby != null) cmd.put("baby", baby);
            // The cameras to start (picked, with a role), the mode, and a running camera's role,
            // turn and flip: checked as the computer checks them (electron/remote-record.js).
            JSONObject pk = msg.optJSONObject("pick");
            if (pk != null && pk.opt("id") instanceof String && pk.optString("id").matches(PICK_ID)) {
                JSObject pick = new JSObject();
                pick.put("id", pk.optString("id"));
                if (pk.opt("use") instanceof Boolean) pick.put("use", pk.optBoolean("use"));
                if (pk.opt("tracking") instanceof Boolean) pick.put("tracking", pk.optBoolean("tracking"));
                if (pk.opt("secondLook") instanceof Boolean) pick.put("secondLook", pk.optBoolean("secondLook"));
                if (pk.opt("role") instanceof String && ROLES.contains(pk.optString("role"))) pick.put("role", pk.optString("role"));
                cmd.put("pick", pick);
            }
            if (msg.opt("mode") instanceof String && MODES.contains(msg.optString("mode"))) cmd.put("mode", msg.optString("mode"));
            // A camera's own settings (each of a phone's is a webcam: multi-camera.js's WEBCAM_OWN), checked as the
            // computer checks them (cleanWebcam in electron/remote-record.js).
            JSObject webcam = cleanWebcam(msg.optJSONObject("webcam"));
            if (webcam != null) cmd.put("webcam", webcam);
            JSONObject cm = msg.optJSONObject("camera");
            if (cm != null && cm.opt("index") instanceof Integer && cm.optInt("index") >= 0 && cm.optInt("index") <= 3) {
                JSObject camera = new JSObject();
                camera.put("index", cm.optInt("index"));
                if (cm.opt("role") instanceof String && ROLES.contains(cm.optString("role"))) camera.put("role", cm.optString("role"));
                if (cm.opt("rotation") instanceof Integer && java.util.Arrays.asList(0, 90, 180, 270).contains(cm.optInt("rotation"))) camera.put("rotation", cm.optInt("rotation"));
                if (cm.opt("mirror") instanceof Boolean) camera.put("mirror", cm.optBoolean("mirror"));
                cmd.put("camera", camera);
            }
            // The plant namer's request (a beta: plant-namer.js): a running camera and the spot to name, 0-1 of
            // its picture as shown (none: its middle), checked as the computer checks it (cleanPlant).
            JSONObject pl = msg.optJSONObject("plant");
            if (pl != null && pl.opt("index") instanceof Integer && pl.optInt("index") >= 0 && pl.optInt("index") <= 3) {
                JSObject plant = new JSObject();
                plant.put("index", pl.optInt("index"));
                JSONArray sp = pl.optJSONArray("spot");
                if (sp != null && sp.length() == 2 && sp.opt(0) instanceof Number && sp.opt(1) instanceof Number) {
                    double x = sp.optDouble(0), y = sp.optDouble(1);
                    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
                        JSONArray spot = new JSONArray();
                        spot.put(x);
                        spot.put(y);
                        plant.put("spot", spot);
                    }
                }
                cmd.put("plant", plant);
            }
            String missingPart = action.equals("pick") && !cmd.has("pick") ? "Which camera?"
                    : action.equals("plantName") && !cmd.has("plant") ? "Which camera?"
                    : action.equals("camera") && !cmd.has("camera") ? "Which camera?"
                    : action.equals("mode") && !cmd.has("mode") ? "Which mode?"
                    : action.equals("settings") && !cmd.has("settings") ? "Which setting?"
                    : action.equals("sentry") && !cmd.has("sentry") ? "Which Sentry setting?"
                    : action.equals("baby") && !cmd.has("baby") ? "Which baby monitor setting?"
                    : action.equals("webcam") && !cmd.has("webcam") ? "Which camera setting?" : null;
            if (missingPart != null) {
                json(out, 400, error(missingPart));
                return;
            }
            CompletableFuture<String> answer = new CompletableFuture<>();
            pending.put(id, answer);
            notifyListeners("command", cmd);
            String result;
            try {
                result = answer.get(ANSWER_MS, TimeUnit.MILLISECONDS);
            } catch (Exception e) {
                pending.remove(id);
                result = "{\"ok\":false,\"message\":\"Hand Tracker didn't answer.\"}";
            }
            // Only what the page needs: ok, message, the take details still missing, locked.
            JSONObject in = new JSONObject(result);
            JSONObject o = new JSONObject();
            o.put("ok", in.optBoolean("ok", true));
            o.put("message", clean(in.opt("message"), 500));
            JSONArray missing = in.optJSONArray("missing");
            if (missing != null) {
                JSONArray m = new JSONArray();
                for (int k = 0; k < missing.length(); k++) {
                    String f = missing.optString(k);
                    if (f.equals("contributor") || f.equals("location") || f.equals("task")) m.put(f);
                }
                o.put("missing", m);
            }
            if (in.optBoolean("locked", false)) o.put("locked", true);
            // (the plant namer's answer, as words: JSON the page reads, and shows escaped)
            if (in.opt("plant") instanceof String && in.optString("plant").length() <= 20000) o.put("plant", in.optString("plant"));
            json(out, 200, o);
            return;
        }
        json(out, 404, error("Not found"));
    }

    // Sentry mode from the page: shown or not, on or off, its settings, a box of a running camera
    // left out or watched again, or every box watched; ntfy's server (a web address), a new topic
    // or a test; alerts deleted (by their ids) or all of Sentry's files. Only those, each
    // checked; null if there's nothing.
    private static final Pattern NTFY_SERVER = Pattern.compile("^https?://[^\\s/?#]+(/[^\\s?#]*)?$", Pattern.CASE_INSENSITIVE);
    private static final Pattern ALERT_ID = Pattern.compile("^[0-9]{1,15}-[a-z0-9]{1,8}$");
    private static final Pattern HA_WEBHOOK = Pattern.compile("^https?://[^\\s/?#]+/api/webhook/[A-Za-z0-9_-]{1,200}$", Pattern.CASE_INSENSITIVE);
    // The baby monitor from the page: on or off, what sets it off and how readily, its switches, the microphone,
    // alerts deleted (by their ids) or all its clips, a test. Only those, each checked; null if there's nothing.
    private static final Pattern MIC_ID = Pattern.compile("^[\\w+/=.:-]{0,200}$");
    static JSObject cleanBaby(JSONObject s) {
        if (s == null) return null;
        JSObject out = new JSObject();
        for (String k : new String[] { "armed", "soundClip", "videoClip", "listen" }) if (s.opt(k) instanceof Boolean) out.put(k, s.optBoolean(k));
        String trigger = s.optString("trigger", "");
        if (trigger.equals("loud") || trigger.equals("crying")) out.put("trigger", trigger);
        String sens = s.optString("sensitivity", "");
        if (sens.equals("low") || sens.equals("medium") || sens.equals("high")) out.put("sensitivity", sens);
        if (s.opt("mic") instanceof String && MIC_ID.matcher(s.optString("mic")).matches()) out.put("mic", s.optString("mic"));
        JSONArray ids = s.optJSONArray("deleteAlerts");
        if (ids != null && ids.length() >= 1 && ids.length() <= 50) {
            JSArray list = new JSArray();
            boolean ok = true;
            for (int i = 0; i < ids.length(); i++) {
                Object id = ids.opt(i);
                if (!(id instanceof String) || !ALERT_ID.matcher((String) id).matches()) ok = false;
                else list.put(id);
            }
            if (ok) out.put("deleteAlerts", list);
        }
        if (Boolean.TRUE.equals(s.opt("deleteAll"))) out.put("deleteAll", true);
        if (Boolean.TRUE.equals(s.opt("test"))) out.put("test", true);
        return out.length() > 0 ? out : null;
    }
    // A webcam's own settings (cleanWebcam in electron/remote-record.js): its hand model, hands, picture size, frame
    // rate, picture, turn and mirror, night vision, objects, and its own controls.
    private static final java.util.Map<String, java.util.List<?>> WEBCAM_CHOICES = new java.util.HashMap<>();
    static {
        WEBCAM_CHOICES.put("model", java.util.Arrays.asList("lite", "full"));
        WEBCAM_CHOICES.put("hands", java.util.Arrays.asList(1, 2));
        WEBCAM_CHOICES.put("size", java.util.Arrays.asList("auto", "1920x1080", "1280x1024", "1280x960", "1280x720", "1024x768", "800x600", "640x480", "352x288", "320x240"));
        WEBCAM_CHOICES.put("fps", java.util.Arrays.asList(0, 15, 30));
        WEBCAM_CHOICES.put("zoom", java.util.Arrays.asList(100, 150, 200, 300, 400));
        WEBCAM_CHOICES.put("picture", java.util.Arrays.asList("color", "mono"));
        WEBCAM_CHOICES.put("rotation", java.util.Arrays.asList(0, 90, 180, 270));
        WEBCAM_CHOICES.put("night", java.util.Arrays.asList("auto", "on", "off"));
    }

    private static JSObject cleanWebcam(JSONObject o) {
        if (o == null || !(o.opt("id") instanceof String) || !o.optString("id").matches(PICK_ID) || o.optString("id").matches("^(oak|kinect|ps4):.*")) return null;
        JSONObject in = o.optJSONObject("options");
        if (in == null) return null;
        JSObject options = new JSObject();
        for (java.util.Map.Entry<String, java.util.List<?>> c : WEBCAM_CHOICES.entrySet()) {
            Object v = in.opt(c.getKey());
            if ((v instanceof String || v instanceof Integer) && c.getValue().contains(v)) options.put(c.getKey(), v);
        }
        for (String k : new String[] { "mirror", "detect", "showObjects" }) if (in.opt(k) instanceof Boolean) options.put(k, in.optBoolean(k));
        JSONObject c = in.optJSONObject("controls");
        if (c != null) {
            JSObject controls = new JSObject();
            for (String k : new String[] { "brightness", "contrast", "sharpness", "gain", "exposureTime", "colorTemperature" }) {
                Object v = c.opt(k);
                if (v instanceof Number && !(v instanceof Boolean)) {
                    double d = ((Number) v).doubleValue();
                    if (!Double.isNaN(d) && !Double.isInfinite(d) && Math.abs(d) < 1e6) controls.put(k, d);
                }
            }
            for (String k : new String[] { "exposureAuto", "whiteBalanceAuto" }) if (c.opt(k) instanceof Boolean) controls.put(k, c.optBoolean(k));
            if (controls.length() > 0) options.put("controls", controls);
        }
        if (options.length() == 0) return null;
        JSObject out = new JSObject();
        out.put("id", o.optString("id"));
        out.put("options", options);
        return out;
    }

    static JSObject cleanSentry(JSONObject s) {
        if (s == null) return null;
        JSObject out = new JSObject();
        for (String k : new String[] { "shown", "armed", "ignoreAnimals", "trackAnimals", "animalsMotion", "handTracking", "photo", "video", "sound" }) {
            if (s.opt(k) instanceof Boolean) out.put(k, s.optBoolean(k));
        }
        if (s.opt("rows") instanceof Integer && s.optInt("rows") >= 1 && s.optInt("rows") <= 9) out.put("rows", s.optInt("rows"));
        if (s.opt("cols") instanceof Integer && s.optInt("cols") >= 1 && s.optInt("cols") <= 16) out.put("cols", s.optInt("cols"));
        String sens = s.optString("sensitivity", "");
        if (sens.equals("low") || sens.equals("medium") || sens.equals("high")) out.put("sensitivity", sens);
        JSONObject n = s.optJSONObject("ntfy");
        if (n != null) {
            JSObject ntfy = new JSObject();
            for (String k : new String[] { "on", "photo" }) if (n.opt(k) instanceof Boolean) ntfy.put(k, n.optBoolean(k));
            for (String k : new String[] { "newTopic", "test" }) if (Boolean.TRUE.equals(n.opt(k))) ntfy.put(k, true);
            Object server = n.opt("server");
            if (server instanceof String && ((String) server).length() <= 200 && NTFY_SERVER.matcher(((String) server).trim()).matches()) ntfy.put("server", ((String) server).trim());
            if (ntfy.length() > 0) out.put("ntfy", ntfy);
        }
        JSONObject b = s.optJSONObject("box");
        if (b != null && b.opt("camera") instanceof Integer && b.opt("cell") instanceof Integer && b.opt("off") instanceof Boolean
                && b.optInt("camera") >= 0 && b.optInt("camera") < 16 && b.optInt("cell") >= 0 && b.optInt("cell") < 9 * 16) {
            JSObject box = new JSObject();
            box.put("camera", b.optInt("camera"));
            box.put("cell", b.optInt("cell"));
            box.put("off", b.optBoolean("off"));
            out.put("box", box);
        }
        if (Boolean.TRUE.equals(s.opt("watchAll"))) out.put("watchAll", true);
        // Home Assistant's webhook (sentry.js's homeAssistant): on or off, its address (…/api/webhook/<id>), a test.
        JSONObject ha = s.optJSONObject("ha");
        if (ha != null) {
            JSObject h = new JSObject();
            if (ha.opt("on") instanceof Boolean) h.put("on", ha.optBoolean("on"));
            if (Boolean.TRUE.equals(ha.opt("test"))) h.put("test", true);
            Object url = ha.opt("url");
            if (url instanceof String && (((String) url).trim().isEmpty() || (((String) url).length() <= 400 && HA_WEBHOOK.matcher(((String) url).trim()).matches()))) h.put("url", ((String) url).trim());
            if (h.length() > 0) out.put("ha", h);
        }
        // Alerts deleted, with their photos and videos; or every Sentry photo and video.
        JSONArray ids = s.optJSONArray("deleteAlerts");
        if (ids != null && ids.length() >= 1 && ids.length() <= 50) {
            JSONArray kept = new JSONArray();
            for (int i = 0; i < ids.length(); i++) {
                Object id = ids.opt(i);
                if (!(id instanceof String) || !ALERT_ID.matcher((String) id).matches()) { kept = null; break; }
                kept.put(id);
            }
            if (kept != null) out.put("deleteAlerts", kept);
        }
        if (Boolean.TRUE.equals(s.opt("deleteAll"))) out.put("deleteAll", true);
        return out.length() > 0 ? out : null;
    }
}
