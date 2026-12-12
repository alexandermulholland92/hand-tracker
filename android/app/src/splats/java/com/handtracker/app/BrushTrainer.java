package com.handtracker.app;

import android.content.Context;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * BrushTrainer: Brush's trainer (libbrush.so, .github/workflows/brush-android.yml: Gaussian splats trained on the phone's
 * graphics, PhotogrammetryPlugin.java), for 64-bit ARM phones. No APK carries it, to be smaller (the user, 2026-12-12:
 * "optimize the code so that the apk for hand tracker isn't so large", "have 3d builder download brush"): a phone
 * downloads it the first time it builds splats, and keeps it (AppParts.java): the zip on the
 * photogrammetry-tools-android-1 pre-release, its size and SHA-256 as scripts/get-photogrammetry-android.js has them
 * (which checks these against its own). Android 10 on lets an app run no program from its own files, so there it's run
 * through the system's loader (/system/bin/linker64), which loads it as a library is loaded.
 * Hand Tracker's and 3D Models' (src/splats). Google Play's Hand Tracker has its own (src/play/java), which trains no
 * splats: Google Play lets an app download no native code but from Google Play itself.
 */
final class BrushTrainer {
    static final String URL = "https://github.com/alexandermulholland92/hand-tracker/releases/download/photogrammetry-tools-android-1/brush-android-arm64-v8a.zip";
    static final String SHA256 = "1cc996c3c7a677c44dc7feea6155abd0ea1c36eb3e9f4e3c438b541c3fb8f4ac";
    static final long SIZE = 58353352L;
    private static final String LINKER64 = "/system/bin/linker64";

    private BrushTrainer() {
    }

    // Whether this phone can train splats: a 64-bit ARM phone running the app's 64-bit build (Brush is built for those
    // only).
    static boolean possible() {
        return android.os.Process.is64Bit() && Arrays.asList(android.os.Build.SUPPORTED_64_BIT_ABIS).contains("arm64-v8a") && new File(LINKER64).exists();
    }

    // Whether it's been downloaded already.
    static boolean here(Context ctx) {
        return AppParts.have(ctx, "brush", SHA256);
    }

    // How Brush is started: downloaded first if it isn't here yet (progress as it comes).
    static List<String> command(Context ctx, AppParts.Progress progress) throws Exception {
        File dir = AppParts.get(ctx, "brush", URL, SHA256, SIZE, progress);
        File lib = new File(dir, "libbrush.so");
        if (!lib.isFile()) throw new Exception("Brush's download has no libbrush.so.");
        if (android.os.Build.VERSION.SDK_INT >= 29) return new ArrayList<>(Arrays.asList(LINKER64, lib.getAbsolutePath()));
        //noinspection ResultOfMethodCallIgnored
        lib.setExecutable(true, true);
        return new ArrayList<>(Arrays.asList(lib.getAbsolutePath()));
    }
}
