package com.handtracker.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.opengl.GLES20;
import android.opengl.GLSurfaceView;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.google.ar.core.ArCoreApk;
import com.google.ar.core.Camera;
import com.google.ar.core.Config;
import com.google.ar.core.Frame;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingFailureReason;
import com.google.ar.core.exceptions.CameraNotAvailableException;
import com.google.ar.core.exceptions.UnavailableApkTooOldException;
import com.google.ar.core.exceptions.UnavailableDeviceNotCompatibleException;
import com.google.ar.core.exceptions.UnavailableSdkTooOldException;
import com.google.ar.core.exceptions.UnavailableUserDeclinedInstallationException;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

/**
 * ArBase: what 3D Models' AR screens on Android share (ModelArActivity: a model in the room; ArScanActivity: scanning
 * with ARCore's depth): ARCore itself (Google Play Services for AR, installed from the Play Store when it isn't), the
 * camera's permission, a session set up by the screen (configure), the camera's picture drawn full screen, a line of
 * text at the bottom and a Close button. A screen that can't go on says why and closes (its result's "error").
 */
abstract class ArBase extends AppCompatActivity implements GLSurfaceView.Renderer {
    static final String RESULT_ERROR = "error";
    protected GLSurfaceView view;
    protected FrameLayout root;
    protected TextView line;
    protected Session session;
    protected final ArGl.Background background = new ArGl.Background();
    private boolean installAsked;
    private volatile boolean geometryChanged;
    private int width, height;

    // The session's settings for this screen (throws, with a message to show, when the phone can't do what it needs).
    protected abstract Config configure(Session s) throws Exception;

    // On the drawing thread: once its drawing is set up, then each frame (after the camera's picture).
    protected abstract void created() throws Exception;

    protected abstract void drawFrame(Frame frame, Camera camera);

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        root = new FrameLayout(this);
        view = new GLSurfaceView(this);
        view.setPreserveEGLContextOnPause(true);
        view.setEGLContextClientVersion(3); // (OpenGL ES 3: a model's triangles numbered past 65,535)
        view.setEGLConfigChooser(8, 8, 8, 8, 16, 0);
        view.setRenderer(this);
        view.setRenderMode(GLSurfaceView.RENDERMODE_CONTINUOUSLY);
        root.addView(view, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        line = new TextView(this);
        line.setTextColor(Color.WHITE);
        line.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        line.setBackgroundColor(0x99000000);
        int pad = dp(12);
        line.setPadding(pad, pad, pad, pad);
        line.setGravity(Gravity.CENTER);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM);
        lp.setMargins(dp(12), 0, dp(12), dp(24));
        root.addView(line, lp);
        Button close = new Button(this);
        close.setText("Close");
        close.setOnClickListener((v) -> closed());
        FrameLayout.LayoutParams cp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.END);
        cp.setMargins(0, dp(24), dp(12), 0);
        root.addView(close, cp);
        setContentView(root);
        root.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    protected int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    // (Close: nothing made)
    protected void closed() {
        setResult(RESULT_CANCELED);
        finish();
    }

    protected void say(String text) {
        runOnUiThread(() -> line.setText(text));
    }

    protected void fail(String why) {
        ArGl.log("AR stopped: " + why);
        runOnUiThread(() -> {
            setResult(RESULT_CANCELED, new Intent().putExtra(RESULT_ERROR, why));
            finish();
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (session == null) {
            try {
                if (ArCoreApk.getInstance().requestInstall(this, !installAsked) == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                    installAsked = true; // (the Play Store's page for Google Play Services for AR: back here once it's in)
                    return;
                }
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                    ActivityCompat.requestPermissions(this, new String[] {Manifest.permission.CAMERA}, 1);
                    return;
                }
                Session s = new Session(this);
                s.configure(configure(s));
                session = s;
            } catch (UnavailableUserDeclinedInstallationException e) {
                fail("AR needs Google Play Services for AR: install it from the Play Store, then try again.");
                return;
            } catch (UnavailableDeviceNotCompatibleException e) {
                fail("This phone can't do AR: ARCore doesn't support it.");
                return;
            } catch (UnavailableApkTooOldException e) {
                fail("Update Google Play Services for AR in the Play Store, then try again.");
                return;
            } catch (UnavailableSdkTooOldException e) {
                fail("Update Hand Tracker, then try again.");
                return;
            } catch (Exception e) {
                fail(e.getMessage() != null ? e.getMessage() : "AR couldn't start: " + e);
                return;
            }
        }
        try {
            session.resume();
        } catch (CameraNotAvailableException e) {
            session = null;
            fail("The camera is busy (another app may be using it): close that, then try again.");
            return;
        }
        view.onResume();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (session != null) {
            view.onPause();
            session.pause();
        }
    }

    @Override
    protected void onDestroy() {
        if (session != null) {
            session.close();
            session = null;
        }
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int code, @NonNull String[] permissions, @NonNull int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (results.length == 0 || results[0] != PackageManager.PERMISSION_GRANTED) fail("AR needs the camera: allow it for Hand Tracker in the phone's settings.");
    }

    @Override
    public void onSurfaceCreated(GL10 gl, EGLConfig config) {
        GLES20.glClearColor(0f, 0f, 0f, 1f);
        try {
            background.create();
            created();
        } catch (Exception e) {
            fail("AR couldn't draw: " + e.getMessage());
        }
    }

    @Override
    public void onSurfaceChanged(GL10 gl, int w, int h) {
        GLES20.glViewport(0, 0, w, h);
        width = w;
        height = h;
        geometryChanged = true;
    }

    @Override
    public void onDrawFrame(GL10 gl) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT | GLES20.GL_DEPTH_BUFFER_BIT);
        Session s = session;
        if (s == null) return;
        if (geometryChanged) {
            s.setDisplayGeometry(((WindowManager) getSystemService(WINDOW_SERVICE)).getDefaultDisplay().getRotation(), width, height);
            geometryChanged = false;
        }
        s.setCameraTextureName(background.texture);
        try {
            Frame frame = s.update();
            background.draw(frame);
            drawFrame(frame, frame.getCamera());
        } catch (Throwable t) {
            ArGl.log("A frame: " + t);
        }
    }

    // What to do when the camera isn't followed (ARCore's reason).
    protected static String lost(TrackingFailureReason reason) {
        switch (reason) {
            case INSUFFICIENT_LIGHT:
                return "It's too dark: more light, please.";
            case EXCESSIVE_MOTION:
                return "Move the phone more slowly.";
            case INSUFFICIENT_FEATURES:
                return "Point at something with more detail on it (a plain wall or table is hard to follow).";
            case CAMERA_UNAVAILABLE:
                return "The camera isn't available.";
            default:
                return "Move the phone slowly to start.";
        }
    }
}
