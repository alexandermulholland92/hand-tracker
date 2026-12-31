package com.handtracker.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;

/**
 * Which of the phone's apps with calls takes them (CallHost.java): how this one is, and what it's asked by the others.
 * Only Hand Tracker's own apps may ask: they're signed with the same key (the signature permission this provider has in
 * the app's manifest, CALL_HOST).
 *   call("state") -> { ok, app, open, inCall, host, background, running }
 *   call("letGo") -> { ok } (it stops taking calls, unless it's in one: { ok: false, inCall: true })
 *   call("poke") -> { ok } (it looks again now)
 *   call("handoff") -> { ok, outside, outsideAt, devices, devicesAt } (what it kept, for the one taking them next)
 */
public class CallHostProvider extends ContentProvider {
    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Bundle call(String method, String arg, Bundle extras) {
        String own = getReadPermission(); // (its name: the manifest's, build.gradle's ownPermission)
        if (getContext() == null || own == null || getContext().checkCallingPermission(own) != PackageManager.PERMISSION_GRANTED) {
            throw new SecurityException("Only Hand Tracker's own apps ask this.");
        }
        return CallHost.answer(getContext(), method);
    }

    // (nothing to look up, add, change or take away)
    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sortOrder) {
        return null;
    }

    @Override
    public String getType(Uri uri) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
