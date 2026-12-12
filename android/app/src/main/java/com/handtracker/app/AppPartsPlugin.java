package com.handtracker.app;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;

/**
 * AppPartsPlugin: the page's parts of the app that its APK leaves out (app-parts.js; the Android Hand Tracker's video
 * converter, readable text and far-away hands' body model: scripts/build-android.js), downloaded the first time they're
 * wanted and kept (AppParts.java).
 *   list() -> { parts: [{ name, title, url, sha256, size, prefixes }] }   (public/app-parts.json: none in an app that has them all)
 *   get({ name, url, sha256, size }) -> { dir }     its folder (its files under it as the app's own are under public/);
 *        "progress" events { name, got, size } while it downloads
 */
@CapacitorPlugin(name = "AppParts")
public class AppPartsPlugin extends Plugin {
    @PluginMethod
    public void list(PluginCall call) {
        JSObject r = new JSObject();
        try (InputStream in = getContext().getAssets().open("public/app-parts.json")) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            for (int n; (n = in.read(buf)) != -1; ) b.write(buf, 0, n);
            JSONObject m = new JSONObject(new String(b.toByteArray(), StandardCharsets.UTF_8));
            org.json.JSONArray parts = m.optJSONArray("parts");
            r.put("parts", parts == null ? new JSArray() : new JSArray(parts.toString()));
        } catch (Exception e) {
            r.put("parts", new JSArray());
        }
        call.resolve(r);
    }

    @PluginMethod
    public void get(PluginCall call) {
        String name = call.getString("name", ""), url = call.getString("url", ""), sha = call.getString("sha256", "");
        long size = call.getDouble("size", -1.0).longValue();
        // (its own thread: a download takes a while, and the app's other calls share the plugins' one)
        new Thread(() -> {
            try {
                java.io.File dir = AppParts.get(getContext(), name, url, sha, size, (got, total) -> {
                    JSObject p = new JSObject();
                    p.put("name", name);
                    p.put("got", got);
                    p.put("size", total);
                    notifyListeners("progress", p);
                });
                JSObject r = new JSObject();
                r.put("dir", dir.getAbsolutePath());
                call.resolve(r);
            } catch (Exception e) {
                call.reject(e.getMessage() == null ? "It couldn't be downloaded." : e.getMessage());
            }
        }, "app-part-" + name).start();
    }
}
