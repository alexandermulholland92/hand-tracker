package com.handtracker.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;

/**
 * Cluster's look for a newer build of this phone's apps every 10 minutes (hourly until the user,
 * 2026-12-17: "Can you make cluster refresh updates faster?"), on Wi-Fi (an unmetered network:
 * a build is over 200 MB), even when it isn't open (Android's JobScheduler, kept through restarts;
 * as often as Android lets it): AppUpdates.autoUpdate updates them by itself, unless the phone is
 * recording or saving a take. Android repeats a job no more often than every 15 minutes, so each look
 * puts in the next, 10 minutes on. Scheduled when Cluster opens (AppUpdatePlugin).
 */
public class AppUpdateJob extends JobService {
    static final int ID = 4701;
    static final long EVERY_MS = 10L * 60 * 1000;

    static void schedule(Context ctx) {
        schedule(ctx, false);
    }

    // (next: the one after a look, in place of the one that ran; else kept if it's already this one)
    static void schedule(Context ctx, boolean next) {
        JobScheduler js = ctx.getSystemService(JobScheduler.class);
        if (js == null) return;
        JobInfo had = js.getPendingJob(ID);
        if (!next && had != null && !had.isPeriodic() && had.getMinLatencyMillis() == EVERY_MS
                && had.getNetworkType() == JobInfo.NETWORK_TYPE_UNMETERED) return;
        js.schedule(new JobInfo.Builder(ID, new ComponentName(ctx, AppUpdateJob.class))
                .setMinimumLatency(EVERY_MS)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                .setPersisted(true)
                .build());
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            try {
                AppUpdates.autoUpdate(getApplicationContext());
            } catch (Exception e) {
                AppUpdates.said(getApplicationContext(), "Couldn't look: " + (e.getMessage() == null ? e.toString() : e.getMessage()));
            }
            jobFinished(params, false);
            schedule(getApplicationContext(), true); // (the next look, 10 minutes on)
        }, "app-update-look").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
