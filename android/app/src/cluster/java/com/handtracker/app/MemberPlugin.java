package com.handtracker.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Member — this phone as a member of the cluster, for the Cluster app's page (cluster.js): its own switch
 * (MemberService.java runs Cluster's service here while it's on, any time it's on).
 *   start({ name?, seeds: [the Pis the app knows, as their Tailscale addresses or names] }) -> status
 *   stop() -> status
 *   status() -> { on, running, name, address (this phone's Tailscale address, "" without), port, error, takes (its
 *       Hand Tracker takes can be shared: All files access on) }
 *   allowTakes() -> status   Android's All files access page for this app (the user turns it on there)
 *   selfTest({ check: "animals" | "downloads" }) -> its answer   a check of this phone's own tools, as the iPhone
 *       build's check runs them (cluster/node/phonecheck.py, in the app's Python: NumPy, Pillow, HTTPS, ONNX Runtime,
 *       ffmpeg and the animal model's script; Transmission, libtorrent and the network's counters), for trying a build
 *       on a real phone (2026-12-05: the 32-bit build on a tablet): only once adb has allowed it, with a file
 *       "selftest" in the app's files (adb shell run-as com.handtracker.cluster touch files/selftest: run-as works only
 *       for an app built for debugging, as the APKs made here and on GitHub are; no other app can make it there)
 * Only the Cluster app has it (the "cluster" flavor; MainActivity registers it by name).
 */
@CapacitorPlugin(name = "Member")
public class MemberPlugin extends Plugin {
    private static final Pattern NAME = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$");
    private static final Pattern SEED = Pattern.compile("^[A-Za-z0-9.:-]{1,80}$");

    @Override
    public void load() {
        MemberService.startIfOn(getContext()); // (on as it was left, when the app opens)
    }

    @PluginMethod
    public void start(PluginCall call) {
        Context ctx = getContext();
        SharedPreferences.Editor e = ctx.getSharedPreferences(MemberService.PREFS, Context.MODE_PRIVATE).edit();
        String name = call.getString("name", "");
        if (name != null && NAME.matcher(name).matches()) e.putString("name", name);
        List<String> seeds = new ArrayList<>();
        JSArray given = call.getArray("seeds", new JSArray());
        for (int i = 0; i < given.length() && seeds.size() < 32; i++) {
            String s = given.optString(i, "");
            if (SEED.matcher(s).matches() && !seeds.contains(s)) seeds.add(s);
        }
        if (!seeds.isEmpty()) e.putString("seeds", String.join(",", seeds));
        e.putBoolean("on", true).apply();
        try {
            if (MemberService.running == null) ctx.startForegroundService(new Intent(ctx, MemberService.class));
        } catch (Exception ex) {
            call.reject("This phone couldn't join: " + ex.getMessage());
            return;
        }
        call.resolve(status());
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Context ctx = getContext();
        ctx.getSharedPreferences(MemberService.PREFS, Context.MODE_PRIVATE).edit().putBoolean("on", false).apply();
        ctx.stopService(new Intent(ctx, MemberService.class));
        call.resolve(status());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(status());
    }

    // Android's All files access for this app (its Settings page), so this phone's takes can be shared with the cluster.
    @PluginMethod
    public void allowTakes(PluginCall call) {
        if (android.os.Build.VERSION.SDK_INT < 30) { // (before Android 11 it has them already)
            call.resolve(status());
            return;
        }
        try {
            Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, android.net.Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (Exception e) {
            getContext().startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve(status());
    }

    @PluginMethod
    public void selfTest(PluginCall call) {
        Context ctx = getContext().getApplicationContext();
        String check = call.getString("check", "");
        if (!new File(ctx.getFilesDir(), "selftest").isFile()) {
            call.reject("Only once adb has allowed it.");
            return;
        }
        if (!"animals".equals(check) && !"downloads".equals(check)) {
            call.reject("No such check.");
            return;
        }
        new Thread(() -> {
            try {
                File code = MemberService.copyCode(ctx);
                if (!Python.isStarted()) Python.start(new AndroidPlatform(ctx));
                if (PhoneNative.app == null) PhoneNative.app = ctx;
                File work = new File(ctx.getCacheDir(), "selftest-" + check);
                MemberService.deleteAll(work);
                //noinspection ResultOfMethodCallIgnored
                work.mkdirs();
                JSONObject env = new JSONObject().put("HT_CLUSTER_PLATFORM", "android").put("HOME", ctx.getFilesDir().getAbsolutePath());
                String answer = Python.getInstance().getModule("htmember").callAttr("check", code.getAbsolutePath(), check, work.getAbsolutePath(), env.toString()).toString();
                call.resolve(new JSObject(answer));
            } catch (Throwable e) {
                call.reject("The check couldn't run: " + e);
            }
        }, "cluster-selftest").start();
    }

    private JSObject status() {
        SharedPreferences p = getContext().getSharedPreferences(MemberService.PREFS, Context.MODE_PRIVATE);
        JSObject o = new JSObject();
        o.put("on", p.getBoolean("on", false));
        o.put("running", MemberService.running != null);
        o.put("name", p.getString("name", MemberService.defaultName()));
        o.put("address", MemberService.findTailscale());
        o.put("port", MemberService.PORT);
        o.put("error", MemberService.lastError);
        // (whether its takes can be shared: All files access, Android 11+; before that, the storage permission it has)
        o.put("takes", android.os.Build.VERSION.SDK_INT < 30 || android.os.Environment.isExternalStorageManager());
        return o;
    }
}
