package com.handtracker.app;

import android.content.Context;

import java.util.List;

/**
 * Google Play's Hand Tracker's BrushTrainer: it trains no splats. Google Play lets an app download no native code but
 * from Google Play itself, and Brush's trainer is downloaded the first time it's wanted (src/splats's BrushTrainer.java),
 * so 3D models are built here with COLMAP and OpenMVS alone (the user, 2026-12-12: "Have the play builder build 3d
 * models too", "No splats on Play").
 */
final class BrushTrainer {
    static final long SIZE = 0;

    private BrushTrainer() {
    }

    static boolean possible() {
        return false;
    }

    static boolean here(Context ctx) {
        return false;
    }

    static List<String> command(Context ctx, AppParts.Progress progress) throws Exception {
        throw new Exception("Google Play's Hand Tracker trains no splats.");
    }
}
