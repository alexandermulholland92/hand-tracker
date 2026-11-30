package com.handtracker.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * ClusterCallService — Cluster Call on an Android phone, kept ready in the background (a foreground service, its
 * notification "Ready for calls"): it runs the phone's call service (ClusterCallServer.java, port 47860), so your
 * devices can ring the phone with the app closed. A call that comes then rings (the incoming call notification,
 * over the lock screen where the phone allows it) and opens the app on it; while the app is open, each signal goes
 * straight to its page (ClusterCallPlugin.java). Started by the app, and when the phone starts when "Ring when closed"
 * is on (ClusterCallBoot.java).
 *
 * Your devices, as a computer of yours announced them (a phone can't ask Tailscale), are kept in its preferences.
 *
 * Outside Tailscale (the user, 2026-11-29: "Can you make cluster call work with a device outside the tailscale
 * network?"): its connections to the meeting point on hand-tracker.com (OutsideManager.java), kept here so a guest's
 * call (a "knock", when Ring for guests is on) rings with the app closed too. Your home's key comes with your devices
 * from a computer of yours (taken the first time only: a phone can't tell whose a device is), or from setup.
 */
public class ClusterCallService extends Service implements ClusterCallServer.Listener {
    static final String PREFS = "cluster_call";
    static final String CHANNEL_READY = "cluster_call_ready";
    static final String CHANNEL_RING = "cluster_call_ring";
    static final int NOTE_READY = 4701;
    static final int NOTE_RING = 4702;
    static final String EXTRA_RING = "com.handtracker.app.CLUSTER_CALL_RING";

    /** The page while it's there: each signal goes to it, and how the calls from outside Tailscale are. */
    interface Page {
        void onSignal(Map<String, Object> signal);

        void onOutside(Map<String, Object> status);

        /** Which app has this phone's calls, as that changes (CallHost.state). */
        void onHost(Map<String, Object> host);

        /** Whether a call page is there to take signals (Hand Tracker's own page, its camera say, isn't). */
        boolean ready();
    }

    static volatile Page page;
    private static final List<Map<String, Object>> waiting = new ArrayList<>();
    private ClusterCallServer server;
    private String startError = "";
    static volatile ClusterCallService running;
    OutsideManager outside;
    // (whether this app has the phone's calls just now: CallHost.java, with Hand Tracker's and Cluster's on the phone too)
    private volatile boolean hosting;
    private final android.os.Handler again = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable lookAgain = new Runnable() {
        @Override
        public void run() {
            CallHost.look(ClusterCallService.this);
            again.postDelayed(this, 30000);
        }
    };

    ClusterCallServer server() {
        return server;
    }

    static void start(Context context) {
        Intent i = new Intent(context, ClusterCallService.class);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i);
        else context.startService(i);
    }

    static boolean ringWhenClosed(Context context) {
        return context.getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean("ringWhenClosed", true);
    }

    static String deviceName(Context context) {
        String n = null;
        try {
            n = Settings.Global.getString(context.getContentResolver(), Settings.Global.DEVICE_NAME);
        } catch (RuntimeException ignored) {
        }
        return n == null || n.trim().isEmpty() ? Build.MODEL : n.trim();
    }

    /** The signals that came before the page listened (the call that opened the app), taken once. */
    static synchronized List<Map<String, Object>> takeWaiting() {
        List<Map<String, Object>> out = new ArrayList<>(waiting);
        waiting.clear();
        return out;
    }

    private static synchronized void keep(Map<String, Object> signal) {
        waiting.add(signal);
        while (waiting.size() > 20) waiting.remove(0);
    }

    String error() {
        return startError;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = this;
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26 && nm != null) {
            NotificationChannel ready = new NotificationChannel(CHANNEL_READY, "Ready for calls", NotificationManager.IMPORTANCE_MIN);
            ready.setDescription("Shown while Cluster Call waits for calls in the background.");
            nm.createNotificationChannel(ready);
            NotificationChannel ring = new NotificationChannel(CHANNEL_RING, "Incoming calls", NotificationManager.IMPORTANCE_HIGH);
            ring.setDescription("A video call from one of your devices.");
            ring.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                    new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            ring.enableVibration(true);
            nm.createNotificationChannel(ring);
        }
        Notification n = readyNotification();
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTE_READY, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(NOTE_READY, n);
        // (its server and its links to hand-tracker.com started only once this app should have the phone's calls: take())
        server = new ClusterCallServer(deviceName(this), ClusterCallServer.PORT, false, this);
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        outside = new OutsideManager(OutsideManager.URL_DEFAULT, new OutsideManager.Store() {
            @Override
            public String get() {
                return prefs.getString("outside", "");
            }

            @Override
            public void set(String json) {
                // (when, so the app taking the calls next knows the newest copy: CallHost.handoff)
                prefs.edit().putString("outside", json).putLong("outsideAt", System.currentTimeMillis()).apply();
            }
        }, () -> deviceName(this), new OutsideManager.Events() {
            @Override
            public void onSignal(Map<String, Object> signal) {
                ClusterCallService.this.onSignal(signal);
            }

            @Override
            public void onChange(Map<String, Object> status) {
                Page p = page;
                if (p != null) p.onOutside(status);
            }
        });
        again.post(lookAgain);
    }

    boolean hosting() {
        return hosting;
    }

    /** This phone's calls taken (CallHost): its server on port 47860 and its links to hand-tracker.com; false if the port isn't free. */
    synchronized boolean take() {
        if (hosting) return true;
        try {
            server.start();
            startError = "";
        } catch (IOException e) {
            startError = "Calls can't come in: port " + ClusterCallServer.PORT + " is taken (" + e.getMessage() + ").";
            return false;
        }
        outside.start();
        hosting = true;
        return true;
    }

    /** ...let go of, for another of the apps on the phone to take. */
    synchronized void letGo() {
        if (!hosting) return;
        hosting = false;
        server.stop();
        outside.stop();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = null;
        again.removeCallbacks(lookAgain);
        letGo();
        CallHost.pokeOthers(this); // (another of the apps takes the calls now, if one should)
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private PendingIntent openApp(boolean ring) {
        Intent i = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (ring) i.putExtra(EXTRA_RING, true);
        // (Hand Tracker: its Cluster Call page, where the call rings; Cluster Call's and Cluster's own page has it)
        if (ring && !getResources().getBoolean(R.bool.cluster_call) && !getResources().getBoolean(R.bool.cluster_app)) i.putExtra(MainActivity.EXTRA_PAGE, "cluster-call.html");
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0);
        return PendingIntent.getActivity(this, ring ? 2 : 1, i, flags);
    }

    private Notification readyNotification() {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL_READY) : new Notification.Builder(this);
        boolean own = getResources().getBoolean(R.bool.cluster_call);
        return b.setSmallIcon(android.R.drawable.sym_call_incoming)
                .setContentTitle(own ? "Cluster Call" : CallHost.name(getPackageName()) + ": Cluster Call")
                .setContentText("Ready for calls from your devices")
                .setContentIntent(openApp(false))
                .setOngoing(true)
                .build();
    }

    /** A call coming with the app not open (or in the background): the incoming call notification, which rings. */
    private void ring(Map<String, Object> signal) {
        Object from = signal.get("from");
        String who = from instanceof Map && ((Map<?, ?>) from).get("name") instanceof String ? (String) ((Map<?, ?>) from).get("name") : "One of your devices";
        if ("knock".equals(signal.get("kind"))) who = who + " (a guest)";
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL_RING) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.sym_call_incoming)
                .setContentTitle(who + " is calling")
                .setContentText((getResources().getBoolean(R.bool.cluster_call) ? "Cluster Call" : CallHost.name(getPackageName())) + ": tap to answer")
                .setCategory(Notification.CATEGORY_CALL)
                .setContentIntent(openApp(true))
                .setFullScreenIntent(openApp(true), true)
                .setAutoCancel(true)
                .setOngoing(true);
        if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(45000);
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(NOTE_RING, b.build());
    }

    static void stopRinging(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(NOTE_RING);
    }

    // ---------- ClusterCallServer.Listener ----------
    @Override
    public Map<String, Object> onSignal(Map<String, Object> signal) {
        Page p = page;
        String kind = String.valueOf(signal.get("kind"));
        boolean rings = "offer".equals(kind) || "knock".equals(kind);
        if (p != null && p.ready()) {
            p.onSignal(signal);
            if (rings && !ClusterCallPlugin.inFront) ring(signal); // (the page rings too, once it's in front)
        } else {
            keep(signal);
            if (rings) ring(signal);
        }
        if ("cancel".equals(kind) || "hangup".equals(kind) || "taken".equals(kind)) stopRinging(this);
        return null;
    }

    @Override
    public void onAnnounce(List<Map<String, Object>> devices, String from, Map<String, Object> home) {
        SharedPreferences.Editor e = getSharedPreferences(PREFS, MODE_PRIVATE).edit();
        e.putString("devices", ClusterCallServer.json(devices));
        e.putLong("devicesAt", System.currentTimeMillis());
        e.apply();
        // (your home on hand-tracker.com: taken the first time only, as a phone can't tell whose the announcing device is)
        if (home != null && outside != null && "none".equals(outside.status().get("mode"))) outside.act("home", home);
    }
}
