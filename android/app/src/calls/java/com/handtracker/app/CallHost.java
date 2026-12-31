package com.handtracker.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * CallHost — which of this phone's apps with calls takes its calls: Cluster Call (its own app), Cluster (its Call tab)
 * or Hand Tracker (its Cluster Call page), as electron/call-host.js is on a computer (the user, 2026-11-29: "put a call
 * tab in cluster", "have cluster call as a tab in hand tracker"; with several on a device "Whichever is open", several
 * open "Cluster Call, Cluster, Hand Tracker"; each, closed, rings "like Cluster Call"). Only one app on a phone can take
 * them (port 47860, its links to hand-tracker.com's meeting point), so the one that should has them:
 *   an app in a call (or ringing) keeps them until that's over; then the app in front; then the first whose service
 *   waits in the background (Ring when closed on); then the first whose service runs.
 * The apps ask each other through CallHostProvider (a signature permission: only Hand Tracker's own apps, signed with the
 * same key, may ask; Google Play's Hand Tracker, signed with another, can't, so beside it the first to take them keeps
 * them). The one that takes them picks up what the one before kept (its links to hand-tracker.com, your
 * devices as a computer announced them: whichever copy is newest), so the phone stays one device there. An app whose
 * service another one's would stand in for in the background stops its own (one "Ready for calls" notification).
 */
final class CallHost {
    static final String[] ORDER = {"com.handtracker.clustercall", "com.handtracker.cluster", "com.handtracker.app"};
    private static final Map<String, String> NAMES = new LinkedHashMap<>();

    static {
        NAMES.put("com.handtracker.clustercall", "Cluster Call");
        NAMES.put("com.handtracker.cluster", "Cluster");
        NAMES.put("com.handtracker.app", "Hand Tracker");
    }

    private static final ExecutorService one = Executors.newSingleThreadExecutor();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static volatile String holder; // (the other app that has them, while this one hasn't)
    private static volatile boolean holderInCall;
    private static volatile String told = "";
    private static int tries; // (taking the port, in a row: on the one thread)

    private CallHost() {
    }

    static String name(String pkg) {
        String n = NAMES.get(pkg);
        return n == null ? "another app" : n;
    }

    private static Uri uri(String pkg) {
        return Uri.parse("content://" + pkg + ".callhost");
    }

    /** How this app is: { ok, app, open, inCall, host, background, running }. */
    static Bundle mine(Context c) {
        ClusterCallService s = ClusterCallService.running;
        Bundle b = new Bundle();
        b.putBoolean("ok", true);
        b.putString("app", c.getPackageName());
        b.putBoolean("open", ClusterCallPlugin.visible);
        b.putBoolean("inCall", ClusterCallPlugin.inCall);
        b.putBoolean("host", s != null && s.hosting());
        b.putBoolean("running", s != null);
        b.putBoolean("background", s != null && ClusterCallService.ringWhenClosed(c));
        return b;
    }

    /** Another of the apps asked (state, letGo, poke, handoff); null when it isn't on the phone or can't say. */
    private static Bundle ask(Context c, String pkg, String method) {
        try {
            return c.getContentResolver().call(uri(pkg), method, null, null);
        } catch (RuntimeException e) {
            return null; // (not on this phone, an older copy without this, or not one of ours)
        }
    }

    private static boolean on(Bundle b, String key) {
        return b != null && b.getBoolean(key, false);
    }

    /** Which app takes the calls, from how each is (a missing one isn't on the phone, or doesn't run). */
    static String hostFor(Map<String, Bundle> states) {
        for (String k : ORDER) if (on(states.get(k), "host") && on(states.get(k), "inCall")) return k;
        for (String k : ORDER) if (on(states.get(k), "open")) return k;
        for (String k : ORDER) if (on(states.get(k), "background")) return k;
        for (String k : ORDER) if (on(states.get(k), "running")) return k;
        return null;
    }

    /** Look again now (the app in front or not, a call begun or over, another app's word), one look at a time. */
    static void look(Context context) {
        Context c = context.getApplicationContext();
        one.execute(() -> {
            try {
                lookOnce(c);
            } catch (RuntimeException ignored) {
            }
        });
    }

    /** Look now and wait for it (at most ms): the page asking, as it opens, which app has the calls. */
    static void lookNow(Context context, long ms) {
        Context c = context.getApplicationContext();
        // (its service just started by the page's app, there in a moment)
        for (long t = 0; ClusterCallService.running == null && t < ms / 2; t += 100) {
            try {
                Thread.sleep(100);
            } catch (InterruptedException e) {
                return;
            }
        }
        try {
            one.submit(() -> {
                try {
                    lookOnce(c);
                } catch (RuntimeException ignored) {
                }
            }).get(ms, java.util.concurrent.TimeUnit.MILLISECONDS);
        } catch (Exception ignored) {
        }
    }

    /** The others told to look again now (this app's service going: one of them takes the calls). */
    static void pokeOthers(Context context) {
        Context c = context.getApplicationContext();
        one.execute(() -> {
            for (String pkg : ORDER) if (!pkg.equals(c.getPackageName())) ask(c, pkg, "poke");
        });
    }

    static void lookSoon(Context context, long ms) {
        Context c = context.getApplicationContext();
        main.postDelayed(() -> look(c), ms);
    }

    private static void lookOnce(Context c) {
        String me = c.getPackageName();
        Map<String, Bundle> states = new LinkedHashMap<>();
        for (String pkg : ORDER) {
            if (pkg.equals(me)) continue;
            Bundle b = ask(c, pkg, "state");
            if (on(b, "ok")) states.put(pkg, b);
        }
        states.put(me, mine(c));
        String other = null;
        for (String pkg : ORDER) if (!pkg.equals(me) && on(states.get(pkg), "host")) other = pkg;
        ClusterCallService s = ClusterCallService.running;
        if (s == null) {
            setHolder(c, other, other != null && on(states.get(other), "inCall"));
            return;
        }
        boolean want = me.equals(hostFor(states));
        if (want && !s.hosting()) {
            if (other != null) {
                Bundle r = ask(c, other, "letGo");
                if (!on(r, "ok")) {
                    setHolder(c, other, on(r, "inCall"));
                    return;
                }
            }
            handoff(c, states);
            // (the port not let go of yet: once more in a moment, a few times; then at the service's next look, 30 s on —
            // an older copy of one of the apps, which can't say how it is, holding it)
            if (s.take()) tries = 0;
            else if (++tries <= 5) lookSoon(c, 2000);
        } else if (!want && s.hosting() && !ClusterCallPlugin.inCall) {
            s.letGo();
            for (String pkg : ORDER) if (!pkg.equals(me) && states.containsKey(pkg)) ask(c, pkg, "poke");
        }
        if (s.hosting()) setHolder(c, null, false);
        else {
            String h = null;
            for (String pkg : ORDER) if (!pkg.equals(me) && on(states.get(pkg), "host")) h = pkg;
            setHolder(c, h, h != null && on(states.get(h), "inCall"));
        }
        // (not taking them, not in front, not in a call, and another app's service waits in the background before this
        // one would: this one's isn't needed)
        if (!s.hosting() && !ClusterCallPlugin.visible && !ClusterCallPlugin.inCall) {
            String first = null;
            for (String pkg : ORDER) {
                if (on(states.get(pkg), "background")) {
                    first = pkg;
                    break;
                }
            }
            if (first != null && !first.equals(me)) s.stopSelf();
        }
    }

    private static void setHolder(Context c, String pkg, boolean inCall) {
        holder = pkg;
        holderInCall = inCall;
        String t = pkg + "/" + inCall;
        if (t.equals(told)) return;
        told = t;
        ClusterCallService.Page p = ClusterCallService.page;
        if (p != null) p.onHost(state(c));
    }

    /** For the page: { host, app, elsewhere, otherInCall } (as a computer's: electron/main.js hostOf). */
    static Map<String, Object> state(Context c) {
        ClusterCallService s = ClusterCallService.running;
        Map<String, Object> m = new LinkedHashMap<>();
        String h = holder;
        boolean host = s != null && s.hosting();
        m.put("host", host);
        m.put("app", name(c.getPackageName()));
        m.put("elsewhere", host || h == null ? null : name(h));
        m.put("otherInCall", !host && h != null && holderInCall);
        m.put("taken", false);
        return m;
    }

    static String holder() {
        return holder;
    }

    // What the app taking the calls picks up from the one before: the newest copy of its links to hand-tracker.com, and
    // of your devices as announced (the first app in the order having one when none says when it was kept).
    private static void handoff(Context c, Map<String, Bundle> states) {
        SharedPreferences p = c.getSharedPreferences(ClusterCallService.PREFS, Context.MODE_PRIVATE);
        String outside = p.getString("outside", ""), devices = p.getString("devices", "");
        long outsideAt = p.getLong("outsideAt", 0), devicesAt = p.getLong("devicesAt", 0);
        boolean changed = false;
        SharedPreferences.Editor e = p.edit();
        for (String pkg : ORDER) {
            if (pkg.equals(c.getPackageName()) || !states.containsKey(pkg)) continue;
            Bundle b = ask(c, pkg, "handoff");
            if (b == null) continue;
            String o = b.getString("outside", "");
            long oAt = b.getLong("outsideAt", 0);
            if (!o.isEmpty() && (oAt > outsideAt || outside.isEmpty())) {
                outside = o;
                outsideAt = oAt;
                e.putString("outside", o).putLong("outsideAt", oAt);
                changed = true;
            }
            String d = b.getString("devices", "");
            long dAt = b.getLong("devicesAt", 0);
            if (!d.isEmpty() && (dAt > devicesAt || devices.isEmpty())) {
                devices = d;
                devicesAt = dAt;
                e.putString("devices", d).putLong("devicesAt", dAt);
                changed = true;
            }
        }
        if (changed) e.commit();
    }

    /** CallHostProvider's answers, to another of the apps. */
    static Bundle answer(Context c, String method) {
        ClusterCallService s = ClusterCallService.running;
        Bundle out = new Bundle();
        out.putBoolean("ok", true);
        if ("state".equals(method)) return mine(c);
        if ("letGo".equals(method)) {
            if (s != null && s.hosting()) {
                if (ClusterCallPlugin.inCall) {
                    out.putBoolean("ok", false);
                    out.putBoolean("inCall", true);
                    return out;
                }
                s.letGo();
                lookSoon(c, 300); // (how the others are now, once one has taken them)
            }
            return out;
        }
        if ("poke".equals(method)) {
            look(c);
            return out;
        }
        if ("handoff".equals(method)) {
            SharedPreferences p = c.getSharedPreferences(ClusterCallService.PREFS, Context.MODE_PRIVATE);
            out.putString("outside", p.getString("outside", ""));
            out.putLong("outsideAt", p.getLong("outsideAt", 0));
            out.putString("devices", p.getString("devices", ""));
            out.putLong("devicesAt", p.getLong("devicesAt", 0));
            return out;
        }
        out.putBoolean("ok", false);
        return out;
    }
}
