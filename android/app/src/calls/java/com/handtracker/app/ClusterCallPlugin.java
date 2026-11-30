package com.handtracker.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * ClusterCall — Cluster Call's page (cluster-call-page.js) on an Android phone, as electron/preload.js's desktop.call is on
 * a computer: hello() -> { me, waiting, settings, shown, error }, devices() -> { devices }, send({ address, signal })
 * -> its reply, settings({ ringWhenClosed }), inCall({ on }) (the screen kept on, and over the lock screen, only
 * while a call rings or goes on); events "signal" (each call's signal) and "shown" ({ on }: the app in front).
 * The service itself: ClusterCallService.java (kept going in the background), ClusterCallServer.java.
 * Outside Tailscale: outside({ action, args }) -> its answer (OutsideManager.java's; "status", "setup", "ice" too), event
 * "outside" (how it is, as that changes); pull({ address, call, after }): what a device of someone else's said back.
 * In Hand Tracker and Cluster too (their Cluster Call page, Cluster's Call tab), with Cluster Call's own app perhaps on the
 * same phone: hello's host ({ host, app, elsewhere, otherInCall }: which of them has this phone's calls, CallHost.java),
 * event "host" as that changes, showOther() (that app brought up).
 */
@CapacitorPlugin(name = "ClusterCall")
public class ClusterCallPlugin extends Plugin implements ClusterCallService.Page {
    static volatile boolean inFront;
    // (the app on the screen, a dialog over it too: it takes the phone's calls; told by its page: a call ringing or going on)
    static volatile boolean visible;
    static volatile boolean inCall;
    // (a call page there to take signals: said by its hello, until the app's page changes — Hand Tracker's own page, say)
    private volatile boolean pageReady;
    private final ExecutorService pool = Executors.newCachedThreadPool();

    @Override
    public void load() {
        ClusterCallService.start(getContext());
        ClusterCallService.page = this;
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                pageReady = false;
            }
        });
        // (the incoming call notification needs this on Android 13+)
        Activity a = getActivity();
        if (Build.VERSION.SDK_INT >= 33 && a != null && ContextCompat.checkSelfPermission(a, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(a, new String[] {Manifest.permission.POST_NOTIFICATIONS}, 4703);
        }
    }

    @Override
    protected void handleOnStart() {
        visible = true;
        ClusterCallService.start(getContext()); // (in front: this app takes the phone's calls)
        CallHost.look(getContext());
    }

    @Override
    protected void handleOnStop() {
        visible = false;
        CallHost.look(getContext());
    }

    @Override
    public boolean ready() {
        return pageReady;
    }

    @Override
    public void onHost(Map<String, Object> host) {
        notifyListeners("host", toJs(host));
    }

    /** The app that has this phone's calls brought up (its Cluster Call page: Hand Tracker's, say). */
    @PluginMethod
    public void showOther(PluginCall call) {
        String pkg = CallHost.holder();
        Activity a = getActivity();
        Intent i = pkg == null || a == null ? null : a.getPackageManager().getLaunchIntentForPackage(pkg);
        if (i == null) {
            call.resolve(new JSObject().put("ok", false));
            return;
        }
        if ("com.handtracker.app".equals(pkg)) i.putExtra(MainActivity.EXTRA_PAGE, "cluster-call.html?in=hand-tracker");
        a.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        call.resolve(new JSObject().put("ok", true));
    }

    @Override
    protected void handleOnResume() {
        inFront = true;
        ClusterCallService.page = this;
        ClusterCallService.stopRinging(getContext()); // (the page rings now)
        JSObject o = new JSObject();
        o.put("on", true);
        notifyListeners("shown", o);
    }

    @Override
    protected void handleOnPause() {
        inFront = false;
        JSObject o = new JSObject();
        o.put("on", false);
        notifyListeners("shown", o);
    }

    @Override
    protected void handleOnDestroy() {
        inFront = false;
        if (ClusterCallService.page == this) ClusterCallService.page = null;
        pool.shutdownNow();
    }

    @Override
    public void onSignal(Map<String, Object> signal) {
        notifyListeners("signal", toJs(signal));
    }

    @Override
    public void onOutside(Map<String, Object> status) {
        notifyListeners("outside", toJs(status));
    }

    private static Map<String, Object> mapOf(JSObject o) {
        try {
            Object p = ClusterCallServer.parse(o == null ? "{}" : o.toString());
            if (p instanceof Map) {
                @SuppressWarnings("unchecked")
                Map<String, Object> m = (Map<String, Object>) p;
                return m;
            }
        } catch (RuntimeException ignored) {
        }
        return new LinkedHashMap<>();
    }

    /** Calls from outside Tailscale: the service's OutsideManager, and setting up (your home, from a computer of yours). */
    @PluginMethod
    public void outside(PluginCall call) {
        String action = call.getString("action", "");
        JSObject args = call.getObject("args", new JSObject());
        pool.execute(() -> {
            ClusterCallService s = ClusterCallService.running;
            if (s == null || s.outside == null) {
                call.resolve(toJs(OutsideLink.error("Cluster Call's service isn't running.")));
                return;
            }
            // (another of the apps has this phone's calls: only it talks to hand-tracker.com, so the phone is one device there)
            if (!s.hosting() && !"status".equals(action)) {
                call.resolve(toJs(OutsideLink.error("Another app on this phone has its calls just now.")));
                return;
            }
            Map<String, Object> a = mapOf(args);
            Map<String, Object> r;
            if ("ice".equals(action)) {
                List<Object> servers = s.outside.ice(String.valueOf(a.get("address")), String.valueOf(a.get("call")));
                r = new LinkedHashMap<>();
                r.put("servers", servers == null ? new ArrayList<Object>() : servers);
            } else if ("setup".equals(action)) r = setup(s);
            else r = s.outside.act(action, a);
            call.resolve(toJs(r));
        });
    }

    // Your home on hand-tracker.com: asked of your computers (as announced); none has one, then made here and told to them.
    private Map<String, Object> setup(ClusterCallService s) {
        Map<String, Object> st = s.outside.status();
        if (!"none".equals(st.get("mode"))) return okMap();
        SharedPreferences p = getContext().getSharedPreferences(ClusterCallService.PREFS, android.content.Context.MODE_PRIVATE);
        List<String> computers = new ArrayList<>();
        try {
            Object o = ClusterCallServer.parse(p.getString("devices", "[]"));
            if (o instanceof List) for (Object d : (List<?>) o) {
                if (!(d instanceof Map)) continue;
                Map<?, ?> m = (Map<?, ?>) d;
                String os = String.valueOf(m.get("os")).toLowerCase(java.util.Locale.ROOT);
                if (Boolean.TRUE.equals(m.get("app")) && m.get("to") == null && m.get("owner") == null && !os.matches("android|ios|web")) computers.add(String.valueOf(m.get("address")));
            }
        } catch (RuntimeException ignored) {
        }
        for (String c : computers) {
            Map<String, Object> r = ClusterCallServer.home(c, null);
            Map<String, Object> h = r == null ? null : ClusterCallServer.homeOf(r.get("home"));
            if (h != null) return s.outside.act("home", h);
        }
        if (tailscaleAddress() == null) return OutsideLink.error("This phone isn't on Tailscale: pair it with one of your devices instead (its pairing link, under Your devices without Tailscale).");
        Map<String, Object> made = OutsideManager.newHome();
        Map<String, Object> args = new LinkedHashMap<>(made);
        args.put("create", true);
        Map<String, Object> r = s.outside.act("home", args);
        for (String c : computers) ClusterCallServer.home(c, made);
        return r;
    }

    private static Map<String, Object> okMap() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ok", true);
        return m;
    }

    /** What a device of someone else's said back about a call this phone made to it (picked up: it can't call back). */
    @PluginMethod
    public void pull(PluginCall call) {
        String address = call.getString("address", "");
        String id = call.getString("call", "");
        Double after = call.getDouble("after", 0.0);
        pool.execute(() -> call.resolve(toJs(ClusterCallServer.pull(address, id, after == null ? 0 : after.longValue()))));
    }

    private static JSObject toJs(Object map) {
        try {
            return JSObject.fromJSONObject(new JSONObject(ClusterCallServer.json(map)));
        } catch (Exception e) {
            return new JSObject();
        }
    }

    /** This phone's Tailscale address (100.64.0.0/10), or null. */
    private static String tailscaleAddress() {
        try {
            for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                for (InetAddress a : Collections.list(ni.getInetAddresses())) {
                    if (a instanceof Inet4Address && ClusterCallServer.onTailnet(a.getHostAddress())) return a.getHostAddress();
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    @PluginMethod
    public void hello(PluginCall call) {
        ClusterCallService.page = this;
        pageReady = true;
        // (which of the phone's apps has its calls, looked at first: so a page opening in front doesn't point elsewhere
        // for a moment)
        pool.execute(() -> {
            CallHost.lookNow(getContext(), 3000);
            Map<String, Object> me = new LinkedHashMap<>();
            me.put("name", ClusterCallService.deviceName(getContext()));
            String ip = tailscaleAddress();
            List<Object> ips = new ArrayList<>();
            if (ip != null) ips.add(ip);
            me.put("ips", ips);
            Map<String, Object> settings = new LinkedHashMap<>();
            settings.put("ringWhenClosed", ClusterCallService.ringWhenClosed(getContext()));
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("me", me);
            out.put("waiting", new ArrayList<Object>(ClusterCallService.takeWaiting()));
            out.put("settings", settings);
            out.put("shown", true);
            ClusterCallService s = ClusterCallService.running;
            String err = s == null ? "" : s.error();
            // (not on Tailscale: fine when it's paired with your devices, or calls someone with their invite, through hand-tracker.com)
            Object mode = s != null && s.outside != null ? s.outside.status().get("mode") : "none";
            if (ip == null && "none".equals(mode)) err = (err.isEmpty() ? "" : err + " ") + "This phone isn't on Tailscale: turn Tailscale on, or pair it with your devices (a pairing link) to call through hand-tracker.com.";
            // (another of the apps has this phone's calls: no error of this one's, its page points to that app)
            Map<String, Object> host = CallHost.state(getContext());
            if (!Boolean.TRUE.equals(host.get("host")) && host.get("elsewhere") != null) err = "";
            out.put("error", err);
            out.put("host", host);
            call.resolve(toJs(out));
        });
    }

    /** Your devices, as a computer of yours last announced them, each asked whether it has Cluster Call now. */
    @PluginMethod
    public void devices(PluginCall call) {
        pool.execute(() -> {
            SharedPreferences p = getContext().getSharedPreferences(ClusterCallService.PREFS, android.content.Context.MODE_PRIVATE);
            List<Map<String, Object>> list = new ArrayList<>();
            try {
                Object o = ClusterCallServer.parse(p.getString("devices", "[]"));
                if (o instanceof List) for (Object d : (List<?>) o) if (d instanceof Map) {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> m = new LinkedHashMap<>((Map<String, Object>) d);
                    list.add(m);
                }
            } catch (RuntimeException ignored) {
            }
            List<Future<Map<String, Object>>> asks = new ArrayList<>();
            for (Map<String, Object> d : list) asks.add(pool.submit(() -> ClusterCallServer.hello(String.valueOf(d.get("address")))));
            List<Object> out = new ArrayList<>();
            for (int i = 0; i < list.size(); i++) {
                Map<String, Object> d = list.get(i), h = null;
                try {
                    h = asks.get(i).get(4, TimeUnit.SECONDS);
                } catch (Exception ignored) {
                }
                d.put("app", h != null);
                d.put("online", h != null || Boolean.TRUE.equals(d.get("online")));
                if (h != null && !d.containsKey("to") && h.get("name") instanceof String && !((String) h.get("name")).isEmpty()) d.put("name", h.get("name"));
                out.add(d);
            }
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("devices", out);
            r.put("announcedAt", p.getLong("devicesAt", 0));
            call.resolve(toJs(r));
        });
    }

    @PluginMethod
    public void send(PluginCall call) {
        String address = call.getString("address", "");
        JSObject signal = call.getObject("signal", new JSObject());
        pool.execute(() -> {
            Object parsed;
            try {
                parsed = ClusterCallServer.parse(signal.toString());
            } catch (RuntimeException e) {
                parsed = null;
            }
            Map<String, Object> reply;
            if (!(parsed instanceof Map) || address.isEmpty()) {
                reply = new LinkedHashMap<>();
                reply.put("ok", false);
                reply.put("error", "Nothing to send.");
            } else {
                @SuppressWarnings("unchecked")
                Map<String, Object> s = (Map<String, Object>) parsed;
                ClusterCallService svc = ClusterCallService.running;
                String me = ClusterCallService.deviceName(getContext());
                if (address.startsWith("o:")) {
                    // (outside Tailscale: through hand-tracker.com)
                    reply = svc != null && svc.outside != null ? svc.outside.send(address, s) : OutsideLink.error("Cluster Call's service isn't running.");
                } else if (svc != null && svc.server() != null && svc.server().pulled(address, s, me)) {
                    reply = okMap(); // (a caller that picks up what's said back from here)
                } else reply = ClusterCallServer.send(address, s, me);
            }
            call.resolve(toJs(reply));
        });
    }

    @PluginMethod
    public void settings(PluginCall call) {
        SharedPreferences p = getContext().getSharedPreferences(ClusterCallService.PREFS, android.content.Context.MODE_PRIVATE);
        Boolean ring = call.getBoolean("ringWhenClosed");
        if (ring != null) p.edit().putBoolean("ringWhenClosed", ring).apply();
        JSObject o = new JSObject();
        o.put("ringWhenClosed", p.getBoolean("ringWhenClosed", true));
        call.resolve(o);
    }

    /** While a call rings or goes on: the screen kept on and the call shown over the lock screen; otherwise neither. */
    @PluginMethod
    public void inCall(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        boolean was = inCall;
        inCall = on;
        if (was && !on) CallHost.look(getContext()); // (the call over: another app may take the calls now)
        // (Hand Tracker and Cluster keep the screen on anyway: MainActivity)
        boolean own = getContext().getResources().getBoolean(R.bool.cluster_call);
        Activity a = getActivity();
        if (a != null) a.runOnUiThread(() -> {
            if (on) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else if (own) a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            if (Build.VERSION.SDK_INT >= 27) {
                a.setShowWhenLocked(on);
                a.setTurnScreenOn(on);
            }
        });
        if (!on) ClusterCallService.stopRinging(getContext());
        call.resolve();
    }
}
