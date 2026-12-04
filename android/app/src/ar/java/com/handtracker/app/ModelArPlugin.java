package com.handtracker.app;

import android.app.Activity;
import android.content.Intent;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.ar.core.ArCoreApk;

import java.io.File;
import java.io.FileOutputStream;

/**
 * ModelArPlugin: 3D Models' own AR on Android, with Google's ARCore (the user, 2026-12-02: "See models in AR", and "Build
 * on the phone itself": Android phones scanning with ARCore's tracking and depth, at real size). Only in Hand Tracker
 * (src/ar: the full and play flavors, which have ARCore), registered by name (MainActivity).
 *   available() -> { ar: "yes" | "install" | "no", why }  (install: Google Play Services for AR, from the Play Store, first)
 *   add({ piece (base64), first }) -> {}                               a piece of model-ar.js's pack, into its file
 *   show({ pack? (base64; else the pieces added), name, guessed }) -> {}   ModelArActivity: the model stood where it's tapped
 *   lastStop() -> { why? }                                             why the AR view or scan crashed last time (ArBase)
 *   scan() -> { file, frames }                                         ArScanActivity: its depth pictures, colour pictures
 *                                                                      and places in a file of the app's (read by the page)
 */
@CapacitorPlugin(name = "ModelAR")
public class ModelArPlugin extends Plugin {
    @PluginMethod
    public void available(PluginCall call) {
        ArCoreApk.Availability a = ArCoreApk.getInstance().checkAvailability(getContext());
        JSObject ret = new JSObject();
        if (a == ArCoreApk.Availability.SUPPORTED_INSTALLED) ret.put("ar", "yes");
        else if (a == ArCoreApk.Availability.SUPPORTED_APK_TOO_OLD || a == ArCoreApk.Availability.SUPPORTED_NOT_INSTALLED) ret.put("ar", "install");
        else if (a.isTransient()) ret.put("ar", "install"); // (still finding out: asked again when it's used)
        else {
            ret.put("ar", "no");
            ret.put("why", "This phone can't do AR: ARCore doesn't support it.");
        }
        call.resolve(ret);
    }

    private File packFile() {
        return new File(getContext().getCacheDir(), "ar-model.htpk");
    }

    // A piece of the pack (base64), added to its file (first: the file started again). The page sends a model in pieces:
    // a big model's pack in one message (tens of MB as text, copied several times on the way) ran the app out of memory.
    @PluginMethod
    public void add(PluginCall call) {
        String piece = call.getString("piece");
        if (piece == null) {
            call.reject("No piece.");
            return;
        }
        try (FileOutputStream out = new FileOutputStream(packFile(), !Boolean.TRUE.equals(call.getBoolean("first", false)))) {
            out.write(Base64.decode(piece, Base64.NO_WRAP));
            call.resolve();
        } catch (Throwable e) {
            call.reject("The model couldn't be kept for AR: " + e.getMessage());
        }
    }

    // Why the AR view stopped last time, when it didn't close by itself (a crash): ArBase's note, else Android's own
    // reason for the app's end. Null when it closed as it should. Said once.
    @PluginMethod
    public void lastStop(PluginCall call) {
        JSObject ret = new JSObject();
        String why = ArBase.lastStop(getContext());
        if (why != null) ret.put("why", why);
        call.resolve(ret);
    }

    @PluginMethod
    public void show(PluginCall call) {
        String packed = call.getString("pack");
        File f = packFile();
        if (packed == null && !f.exists()) {
            call.reject("No model.");
            return;
        }
        try {
            if (packed != null) {
                try (FileOutputStream out = new FileOutputStream(f)) {
                    out.write(Base64.decode(packed, Base64.NO_WRAP));
                }
            }
            Intent i = new Intent(getContext(), ModelArActivity.class)
                    .putExtra(ModelArActivity.EXTRA_PACK, f.getAbsolutePath())
                    .putExtra(ModelArActivity.EXTRA_GUESSED, Boolean.TRUE.equals(call.getBoolean("guessed", false)));
            startActivityForResult(call, i, "shown");
        } catch (Throwable e) {
            call.reject("The model couldn't be shown in AR: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void shown(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        String error = data != null ? data.getStringExtra(ArBase.RESULT_ERROR) : null;
        if (error != null) call.reject(error);
        else call.resolve();
    }

    @PluginMethod
    public void scan(PluginCall call) {
        startActivityForResult(call, new Intent(getContext(), ArScanActivity.class), "scanned");
    }

    @ActivityCallback
    private void scanned(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() == Activity.RESULT_OK && data != null && data.getStringExtra(ArScanActivity.RESULT_FILE) != null) {
            JSObject ret = new JSObject();
            ret.put("file", data.getStringExtra(ArScanActivity.RESULT_FILE));
            ret.put("frames", data.getIntExtra(ArScanActivity.RESULT_FRAMES, 0));
            call.resolve(ret);
            return;
        }
        String error = data != null ? data.getStringExtra(ArBase.RESULT_ERROR) : null;
        call.reject(error != null ? error : "Stopped.");
    }
}
