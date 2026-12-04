package com.handtracker.app;

import android.content.Intent;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.media.Image;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.widget.Button;
import android.widget.FrameLayout;

import com.google.ar.core.Camera;
import com.google.ar.core.CameraIntrinsics;
import com.google.ar.core.Config;
import com.google.ar.core.Frame;
import com.google.ar.core.Pose;
import com.google.ar.core.Session;
import com.google.ar.core.TrackingState;
import com.google.ar.core.exceptions.NotYetAvailableException;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * ArScanActivity: a small object scanned with this phone's own camera and ARCore (the user, 2026-12-02: "Build on the
 * phone itself": Android phones scanning with Google's ARCore, its tracking and depth, at real size): while recording,
 * 5 times a second, ARCore's depth picture (millimetres, from the phone's moves or its depth sensor), the colour picture
 * taken with it, and where the phone was then, into a file (the result's "file"), which 3D Models fuses into a model
 * (model-scan.js, with these places). Each frame in the file: a 4-byte little-endian length, its JSON ({ w, h, fx, fy,
 * cx, cy: the depth picture's size and its camera's focal lengths and middle in its pixels; colourW, colourH; u: when (ms);
 * pose: { R (3 x 3 by rows), t (m) }: the camera's points (x right, y down, z ahead, metres) into ARCore's world;
 * depthBytes, colourBytes }), its depth (16-bit, little-endian, rows top to bottom, 0 where not known), its JPEG.
 */
public class ArScanActivity extends ArBase {
    static final String RESULT_FILE = "file", RESULT_FRAMES = "frames";
    private static final long EVERY_MS = 200;
    private static final int MOST = 300;
    private volatile boolean recording;
    private long lastAt;
    private int frames;
    private OutputStream out;
    private File file;
    private Button go;
    private String lastLine = "";

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        go = new Button(this);
        go.setText("Start");
        go.setOnClickListener((v) -> {
            if (!recording) begin();
            else done();
        });
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        lp.setMargins(0, 0, 0, dp(110));
        root.addView(go, lp);
        say("Point at the object, about 30 to 50 cm away, and press Start; then go slowly all the way round it, and round again from higher up.");
    }

    @Override
    protected Config configure(Session s) {
        if (!s.isDepthModeSupported(Config.DepthMode.AUTOMATIC)) {
            throw new UnsupportedOperationException("This phone doesn't measure depth with ARCore (its Depth API), so it can't scan: build the model from pictures instead.");
        }
        Config c = new Config(s);
        c.setDepthMode(Config.DepthMode.AUTOMATIC);
        c.setFocusMode(Config.FocusMode.AUTO);
        c.setUpdateMode(Config.UpdateMode.LATEST_CAMERA_IMAGE);
        c.setPlaneFindingMode(Config.PlaneFindingMode.DISABLED);
        return c;
    }

    @Override
    protected void created() {}

    private void tell(String text) {
        if (text.equals(lastLine)) return;
        lastLine = text;
        say(text);
    }

    private void begin() {
        try {
            file = new File(getCacheDir(), "ar-scan.bin");
            out = new BufferedOutputStream(new FileOutputStream(file), 1 << 20);
            frames = 0;
            recording = true;
            go.setText("Stop");
        } catch (IOException e) {
            fail("The scan couldn't be kept: " + e.getMessage());
        }
    }

    private void done() {
        recording = false;
        try {
            if (out != null) out.close();
        } catch (IOException ignored) {
        }
        out = null;
        if (frames < 5) {
            fail("Too few depth pictures for a model: go round the object more slowly.");
            return;
        }
        setResult(RESULT_OK, new Intent().putExtra(RESULT_FILE, file.getAbsolutePath()).putExtra(RESULT_FRAMES, frames));
        finish();
    }

    @Override
    protected void closed() {
        recording = false;
        try {
            if (out != null) out.close();
        } catch (IOException ignored) {
        }
        if (file != null) file.delete();
        super.closed();
    }

    @Override
    protected void drawFrame(Frame frame, Camera camera) {
        if (camera.getTrackingState() != TrackingState.TRACKING) {
            tell(lost(camera.getTrackingFailureReason()));
            return;
        }
        if (!recording) {
            tell("Point at the object, about 30 to 50 cm away, and press Start; then go slowly all the way round it, and round again from higher up.");
            return;
        }
        long now = SystemClock.uptimeMillis();
        if (now - lastAt < EVERY_MS) return;
        lastAt = now;
        try (Image depth = frame.acquireDepthImage16Bits(); Image colour = frame.acquireCameraImage()) {
            // (the first picture kept only once the middle's depth is measured: ARCore's depth comes from the phone's
            // moves, so it's thin until the phone has moved a little, and the model starts from that first picture)
            if (frames == 0 && middleKnown(depth) < 0.5f) {
                tell("Move the phone a little side to side, with the object in the middle: it's still measuring its depth.");
                return;
            }
            write(frame, camera, depth, colour);
            frames++;
            tell(String.format(Locale.US, "Recording: %d depth pictures. Go slowly all the way round, then press Stop.", frames));
            if (frames >= MOST) runOnUiThread(this::done);
        } catch (NotYetAvailableException e) {
            // (its depth not ready yet: the phone has to move a little first)
        } catch (IOException e) {
            fail("The scan couldn't be kept: " + e.getMessage());
        }
    }

    // How much of the depth picture's middle (its middle 40% each way) has a depth from 12 cm to 2.5 m (0-1).
    private static float middleKnown(Image depth) {
        int w = depth.getWidth(), h = depth.getHeight();
        Image.Plane plane = depth.getPlanes()[0];
        ByteBuffer buf = plane.getBuffer().order(ByteOrder.LITTLE_ENDIAN);
        int row = plane.getRowStride(), known = 0, all = 0;
        for (int y = (int) (h * 0.3f); y < h * 0.7f; y++) {
            for (int x = (int) (w * 0.3f); x < w * 0.7f; x++) {
                int mm = buf.getShort(y * row + x * 2) & 0xffff;
                all++;
                if (mm >= 120 && mm <= 2500) known++;
            }
        }
        return all > 0 ? known / (float) all : 0f;
    }

    private void write(Frame frame, Camera camera, Image depth, Image colour) throws IOException {
        int dw = depth.getWidth(), dh = depth.getHeight();
        Image.Plane plane = depth.getPlanes()[0];
        ByteBuffer buf = plane.getBuffer().order(ByteOrder.LITTLE_ENDIAN);
        int row = plane.getRowStride();
        byte[] d = new byte[dw * dh * 2];
        for (int y = 0; y < dh; y++) {
            buf.position(y * row);
            buf.get(d, y * dw * 2, dw * 2);
        }
        byte[] jpeg = jpeg(colour);
        // The depth picture covers the colour picture: its camera's numbers scaled to it
        CameraIntrinsics k = camera.getImageIntrinsics();
        float[] f = k.getFocalLength(), c = k.getPrincipalPoint();
        int[] size = k.getImageDimensions();
        float sx = dw / (float) size[0], sy = dh / (float) size[1];
        // Where the camera was: ARCore's pose (OpenGL's camera: y up, looking down -z) turned to x right, y down, z ahead
        Pose pose = camera.getPose();
        float[] m = new float[16];
        pose.toMatrix(m, 0);
        JSONArray r = new JSONArray(), t = new JSONArray();
        try {
            for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) r.put((double) (m[j * 4 + i] * (j == 0 ? 1 : -1)));
            t.put((double) m[12]).put((double) m[13]).put((double) m[14]);
            JSONObject head = new JSONObject()
                    .put("w", dw).put("h", dh).put("fx", f[0] * sx).put("fy", f[1] * sy).put("cx", c[0] * sx).put("cy", c[1] * sy)
                    .put("colourW", colour.getWidth()).put("colourH", colour.getHeight()).put("u", frame.getTimestamp() / 1e6)
                    .put("pose", new JSONObject().put("R", r).put("t", t)).put("depthBytes", d.length).put("colourBytes", jpeg.length);
            byte[] h = head.toString().getBytes(StandardCharsets.UTF_8);
            out.write(ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(h.length).array());
            out.write(h);
            out.write(d);
            out.write(jpeg);
        } catch (org.json.JSONException e) {
            throw new IOException(e.getMessage());
        }
    }

    // The camera's picture (YUV_420_888) as a JPEG.
    private static byte[] jpeg(Image image) {
        int w = image.getWidth(), h = image.getHeight();
        byte[] nv21 = new byte[w * h * 3 / 2];
        Image.Plane[] p = image.getPlanes();
        ByteBuffer y = p[0].getBuffer();
        int yRow = p[0].getRowStride();
        for (int r = 0; r < h; r++) {
            y.position(r * yRow);
            y.get(nv21, r * w, w);
        }
        ByteBuffer u = p[1].getBuffer(), v = p[2].getBuffer();
        int uvRow = p[1].getRowStride(), uvPixel = p[1].getPixelStride();
        int at = w * h;
        for (int r = 0; r < h / 2; r++) {
            for (int col = 0; col < w / 2; col++) {
                int i = r * uvRow + col * uvPixel;
                nv21[at++] = v.get(i);
                nv21[at++] = u.get(i);
            }
        }
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        new YuvImage(nv21, ImageFormat.NV21, w, h, null).compressToJpeg(new Rect(0, 0, w, h), 88, bytes);
        return bytes.toByteArray();
    }
}
