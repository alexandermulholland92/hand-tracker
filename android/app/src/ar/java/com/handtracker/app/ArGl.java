package com.handtracker.app;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.GLUtils;
import android.util.Log;

import com.google.ar.core.Coordinates2d;
import com.google.ar.core.Frame;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * ArGl: the drawing shared by 3D Models' AR on Android (ModelArActivity, ArScanActivity): the camera's picture behind
 * everything (ARCore's own texture), and a model from model-ar.js's "pack" (plain meshes in metres: its JSON says
 * where each one's positions, normals, picture places, colours and triangles are in the bytes after it), lit softly.
 */
final class ArGl {
    private static final String TAG = "HandTrackerAR";

    private ArGl() {}

    static int shader(int type, String code) {
        int s = GLES20.glCreateShader(type);
        GLES20.glShaderSource(s, code);
        GLES20.glCompileShader(s);
        int[] ok = new int[1];
        GLES20.glGetShaderiv(s, GLES20.GL_COMPILE_STATUS, ok, 0);
        if (ok[0] == 0) {
            String why = GLES20.glGetShaderInfoLog(s);
            GLES20.glDeleteShader(s);
            throw new IllegalStateException("A shader didn't compile: " + why);
        }
        return s;
    }

    static int program(String vertex, String fragment) {
        int p = GLES20.glCreateProgram();
        GLES20.glAttachShader(p, shader(GLES20.GL_VERTEX_SHADER, vertex));
        GLES20.glAttachShader(p, shader(GLES20.GL_FRAGMENT_SHADER, fragment));
        GLES20.glLinkProgram(p);
        int[] ok = new int[1];
        GLES20.glGetProgramiv(p, GLES20.GL_LINK_STATUS, ok, 0);
        if (ok[0] == 0) throw new IllegalStateException("A shader program didn't link: " + GLES20.glGetProgramInfoLog(p));
        return p;
    }

    static FloatBuffer floats(float[] v) {
        FloatBuffer b = ByteBuffer.allocateDirect(v.length * 4).order(ByteOrder.nativeOrder()).asFloatBuffer();
        b.put(v).position(0);
        return b;
    }

    // ---------- The camera's picture, full screen, behind the rest ----------
    static final class Background {
        private static final String VERTEX = "attribute vec4 a_Position;\nattribute vec2 a_Uv;\nvarying vec2 v_Uv;\n"
                + "void main() { gl_Position = a_Position; v_Uv = a_Uv; }\n";
        private static final String FRAGMENT = "#extension GL_OES_EGL_image_external : require\nprecision mediump float;\n"
                + "varying vec2 v_Uv;\nuniform samplerExternalOES u_Camera;\nvoid main() { gl_FragColor = texture2D(u_Camera, v_Uv); }\n";
        private final FloatBuffer quad = floats(new float[] {-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f});
        private final FloatBuffer uvs = floats(new float[8]);
        int texture;
        private int program, aPosition, aUv;

        void create() {
            int[] t = new int[1];
            GLES20.glGenTextures(1, t, 0);
            texture = t[0];
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
            program = program(VERTEX, FRAGMENT);
            aPosition = GLES20.glGetAttribLocation(program, "a_Position");
            aUv = GLES20.glGetAttribLocation(program, "a_Uv");
        }

        void draw(Frame frame) {
            // (which part of the camera's picture fills the screen, as the screen turns)
            if (frame.hasDisplayGeometryChanged()) {
                quad.position(0);
                uvs.position(0);
                frame.transformCoordinates2d(Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, quad, Coordinates2d.TEXTURE_NORMALIZED, uvs);
                quad.position(0);
                uvs.position(0);
            }
            if (frame.getTimestamp() == 0) return; // (no picture yet)
            GLES20.glDisable(GLES20.GL_DEPTH_TEST);
            GLES20.glDepthMask(false);
            GLES20.glUseProgram(program);
            GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture);
            GLES20.glVertexAttribPointer(aPosition, 2, GLES20.GL_FLOAT, false, 0, quad);
            GLES20.glVertexAttribPointer(aUv, 2, GLES20.GL_FLOAT, false, 0, uvs);
            GLES20.glEnableVertexAttribArray(aPosition);
            GLES20.glEnableVertexAttribArray(aUv);
            GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
            GLES20.glDisableVertexAttribArray(aPosition);
            GLES20.glDisableVertexAttribArray(aUv);
            GLES20.glDepthMask(true);
            GLES20.glEnable(GLES20.GL_DEPTH_TEST);
        }
    }

    // ---------- A model from model-ar.js's pack ----------
    static final class Model {
        private static final String VERTEX = "uniform mat4 u_Mvp;\nuniform mat4 u_Model;\n"
                + "attribute vec3 a_Position;\nattribute vec3 a_Normal;\nattribute vec2 a_Uv;\nattribute vec4 a_Colour;\n"
                + "varying vec3 v_Normal;\nvarying vec2 v_Uv;\nvarying vec4 v_Colour;\n"
                + "void main() { gl_Position = u_Mvp * vec4(a_Position, 1.0); v_Normal = (u_Model * vec4(a_Normal, 0.0)).xyz; v_Uv = a_Uv; v_Colour = a_Colour; }\n";
        private static final String FRAGMENT = "precision mediump float;\n"
                + "uniform int u_Mode;\nuniform vec4 u_Colour;\nuniform sampler2D u_Picture;\nuniform float u_Light;\n"
                + "varying vec3 v_Normal;\nvarying vec2 v_Uv;\nvarying vec4 v_Colour;\n"
                + "void main() {\n  vec4 base = u_Colour;\n  if (u_Mode == 1) base *= texture2D(u_Picture, v_Uv);\n  if (u_Mode == 2) base *= v_Colour;\n"
                + "  float d = max(dot(normalize(v_Normal), normalize(vec3(0.3, 1.0, 0.4))), 0.0);\n"
                + "  gl_FragColor = vec4(base.rgb * (0.6 + 0.5 * d) * u_Light, base.a);\n}\n";

        private static final class Part {
            int positions, normals, uvs, colours, indices, count, picture;
            float[] colour;
        }

        private final List<Part> parts = new ArrayList<>();
        private int program, aPosition, aNormal, aUv, aColour, uMvp, uModel, uMode, uColour, uPicture, uLight;
        float[] size = {0.3f, 0.3f, 0.3f};

        // (on the drawing thread: its buffers and pictures on the graphics)
        void create(byte[] pack) throws Exception {
            program = program(VERTEX, FRAGMENT);
            aPosition = GLES20.glGetAttribLocation(program, "a_Position");
            aNormal = GLES20.glGetAttribLocation(program, "a_Normal");
            aUv = GLES20.glGetAttribLocation(program, "a_Uv");
            aColour = GLES20.glGetAttribLocation(program, "a_Colour");
            uMvp = GLES20.glGetUniformLocation(program, "u_Mvp");
            uModel = GLES20.glGetUniformLocation(program, "u_Model");
            uMode = GLES20.glGetUniformLocation(program, "u_Mode");
            uColour = GLES20.glGetUniformLocation(program, "u_Colour");
            uPicture = GLES20.glGetUniformLocation(program, "u_Picture");
            uLight = GLES20.glGetUniformLocation(program, "u_Light");
            if (pack.length < 8 || pack[0] != 'H' || pack[1] != 'T' || pack[2] != 'P' || pack[3] != 'K') throw new IllegalArgumentException("That isn't a model for AR.");
            int headLength = ByteBuffer.wrap(pack, 4, 4).order(ByteOrder.LITTLE_ENDIAN).getInt();
            JSONObject head = new JSONObject(new String(pack, 8, headLength, StandardCharsets.UTF_8));
            int base = 8 + headLength;
            JSONArray s = head.optJSONArray("size");
            if (s != null && s.length() == 3) size = new float[] {(float) s.optDouble(0), (float) s.optDouble(1), (float) s.optDouble(2)};
            JSONArray meshes = head.getJSONArray("meshes");
            Map<Integer, Integer> pictures = new HashMap<>();
            for (int i = 0; i < meshes.length(); i++) {
                JSONObject m = meshes.getJSONObject(i);
                Part p = new Part();
                p.positions = buffer(GLES20.GL_ARRAY_BUFFER, pack, base, m.getJSONObject("positions"));
                p.normals = buffer(GLES20.GL_ARRAY_BUFFER, pack, base, m.getJSONObject("normals"));
                p.uvs = m.isNull("uvs") ? 0 : buffer(GLES20.GL_ARRAY_BUFFER, pack, base, m.getJSONObject("uvs"));
                p.colours = m.isNull("colours") ? 0 : buffer(GLES20.GL_ARRAY_BUFFER, pack, base, m.getJSONObject("colours"));
                p.indices = buffer(GLES20.GL_ELEMENT_ARRAY_BUFFER, pack, base, m.getJSONObject("indices"));
                p.count = m.getInt("triangles") * 3;
                JSONArray c = m.optJSONArray("colour");
                p.colour = c != null && c.length() == 4 ? new float[] {(float) c.optDouble(0), (float) c.optDouble(1), (float) c.optDouble(2), (float) c.optDouble(3)} : new float[] {1, 1, 1, 1};
                if (!m.isNull("texture") && p.uvs != 0) {
                    JSONObject t = m.getJSONObject("texture");
                    int at = t.getInt("at");
                    Integer had = pictures.get(at);
                    if (had == null) {
                        had = picture(pack, base + at, t.getInt("bytes"));
                        pictures.put(at, had);
                    }
                    p.picture = had;
                }
                parts.add(p);
            }
        }

        private static int buffer(int target, byte[] pack, int base, JSONObject where) throws Exception {
            int at = base + where.getInt("at"), bytes = where.getInt("bytes");
            ByteBuffer b = ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder());
            // (the pack is little-endian, as the phone is)
            b.put(pack, at, bytes).position(0);
            int[] id = new int[1];
            GLES20.glGenBuffers(1, id, 0);
            GLES20.glBindBuffer(target, id[0]);
            GLES20.glBufferData(target, bytes, b, GLES20.GL_STATIC_DRAW);
            GLES20.glBindBuffer(target, 0);
            return id[0];
        }

        private static int picture(byte[] pack, int at, int bytes) {
            Bitmap bmp = BitmapFactory.decodeByteArray(pack, at, bytes);
            if (bmp == null) return 0;
            int[] t = new int[1];
            GLES20.glGenTextures(1, t, 0);
            GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, t[0]);
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR_MIPMAP_LINEAR);
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
            GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
            GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, bmp, 0);
            GLES20.glGenerateMipmap(GLES20.GL_TEXTURE_2D);
            bmp.recycle();
            return t[0];
        }

        void draw(float[] model, float[] viewProjection, float light) {
            float[] mvp = new float[16];
            android.opengl.Matrix.multiplyMM(mvp, 0, viewProjection, 0, model, 0);
            GLES20.glUseProgram(program);
            GLES20.glUniformMatrix4fv(uMvp, 1, false, mvp, 0);
            GLES20.glUniformMatrix4fv(uModel, 1, false, model, 0);
            GLES20.glUniform1f(uLight, light);
            GLES20.glUniform1i(uPicture, 0);
            GLES20.glEnable(GLES20.GL_DEPTH_TEST);
            GLES20.glDisable(GLES20.GL_CULL_FACE); // (both sides: a scan's thin parts and open edges)
            for (Part p : parts) {
                bind(aPosition, p.positions, 3, GLES20.GL_FLOAT, false);
                bind(aNormal, p.normals, 3, GLES20.GL_FLOAT, false);
                if (p.uvs != 0) bind(aUv, p.uvs, 2, GLES20.GL_FLOAT, false);
                else {
                    GLES20.glDisableVertexAttribArray(aUv);
                    GLES20.glVertexAttrib2f(aUv, 0f, 0f);
                }
                if (p.colours != 0) bind(aColour, p.colours, 4, GLES20.GL_UNSIGNED_BYTE, true);
                else {
                    GLES20.glDisableVertexAttribArray(aColour);
                    GLES20.glVertexAttrib4f(aColour, 1f, 1f, 1f, 1f);
                }
                GLES20.glUniform4fv(uColour, 1, p.colour, 0);
                GLES20.glUniform1i(uMode, p.picture != 0 ? 1 : p.colours != 0 ? 2 : 0);
                GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
                GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, p.picture);
                GLES20.glBindBuffer(GLES20.GL_ELEMENT_ARRAY_BUFFER, p.indices);
                // (GL_UNSIGNED_INT: a context of OpenGL ES 3, which takes them)
                GLES20.glDrawElements(GLES20.GL_TRIANGLES, p.count, GLES20.GL_UNSIGNED_INT, 0);
            }
            GLES20.glBindBuffer(GLES20.GL_ELEMENT_ARRAY_BUFFER, 0);
            GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, 0);
            for (int a : new int[] {aPosition, aNormal, aUv, aColour}) if (a >= 0) GLES20.glDisableVertexAttribArray(a);
        }

        private static void bind(int attribute, int buffer, int size, int type, boolean normalized) {
            if (attribute < 0) return;
            GLES20.glBindBuffer(GLES20.GL_ARRAY_BUFFER, buffer);
            GLES20.glVertexAttribPointer(attribute, size, type, normalized, 0, 0);
            GLES20.glEnableVertexAttribArray(attribute);
        }
    }

    static void log(String text) {
        Log.i(TAG, text);
    }
}
