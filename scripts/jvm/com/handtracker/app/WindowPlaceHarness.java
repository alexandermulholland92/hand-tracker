package com.handtracker.app;

import java.util.Random;

/** The hand mouse's camera window moved, sized, turned and kept (WindowPlace.java), for scripts/check-android.js: a line "FAIL …" for each rule broken, then "done <rules tried>". */
public final class WindowPlaceHarness {
    private static int tried;

    private static void ok(boolean ok, String what, WindowPlace p) {
        tried++;
        if (!ok) System.out.println("FAIL " + what + ": " + p.x + "," + p.y + " " + p.w + "x" + p.h + " kept " + p.kept());
    }

    private static boolean is(WindowPlace p, int x, int y, int w, int h) {
        return p.x == x && p.y == y && p.w == w && p.h == h;
    }

    private static WindowPlace phone(String kept) {
        WindowPlace p = new WindowPlace(2, kept);
        p.screen(800, 1600, 60, 40);
        return p;
    }

    public static void main(String[] args) {
        WindowPlace p = phone("");
        ok(is(p, 16, 96, 256, 192), "at first: 128 x 96 dp near the top left corner", p);
        ok(p.cornerX == 1 && p.cornerY == 1 && !p.closeLeft(), "its corner to pull at the bottom right there, × at the top right", p);
        p.hold(false, 100, 150);
        p.drag(420, 1000);
        ok(is(p, 336, 946, 256, 192), "one finger moves it", p);
        p.drag(5000, 5000);
        ok(is(p, 544, 1368, 256, 192), "as far as the screen's edges and its bars", p);
        p.letGo();
        ok(p.cornerX == -1 && p.cornerY == -1 && !p.closeLeft(), "at the bottom right: the top left corner", p);
        p.hold(false, 550, 1375);
        p.drag(450, 1275);
        ok(is(p, 444, 1268, 356, 292), "that corner pulled: bigger, the opposite corner where it was", p);
        p.drag(700, 1500);
        ok(is(p, 608, 1416, 192, 144), "no smaller than × and the corner need", p);
        p.drag(-3000, -3000);
        ok(is(p, 160, 360, 640, 1200), "no bigger than four fifths of the screen", p);
        p.drag(450, 1275);
        p.letGo();
        String kept = p.kept();
        ok(is(phone(kept), 444, 1268, 356, 292), "there, and that big, the next time", p);
        p.screen(1600, 800, 60, 40);
        ok(is(p, 1244, 468, 356, 292), "the phone turned: in the same corner, all of it on the screen", p);
        p.screen(800, 1600, 60, 40);
        ok(is(p, 444, 1268, 356, 292) && p.kept().equals(kept), "and back", p);
        p.hold(false, 500, 1300);
        p.hold(false, 500, 1300, 600, 1400);
        p.drag(400, 1200, 700, 1500);
        ok(p.w == 640 && p.h == 525, "pinched: bigger, its shape kept", p);
        p.drag(540, 1340, 560, 1360);
        ok(p.w == 192 && p.h == 157, "and smaller", p);
        p.hold(true, 560, 1360);
        int w = p.w;
        p.drag(460, 1260);
        ok(p.w == w, "one finger left: it only moves", p);
        p.letGo();
        for (String bad : new String[] { "x", "1 2 3", "NaN 96 0 0", "128 96 2 0", "128 96 0.5 -1", "1e9 96 0 0", null }) ok(is(phone(bad), 16, 96, 256, 192), "kept badly (" + bad + "): as at first", p);
        // A window at the bottom left: its corner's at the top right, × at the left.
        p = phone("128.0 96.0 0.0 1.0");
        ok(p.cornerX == 1 && p.cornerY == -1 && p.closeLeft(), "at the bottom left", p);
        // Swipes start beside it, on the nearer side with room.
        int[] at = { 16, 96, 256, 192 };
        ok(WindowPlace.beside(at, 800, 2, 20, 150) == 296, "a swipe on it, no room at the left: from its right", p);
        ok(WindowPlace.beside(at, 800, 2, 500, 150) == 500 && WindowPlace.beside(at, 800, 2, 100, 800) == 100 && WindowPlace.beside(null, 800, 2, 100, 150) == 100, "a swipe elsewhere: from there", p);
        ok(WindowPlace.beside(new int[] { 400, 96, 256, 192 }, 800, 2, 420, 150) == 376, "nearer its left: from its left", p);
        // Anything done to it, on any screen: all of it is on the screen, never too small or too big, and a swipe has room beside it.
        Random r = new Random(7);
        for (int i = 0; i < 20000; i++) {
            float dp = 1 + 3 * r.nextFloat();
            int sw = (int) ((320 + r.nextInt(900)) * dp), sh = (int) ((320 + r.nextInt(900)) * dp), top = (int) (24 * dp), bottom = (int) (r.nextInt(48) * dp);
            WindowPlace q = new WindowPlace(dp, "");
            q.screen(sw, sh, top, bottom);
            boolean turned = false;
            for (int k = 0; k < 6; k++) {
                boolean two = r.nextInt(3) == 0, pull = r.nextBoolean();
                float a = q.x + q.w * (pull ? (q.cornerX > 0 ? 0.95f : 0.05f) : r.nextFloat()), b = q.y + q.h * (pull ? (q.cornerY > 0 ? 0.95f : 0.05f) : r.nextFloat());
                float c = r.nextFloat() * sw, d = r.nextFloat() * sh, e = r.nextFloat() * sw, f = r.nextFloat() * sh;
                if (two) q.hold(false, a, b, c, d);
                else q.hold(false, a, b);
                if (two) q.drag(e, f, d, c);
                else q.drag(e, f);
                q.letGo();
                if (r.nextInt(4) == 0) {
                    turned = !turned;
                    q.screen(turned ? sh : sw, turned ? sw : sh, top, bottom);
                }
                int W = turned ? sh : sw, H = turned ? sw : sh;
                boolean in = q.x >= 0 && q.y >= top && q.x + q.w <= W && q.y + q.h <= H - bottom, size = q.w >= 96 * dp - 1 && q.h >= 72 * dp - 1 && q.w <= 0.8 * W + 1 && q.h <= 0.8 * (H - top - bottom) + 1;
                float from = q.x + q.w * r.nextFloat(), s = WindowPlace.beside(new int[] { q.x, q.y, q.w, q.h }, W, dp, from, q.y + q.h / 2f);
                if (!in || !size || (s >= q.x && s <= q.x + q.w) || s < 0 || s > W) {
                    ok(false, "whatever's done to it, screen " + W + "x" + H + ", swipe from " + s, q);
                    return;
                }
                int[] was = { q.x, q.y, q.w, q.h };
                q = new WindowPlace(dp, q.kept());
                q.screen(W, H, top, bottom);
                if (Math.abs(q.x - was[0]) + Math.abs(q.y - was[1]) + Math.abs(q.w - was[2]) + Math.abs(q.h - was[3]) > 2) {
                    ok(false, "kept, whatever's done to it (it was " + was[0] + "," + was[1] + " " + was[2] + "x" + was[3] + ")", q);
                    return;
                }
            }
        }
        tried++;
        System.out.println("done " + tried);
    }
}
