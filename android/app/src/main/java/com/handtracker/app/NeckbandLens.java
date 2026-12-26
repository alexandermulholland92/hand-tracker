package com.handtracker.app;

import android.view.Surface;

/**
 * NeckbandLens — the Pro Neckband's own camera through Android's native camera, for NeckbandCamera (the user, 2026-12-25,
 * after the neckband had updated itself: "I got this error using the neckband with the hand tracker app").
 *
 * VITURE's software of November 2026 (261116V33) changed Android's own Java classes there: for any app but VITURE's,
 * CameraManager says of camera 0 "No available camera" (or opens another one that's plugged in), and Camera.open gives
 * nothing. Android's camera service itself still opens it for every app the person allows the camera, and the native camera
 * (src/neckband/cpp/neckband_lens.c: the NDK's, open to every app) asks that service itself.
 *
 * One opening at a time, all of it from one thread. What's answered is 0, or Android's number for why not (said()).
 */
final class NeckbandLens {
    static final int IN_USE = -10010, TOO_MANY_IN_USE = -10011;
    private static final String[] WHY = {"an unknown error", "not a camera", "disconnected", "not enough memory", "nothing known of it", "a camera error",
            "a camera service error", "closed", "not possible now", "not in that size", "in use", "too many in use", "disabled", "not allowed", "not possible"};

    private NeckbandLens() {
    }

    /** Before the rest: throws (an UnsatisfiedLinkError) in an app built without it. */
    static void load() {
        System.loadLibrary("neckbandlens");
    }

    /** { its sizes, a width and a height in turn }, { its pictures a second, from and to in turn }; null: no such camera. */
    static native int[][] about(String number);

    static native int open(String number);

    /** Its pictures into that surface; or, filming already (null), another speed. */
    static native int film(Surface into, int from, int to);

    /** Since it was opened: 0 nothing, -1 it was taken away, else Android's error. */
    static native int state();

    static native void close();

    static String said(int status) {
        int i = -10000 - status;
        return (i >= 0 && i < WHY.length ? WHY[i] : "error") + " (" + status + ")";
    }
}
