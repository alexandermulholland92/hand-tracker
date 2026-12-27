package com.handtracker.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.os.Build;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;

/**
 * The hand mouse's camera window, over every app (PhoneControlService.java): drag it anywhere, pull its marked corner or
 * pinch it with two fingers for bigger or smaller, by finger or with the hand mouse itself; × stops the hand mouse.
 * It's there, and that big, the next time too. (WindowPlace.java works out where and how big.)
 */
@SuppressLint("ViewConstructor")
final class PictureWindow extends FrameLayout {
    private static final String PREFS = "hand-mouse-window", PLACE = "place";

    private final WindowManager wm;
    private final WindowManager.LayoutParams lp;
    private final SharedPreferences prefs;
    private final WindowPlace place;
    private final TextView close;
    private final Corner corner;
    private final float dp;
    private final int slop;
    private volatile int[] at; // its x, y, width and height on the screen
    private boolean moving, waiting;
    private float downX, downY;

    PictureWindow(Context context, WindowManager wm, int type, View picture, Runnable onClose) {
        super(context);
        this.wm = wm;
        dp = getResources().getDisplayMetrics().density;
        slop = ViewConfiguration.get(context).getScaledTouchSlop();
        prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        place = new WindowPlace(dp, prefs.getString(PLACE, ""));
        addView(picture, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT));
        corner = new Corner(context, dp);
        addView(corner, new LayoutParams((int) (28 * dp), (int) (28 * dp), Gravity.BOTTOM | Gravity.RIGHT));
        close = new TextView(context);
        close.setText("×");
        close.setTextColor(Color.WHITE);
        close.setTextSize(18);
        close.setGravity(Gravity.CENTER);
        close.setBackgroundColor(Color.argb(160, 14, 15, 18));
        close.setOnClickListener(v -> onClose.run());
        addView(close, new LayoutParams((int) (28 * dp), (int) (28 * dp), Gravity.TOP | Gravity.RIGHT));
        lp = new WindowManager.LayoutParams(type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.LEFT;
        // (its place counted from the screen's own corner, also on a phone turned with its camera hole at the side)
        if (Build.VERSION.SDK_INT >= 30) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        else if (Build.VERSION.SDK_INT >= 28) lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        fit();
    }

    void show() {
        wm.addView(this, lp);
    }

    /** Where a swipe from (x, y) starts across: there, or beside this window when that's on it (from any thread). */
    float beside(int screenW, float x, float y) {
        return WindowPlace.beside(at, screenW, dp, x, y);
    }

    // The picture needs no touches of its own: they're for the window, all but a tap on ×.
    @Override
    public boolean onInterceptTouchEvent(MotionEvent e) {
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
                downX = e.getRawX();
                downY = e.getRawY();
                moving = false;
                place.hold(false, downX, downY);
                return e.getX() < close.getLeft() || e.getX() >= close.getRight() || e.getY() < close.getTop() || e.getY() >= close.getBottom();
            case MotionEvent.ACTION_MOVE:
                return far(e); // (× pressed and dragged: the window's moved, not closed)
            case MotionEvent.ACTION_POINTER_DOWN:
                return true;
            default:
                return false;
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent e) {
        switch (e.getActionMasked()) {
            case MotionEvent.ACTION_POINTER_DOWN:
                moving = true;
                place.hold(false, fingers(e));
                break;
            case MotionEvent.ACTION_POINTER_UP:
                place.hold(true, fingers(e)); // (one finger left: it goes on moving it)
                break;
            case MotionEvent.ACTION_MOVE:
                if (!moving && !(moving = far(e))) break;
                float[] f = fingers(e);
                place.drag(f);
                soon();
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_CANCEL:
                if (moving) {
                    place.letGo();
                    prefs.edit().putString(PLACE, place.kept()).apply();
                    soon();
                }
                moving = false;
                break;
            default:
        }
        return true;
    }

    // Turned, or another screen: all of it on that one.
    @Override
    protected void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        moving = false;
        fit();
        postDelayed(this::fit, 400); // (the screen's new size may come a moment later)
    }

    private boolean far(MotionEvent e) {
        return Math.hypot(e.getRawX() - downX, e.getRawY() - downY) > slop;
    }

    // Where the first two fingers are on the screen, without one that's just lifted.
    private static float[] fingers(MotionEvent e) {
        float ox = e.getRawX() - e.getX(), oy = e.getRawY() - e.getY();
        int lifted = e.getActionMasked() == MotionEvent.ACTION_POINTER_UP ? e.getActionIndex() : -1, n = 0;
        float[] f = new float[4];
        for (int i = 0; i < e.getPointerCount() && n < 2; i++) {
            if (i == lifted) continue;
            f[2 * n] = e.getX(i) + ox;
            f[2 * n + 1] = e.getY(i) + oy;
            n++;
        }
        return n == 2 ? f : new float[] { f[0], f[1] };
    }

    private void fit() {
        if (moving) return;
        DisplayMetrics m = new DisplayMetrics();
        wm.getDefaultDisplay().getRealMetrics(m);
        place.screen(m.widthPixels, m.heightPixels, bar("status_bar_height"), bar("navigation_bar_height"));
        lay();
    }

    @SuppressLint({"DiscouragedApi", "InternalInsetResource"})
    private int bar(String name) {
        int id = getResources().getIdentifier(name, "dimen", "android");
        return id > 0 ? getResources().getDimensionPixelSize(id) : 0;
    }

    // Moved at most once a frame, however many touches come.
    private void soon() {
        if (waiting) return;
        waiting = true;
        postOnAnimation(() -> {
            waiting = false;
            lay();
        });
    }

    private void lay() {
        lp.x = place.x;
        lp.y = place.y;
        lp.width = place.w;
        lp.height = place.h;
        at = new int[] { place.x, place.y, place.w, place.h };
        corner.point(place.cornerX > 0, place.cornerY > 0);
        side(corner, (place.cornerX > 0 ? Gravity.RIGHT : Gravity.LEFT) | (place.cornerY > 0 ? Gravity.BOTTOM : Gravity.TOP));
        side(close, Gravity.TOP | (place.closeLeft() ? Gravity.LEFT : Gravity.RIGHT));
        if (!isAttachedToWindow()) return;
        try {
            wm.updateViewLayout(this, lp);
        } catch (IllegalArgumentException ignored) {
            // just taken away
        }
    }

    private static void side(View v, int gravity) {
        LayoutParams p = (LayoutParams) v.getLayoutParams();
        if (p.gravity == gravity) return;
        p.gravity = gravity;
        v.setLayoutParams(p);
    }

    // The mark on the corner to pull: ⌟, or the one of the four that it is.
    private static final class Corner extends View {
        private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();
        private final float dp;
        private boolean right = true, low = true;

        Corner(Context c, float dp) {
            super(c);
            this.dp = dp;
            line.setStyle(Paint.Style.STROKE);
            line.setStrokeCap(Paint.Cap.ROUND);
            line.setStrokeJoin(Paint.Join.ROUND);
        }

        void point(boolean right, boolean low) {
            if (this.right == right && this.low == low) return;
            this.right = right;
            this.low = low;
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float in = 6 * dp, x = right ? getWidth() - in : in, y = low ? getHeight() - in : in, lx = (right ? -12 : 12) * dp, ly = (low ? -12 : 12) * dp;
            path.rewind();
            path.moveTo(x + lx, y);
            path.lineTo(x, y);
            path.lineTo(x, y + ly);
            line.setStrokeWidth(5 * dp);
            line.setColor(Color.argb(130, 0, 0, 0));
            c.drawPath(path, line);
            line.setStrokeWidth(2.5f * dp);
            line.setColor(Color.argb(235, 255, 255, 255));
            c.drawPath(path, line);
        }
    }
}
