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
 *   show({ pack (base64: model-ar.js's), name, guessed }) -> {}       ModelArActivity: the model stood where it's tapped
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

    @PluginMethod
    public void show(PluginCall call) {
        String packed = call.getString("pack");
        if (packed == null) {
            call.reject("No model.");
            return;
        }
        try {
            File f = new File(getContext().getCacheDir(), "ar-model.htpk");
            try (FileOutputStream out = new FileOutputStream(f)) {
                out.write(Base64.decode(packed, Base64.NO_WRAP));
            }
            Intent i = new Intent(getContext(), ModelArActivity.class)
                    .putExtra(ModelArActivity.EXTRA_PACK, f.getAbsolutePath())
                    .putExtra(ModelArActivity.EXTRA_GUESSED, Boolean.TRUE.equals(call.getBoolean("guessed", false)));
            startActivityForResult(call, i, "shown");
        } catch (Exception e) {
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
