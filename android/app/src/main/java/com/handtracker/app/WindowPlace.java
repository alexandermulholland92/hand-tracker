package com.handtracker.app;

/**
 * Where the hand mouse's camera window is and how big (PictureWindow.java shows it, over every app): dragged anywhere on
 * the screen, made bigger or smaller by its marked corner or a pinch, and kept for the next time. Its place is kept as a
 * share of the free room, so that on a phone turned it's as far across and down, and all of it on the screen.
 * Nothing of Android in here: scripts/check-android.js runs it on a computer's Java (WindowPlaceHarness.java).
 */
final class WindowPlace {
    private static final int LEFT = 8, TOP = 48, WIDE = 128, TALL = 96; // dp: until it's moved or sized
    private static final int LEAST_WIDE = 96, LEAST_TALL = 72; // dp (its × and its corner still fit)
    private static final double MOST = 0.8; // of the screen's width and height (a swipe can start beside it)
    private static final int GRIP = 36; // dp: how far from the marked corner a finger pulls it (2/5 of a side at most)

    private final float dp;
    private int screenW, screenH, topBar, bottomBar;
    private double wide = WIDE, tall = TALL; // dp, as it was last sized (less where the screen's too small for that)
    private double across = -1, down = -1; // its share of the free room (-1: not moved yet)
    int x, y, w, h; // now, in pixels of the screen
    int cornerX = 1, cornerY = 1; // the marked corner, towards the screen's middle: -1 left or top, 1 right or bottom

    // Held: the window and the fingers as that began.
    private int fingers, pullX, pullY, x0, y0, w0, h0;
    private double fingerX, fingerY, apart;
    private boolean sized;

    WindowPlace(float dp, String kept) {
        this.dp = dp;
        String[] p = kept == null ? new String[0] : kept.trim().split(" ");
        if (p.length != 4) return;
        try {
            double a = Double.parseDouble(p[0]), b = Double.parseDouble(p[1]), c = Double.parseDouble(p[2]), d = Double.parseDouble(p[3]);
            if (!(a >= 1 && a < 10000 && b >= 1 && b < 10000 && c >= 0 && c <= 1 && d >= 0 && d <= 1)) return;
            wide = a;
            tall = b;
            across = c;
            down = d;
        } catch (NumberFormatException e) {
            // (not ours: where it starts out)
        }
    }

    String kept() {
        return wide + " " + tall + " " + across + " " + down;
    }

    /** The screen and what its bars take, in pixels: as it starts, and when the phone's turned. */
    void screen(int width, int height, int top, int bottom) {
        screenW = width;
        screenH = height;
        topBar = top;
        bottomBar = bottom;
        fingers = 0;
        w = (int) Math.round(within(wide * dp, LEAST_WIDE * dp, mostW()));
        h = (int) Math.round(within(tall * dp, LEAST_TALL * dp, mostH()));
        put(across < 0 ? LEFT * dp : across * (screenW - w), down < 0 ? TOP * dp : topBar + down * freeDown());
        mark();
    }

    /** Fingers on it (x and y of each, in pixels of the screen): one moves it, or pulls the marked corner when it's on that; two pinch it. */
    void hold(boolean onlyMove, float... at) {
        fingers = at.length / 2;
        pullX = !onlyMove && fingers == 1 && onCorner(at[0], at[1]) ? cornerX : 0;
        pullY = pullX == 0 ? 0 : cornerY;
        x0 = x;
        y0 = y;
        w0 = w;
        h0 = h;
        fingerX = middle(at, 0);
        fingerY = middle(at, 1);
        apart = apart(at);
    }

    /** Those fingers, moved. */
    void drag(float... at) {
        if (fingers == 0 || at.length / 2 != fingers) return;
        double toX = middle(at, 0), toY = middle(at, 1), dx = toX - fingerX, dy = toY - fingerY;
        if (fingers == 2) {
            // Pinched: it keeps its shape, and the spot between the fingers stays between them.
            double k = apart(at) / apart;
            k = Math.min(Math.min(mostW() / w0, mostH() / h0), Math.max(k, Math.max(LEAST_WIDE * dp / w0, LEAST_TALL * dp / h0)));
            sized = true;
            w = (int) Math.round(w0 * k);
            h = (int) Math.round(h0 * k);
            put(toX - (fingerX - x0) / w0 * w, toY - (fingerY - y0) / h0 * h);
        } else if (pullX != 0) {
            // The corner opposite stays put; it grows as far as the screen's edge.
            double roomX = pullX > 0 ? screenW - x0 : x0 + w0, roomY = pullY > 0 ? screenH - bottomBar - y0 : y0 + h0 - topBar;
            sized = true;
            w = (int) Math.round(within(w0 + pullX * dx, LEAST_WIDE * dp, Math.min(mostW(), roomX)));
            h = (int) Math.round(within(h0 + pullY * dy, LEAST_TALL * dp, Math.min(mostH(), roomY)));
            put(pullX > 0 ? x0 : x0 + w0 - w, pullY > 0 ? y0 : y0 + h0 - h);
        } else {
            put(x0 + dx, y0 + dy);
        }
    }

    /** Let go: it stays there, and that big. */
    void letGo() {
        if (screenW - w > 0) across = within((double) x / (screenW - w), 0, 1);
        if (freeDown() > 0) down = within((double) (y - topBar) / freeDown(), 0, 1);
        if (sized) {
            wide = w / dp;
            tall = h / dp;
        }
        sized = false;
        fingers = 0;
        mark();
    }

    boolean onCorner(float px, float py) {
        double rx = Math.min(GRIP * dp, 0.4 * w), ry = Math.min(GRIP * dp, 0.4 * h);
        return (cornerX > 0 ? px >= x + w - rx : px <= x + rx) && (cornerY > 0 ? py >= y + h - ry : py <= y + ry);
    }

    /** Its × is at the top right, or at the top left while the marked corner's there. */
    boolean closeLeft() {
        return cornerX > 0 && cornerY < 0;
    }

    /** Where a swipe across the screen starts, from (px, py): there, or beside the window (at: its x, y, width and height) when that's on it, for the window would get the swipe. */
    static float beside(int[] at, int screenW, float dp, float px, float py) {
        float gap = 12 * dp, near = 4 * dp;
        if (at == null || px < at[0] - near || px > at[0] + at[2] + near || py < at[1] - near || py > at[1] + at[3] + near) return px;
        float left = at[0] - gap, right = at[0] + at[2] + gap;
        boolean canLeft = left >= gap, canRight = right <= screenW - gap;
        if (!canLeft && !canRight) return px;
        return canLeft && (!canRight || px - left < right - px) ? left : right;
    }

    private void mark() {
        cornerX = 2 * x + w < screenW ? 1 : -1;
        cornerY = 2 * (y - topBar) + h < screenH - topBar - bottomBar ? 1 : -1;
    }

    private void put(double toX, double toY) {
        x = (int) Math.round(within(toX, 0, screenW - w));
        y = (int) Math.round(within(toY, topBar, topBar + freeDown()));
    }

    private int freeDown() {
        return screenH - topBar - bottomBar - h;
    }

    private double mostW() {
        return MOST * screenW;
    }

    private double mostH() {
        return MOST * (screenH - topBar - bottomBar);
    }

    private static double within(double v, double least, double most) {
        return Math.max(least, Math.min(most, v));
    }

    private static double middle(float[] at, int i) {
        return at.length > 2 ? (at[i] + at[i + 2]) / 2.0 : at[i];
    }

    private static double apart(float[] at) {
        return at.length > 2 ? Math.max(1, Math.hypot(at[0] - at[2], at[1] - at[3])) : 1;
    }
}
