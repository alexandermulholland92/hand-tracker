package com.handtracker.app;

import android.annotation.SuppressLint;
import android.opengl.Matrix;
import android.os.Bundle;
import android.view.GestureDetector;
import android.view.MotionEvent;

import com.google.ar.core.Anchor;
import com.google.ar.core.Camera;
import com.google.ar.core.Config;
import com.google.ar.core.Frame;
import com.google.ar.core.HitResult;
import com.google.ar.core.LightEstimate;
import com.google.ar.core.Plane;
import com.google.ar.core.Point;
import com.google.ar.core.Session;
import com.google.ar.core.Trackable;
import com.google.ar.core.TrackingState;

import java.io.File;
import java.nio.file.Files;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;

/**
 * ModelArActivity: a model from 3D Models standing in the room through the camera, at its real size (the user,
 * 2026-12-02: "See models in AR"), with Google's ARCore: the floor or a table found, the model stood where it's tapped
 * (tapped again elsewhere, moved there), turned to face the phone. The model: model-ar.js's pack, in a file
 * (EXTRA_PACK) that ModelArPlugin wrote.
 */
public class ModelArActivity extends ArBase {
    static final String EXTRA_PACK = "pack", EXTRA_GUESSED = "guessed";
    private final ArGl.Model model = new ArGl.Model();
    private final ArrayBlockingQueue<MotionEvent> taps = new ArrayBlockingQueue<>(8);
    private Anchor anchor;
    private float yaw;
    private boolean guessed;
    private String lastLine = "";

    @SuppressLint("ClickableViewAccessibility")
    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        guessed = getIntent().getBooleanExtra(EXTRA_GUESSED, false);
        GestureDetector taps = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onSingleTapUp(MotionEvent e) {
                ModelArActivity.this.taps.offer(MotionEvent.obtain(e));
                return true;
            }

            @Override
            public boolean onDown(MotionEvent e) {
                return true;
            }
        });
        view.setOnTouchListener((v, e) -> taps.onTouchEvent(e));
        say("Point at the floor or a table and move the phone a little, then tap where the model should stand.");
    }

    @Override
    protected Config configure(Session s) {
        Config c = new Config(s);
        c.setPlaneFindingMode(Config.PlaneFindingMode.HORIZONTAL);
        c.setLightEstimationMode(Config.LightEstimationMode.AMBIENT_INTENSITY);
        c.setFocusMode(Config.FocusMode.AUTO);
        c.setUpdateMode(Config.UpdateMode.LATEST_CAMERA_IMAGE);
        return c;
    }

    @Override
    protected void created() throws Exception {
        File f = new File(getIntent().getStringExtra(EXTRA_PACK));
        model.create(Files.readAllBytes(f.toPath()));
    }

    private void tell(String text) {
        if (text.equals(lastLine)) return;
        lastLine = text;
        say(text);
    }

    @Override
    protected void drawFrame(Frame frame, Camera camera) {
        if (camera.getTrackingState() != TrackingState.TRACKING) {
            tell(lost(camera.getTrackingFailureReason()));
            return;
        }
        MotionEvent tap = taps.poll();
        if (tap != null) {
            for (HitResult hit : frame.hitTest(tap)) {
                Trackable t = hit.getTrackable();
                boolean floor = t instanceof Plane && ((Plane) t).getType() == Plane.Type.HORIZONTAL_UPWARD_FACING && ((Plane) t).isPoseInPolygon(hit.getHitPose());
                boolean point = t instanceof Point && ((Point) t).getOrientationMode() == Point.OrientationMode.ESTIMATED_SURFACE_NORMAL;
                if (!floor && !point) continue;
                if (anchor != null) anchor.detach();
                anchor = hit.createAnchor();
                // (turned to face the phone: its front, +z, towards the camera)
                float[] p = anchor.getPose().getTranslation(), c = camera.getPose().getTranslation();
                yaw = (float) Math.atan2(c[0] - p[0], c[2] - p[2]);
                float[] s = model.size;
                tell(String.format(Locale.US, "%.0f × %.0f × %.0f cm%s. Tap elsewhere to move it.", s[0] * 100, s[1] * 100, s[2] * 100,
                        guessed ? " (its real size isn't set: shown 30 cm across)" : ", its real size"));
                break;
            }
            tap.recycle();
        }
        if (anchor == null) {
            tell("Point at the floor or a table and move the phone a little, then tap where the model should stand.");
            return;
        }
        if (anchor.getTrackingState() != TrackingState.TRACKING) return;
        float[] projection = new float[16], viewMatrix = new float[16], vp = new float[16], m = new float[16];
        camera.getProjectionMatrix(projection, 0, 0.03f, 60f);
        camera.getViewMatrix(viewMatrix, 0);
        Matrix.multiplyMM(vp, 0, projection, 0, viewMatrix, 0);
        float[] p = anchor.getPose().getTranslation();
        Matrix.setIdentityM(m, 0);
        Matrix.translateM(m, 0, p[0], p[1], p[2]);
        Matrix.rotateM(m, 0, (float) Math.toDegrees(yaw), 0f, 1f, 0f);
        LightEstimate light = frame.getLightEstimate();
        float l = light.getState() == LightEstimate.State.VALID ? Math.max(0.6f, Math.min(1.3f, light.getPixelIntensity() * 2f)) : 1f;
        model.draw(m, vp, l);
    }
}
