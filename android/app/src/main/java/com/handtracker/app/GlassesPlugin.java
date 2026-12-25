package com.handtracker.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.PendingIntent;
import android.app.Presentation;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * GlassesPlugin ("Glasses") — VITURE's XR glasses plugged into this phone (the user, 2026-12-24: "make the apps compatible
 * with a viture pro headband", "As well as viture headsets"): which way your head is turned, read from their USB and
 * passed on to the page as it comes (glasses.js makes sense of it); and a view shown on the glasses' own screen, this
 * phone's screen its buttons and a pad to drag on meanwhile (glasses-view.js).
 *
 *   open()               -> { found, ok, productId, neckband, error }: their USB opened (Android asks whether this app may,
 *                           once each time they're plugged in); what they send comes as events
 *   send({ data })       -> { ok }: a command for them (base64)
 *   close()              -> {}
 *   screen()             -> { found }: they have a screen of their own here to show something on
 *   show({ on, title })  -> { ok }: the page there, and here its buttons and the pad; or the page back here
 *   pad({ buttons })     -> {}: the buttons, [{ id, label }]
 * Events: "report" { list: [{ d, ago }] } (d: what they sent, base64; ago: how many ms ago it came), "gone" (unplugged),
 * "here" (plugged in), "press" { id }, "drag" { dx, dy } (in dp), "pinch" { by }, "back" (their screen went, and stayed away).
 *
 * On VITURE's Pro Neckband (an Android computer of its own) open() says neckband: true and nothing else: its glasses are
 * its own software's, which turns the apps' windows with your head itself. Nothing of theirs is taken from it.
 */
@CapacitorPlugin(name = "Glasses")
public class GlassesPlugin extends Plugin {
    private static final int VENDOR = 0x35ca; // VITURE's
    private static final String NECKBANDS_OWN = "com.viture.xr"; // (the neckband's own software)
    private static final long BATCH_MS = 11; // (at most about 90 events a second: several reports in one)
    private static final int WAIT_MS = 250;

    /** One of the glasses' USB interfaces: one sends the readings, another takes the commands. */
    private static final class Side {
        final UsbInterface of;
        UsbEndpoint in, out;

        Side(UsbInterface of) {
            this.of = of;
        }
    }

    private volatile UsbDeviceConnection connection;
    private UsbDevice device;
    private List<Side> sides = new ArrayList<>();
    private final List<Thread> readers = new ArrayList<>();
    private final List<Object[]> waiting = new ArrayList<>();
    private long sentAt = 0;
    private PluginCall asked; // (waiting for the person's answer to Android's question)
    private static Boolean onNeckband;
    private BroadcastReceiver receiver;

    @Override
    public void load() {
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String what = String.valueOf(intent.getAction());
                if (what.equals(allowed())) {
                    PluginCall call = asked;
                    asked = null;
                    if (call != null) execute(() -> connect(call, false));
                    return;
                }
                UsbDevice d = IntentCompat.getParcelableExtra(intent, UsbManager.EXTRA_DEVICE, UsbDevice.class);
                if (d == null || d.getVendorId() != VENDOR) return;
                if (what.equals(UsbManager.ACTION_USB_DEVICE_ATTACHED)) notifyListeners("here", new JSObject());
                else execute(() -> lost(d));
            }
        };
        IntentFilter filter = new IntentFilter(allowed());
        filter.addAction(UsbManager.ACTION_USB_DEVICE_ATTACHED);
        filter.addAction(UsbManager.ACTION_USB_DEVICE_DETACHED);
        ContextCompat.registerReceiver(getContext(), receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        try {
            if (receiver != null) getContext().unregisterReceiver(receiver);
        } catch (IllegalArgumentException ignored) {
        }
        wanted = false;
        leave();
        new Thread(this::shut).start();
    }

    private String allowed() {
        return getContext().getPackageName() + ".GLASSES_ALLOWED";
    }

    private boolean neckband() {
        return neckband(getContext());
    }

    /** Whether this device is VITURE's Pro Neckband. */
    static boolean neckband(Context context) {
        if (onNeckband == null) {
            String names = String.join(" ", Build.MANUFACTURER, Build.BRAND, Build.MODEL, Build.PRODUCT, Build.DEVICE);
            boolean is = names.toLowerCase(Locale.ROOT).contains("viture");
            try {
                ApplicationInfo own = context.getPackageManager().getApplicationInfo(NECKBANDS_OWN, 0);
                is = is || (own.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
            } catch (PackageManager.NameNotFoundException ignored) {
            }
            onNeckband = is;
        }
        return onNeckband;
    }

    // ---------- their USB ----------
    private UsbDevice find() {
        UsbManager usb = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
        if (usb == null) return null;
        for (UsbDevice d : usb.getDeviceList().values()) {
            if (d.getVendorId() != VENDOR) continue;
            for (int i = 0; i < d.getInterfaceCount(); i++) if (d.getInterface(i).getInterfaceClass() == UsbConstants.USB_CLASS_HID) return d;
        }
        return null;
    }

    @PluginMethod
    public void open(PluginCall call) {
        if (neckband()) {
            JSObject r = new JSObject();
            r.put("neckband", true);
            r.put("found", false);
            call.resolve(r);
            return;
        }
        connect(call, true);
    }

    private void connect(PluginCall call, boolean ask) {
        UsbDevice d = find();
        JSObject r = new JSObject();
        r.put("found", d != null);
        r.put("ok", false);
        if (d == null) {
            call.resolve(r);
            return;
        }
        r.put("productId", d.getProductId());
        UsbManager usb = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
        if (!usb.hasPermission(d)) {
            if (!ask) {
                r.put("error", "This app may not use the glasses. Press Head tracking to be asked again, or drag to look around.");
                call.resolve(r);
                return;
            }
            PluginCall before = asked;
            asked = call;
            if (before != null) before.resolve(r);
            Intent answer = new Intent(allowed()).setPackage(getContext().getPackageName());
            // (whether it may is asked for again then, so what Android would add to the answer isn't needed)
            usb.requestPermission(d, PendingIntent.getBroadcast(getContext(), 0, answer, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
            return;
        }
        try {
            take(usb, d);
            r.put("ok", true);
        } catch (Exception e) {
            shut();
            r.put("error", e.getMessage());
        }
        call.resolve(r);
    }

    private synchronized void take(UsbManager usb, UsbDevice d) throws Exception {
        shut();
        UsbDeviceConnection c = usb.openDevice(d);
        if (c == null) throw new Exception("The glasses couldn't be opened. Unplug them, plug them in again and try once more.");
        List<Side> found = new ArrayList<>();
        for (int i = 0; i < d.getInterfaceCount(); i++) {
            UsbInterface f = d.getInterface(i);
            if (f.getInterfaceClass() != UsbConstants.USB_CLASS_HID || f.getAlternateSetting() != 0) continue;
            // (Android's own driver for USB keyboards and the like holds it: taken from it, and given back in shut())
            if (!c.claimInterface(f, false) && !c.claimInterface(f, true)) continue;
            // (their volume keys, say, stay Android's)
            byte[] about = new byte[1024];
            int n = c.controlTransfer(0x81, 0x06, 0x2200, f.getId(), about, about.length, WAIT_MS);
            if (n > 0 && !vendorsOwn(about, n)) {
                c.releaseInterface(f);
                continue;
            }
            Side side = new Side(f);
            for (int k = 0; k < f.getEndpointCount(); k++) {
                UsbEndpoint e = f.getEndpoint(k);
                if (e.getType() != UsbConstants.USB_ENDPOINT_XFER_INT) continue;
                if (e.getDirection() == UsbConstants.USB_DIR_IN) side.in = e;
                else side.out = e;
            }
            found.add(side);
        }
        if (found.isEmpty()) {
            c.close();
            throw new Exception("The glasses' head tracking couldn't be opened. Another app may be using it, such as SpaceWalker: close it and try again.");
        }
        device = d;
        sides = found;
        connection = c;
        for (Side side : found) {
            if (side.in == null) continue;
            Thread t = new Thread(() -> read(c, side.in, d), "glasses");
            t.setPriority(Thread.MAX_PRIORITY - 2);
            readers.add(t);
            t.start();
        }
    }

    /** Whether a USB interface's own account of itself (its HID report descriptor) has a maker's own kind of data in it. */
    static boolean vendorsOwn(byte[] about, int length) {
        for (int i = 0; i < length; ) {
            int first = about[i] & 0xff, size = (first & 3) == 3 ? 4 : first & 3;
            if (first == 0xfe) { // (a long one)
                size = i + 1 < length ? 2 + (about[i + 1] & 0xff) : 2;
            } else if ((first & 0xfc) == 0x04 && size >= 2 && i + 2 < length && (about[i + 2] & 0xff) == 0xff) {
                return true; // (a usage page from FF00 on)
            }
            i += 1 + size;
        }
        return false;
    }

    private void read(UsbDeviceConnection c, UsbEndpoint in, UsbDevice d) {
        byte[] b = new byte[Math.max(64, in.getMaxPacketSize())];
        int failed = 0;
        while (c == connection) {
            long t = SystemClock.elapsedRealtime();
            int n = c.bulkTransfer(in, b, b.length, WAIT_MS);
            if (n > 0) {
                failed = 0;
                pass(Arrays.copyOf(b, n));
            } else if (SystemClock.elapsedRealtime() - t < WAIT_MS / 2) {
                // (ended at once, not after a wait without news: something's wrong)
                if (++failed > 40) {
                    if (c == connection) execute(() -> lost(d));
                    return;
                }
                SystemClock.sleep(25);
            }
        }
    }

    private void pass(byte[] report) {
        JSArray list;
        synchronized (waiting) {
            long now = SystemClock.elapsedRealtime();
            waiting.add(new Object[] {Base64.encodeToString(report, Base64.NO_WRAP), now});
            if (now - sentAt < BATCH_MS) return;
            sentAt = now;
            list = new JSArray();
            for (Object[] one : waiting) {
                JSObject o = new JSObject();
                o.put("d", one[0]);
                o.put("ago", now - (Long) one[1]);
                list.put(o);
            }
            waiting.clear();
        }
        JSObject e = new JSObject();
        e.put("list", list);
        notifyListeners("report", e);
    }

    @PluginMethod
    public void send(PluginCall call) {
        boolean ok = false;
        try {
            byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
            synchronized (this) {
                UsbDeviceConnection c = connection;
                for (Side side : c == null || data.length == 0 ? new ArrayList<Side>() : sides) {
                    int n = side.out != null
                        ? c.bulkTransfer(side.out, data, data.length, WAIT_MS)
                        : c.controlTransfer(0x21, 0x09, 0x0200, side.of.getId(), data, data.length, WAIT_MS);
                    ok = ok || n >= 0;
                }
            }
        } catch (IllegalArgumentException ignored) {
        }
        JSObject r = new JSObject();
        r.put("ok", ok);
        call.resolve(r);
    }

    @PluginMethod
    public void close(PluginCall call) {
        shut();
        call.resolve(new JSObject());
    }

    private synchronized void shut() {
        UsbDeviceConnection c = connection;
        connection = null;
        device = null;
        for (Thread t : readers) {
            try {
                if (t != Thread.currentThread()) t.join(4L * WAIT_MS); // (none reads from it while it's closed)
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        readers.clear();
        synchronized (waiting) {
            waiting.clear();
        }
        if (c != null) {
            for (Side side : sides) c.releaseInterface(side.of); // (Android's own driver has it again)
            c.close();
        }
        sides = new ArrayList<>();
    }

    private void lost(UsbDevice d) {
        synchronized (this) {
            if (device == null || !device.getDeviceName().equals(d.getDeviceName())) return;
            shut();
        }
        notifyListeners("gone", new JSObject());
    }

    // ---------- their screen ----------
    private Presentation there;
    private ViewGroup place;
    private int at;
    private ViewGroup.LayoutParams as;
    private Pad pad;
    private String title = "";
    private List<String[]> buttons = new ArrayList<>();
    private boolean wanted = false; // (there: from show(on) to show(off))
    private static final int BACK_MS = 5000;

    private Display theirs() {
        DisplayManager m = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        if (m == null || neckband()) return null;
        Display best = null;
        for (Display d : m.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION)) {
            if (d.getDisplayId() == Display.DEFAULT_DISPLAY || !d.isValid()) continue;
            if (best == null || String.valueOf(d.getName()).toLowerCase(Locale.ROOT).contains("viture")) best = d;
        }
        return best;
    }

    @PluginMethod
    public void screen(PluginCall call) {
        JSObject r = new JSObject();
        r.put("found", theirs() != null);
        call.resolve(r);
    }

    @PluginMethod
    public void show(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        title = call.getString("title", "");
        getActivity().runOnUiThread(() -> {
            JSObject r = new JSObject();
            wanted = on && go();
            if (!on) leave();
            r.put("ok", !on || wanted);
            call.resolve(r);
        });
    }

    private boolean go() {
        if (there != null) return true;
        Activity a = getActivity();
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        Display d = theirs();
        if (d == null || web == null || !(web.getParent() instanceof ViewGroup)) return false;
        Presentation p = new Presentation(a, d, android.R.style.Theme_Black_NoTitleBar_Fullscreen);
        FrameLayout box = new FrameLayout(p.getContext());
        box.setBackgroundColor(Color.BLACK);
        p.setContentView(box);
        p.setCancelable(false);
        if (p.getWindow() != null) p.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
        try {
            p.show();
        } catch (WindowManager.InvalidDisplayException e) { // (just unplugged)
            return false;
        }
        there = p;
        // The page itself goes there, as it is; its place here is the pad's until it's back.
        place = (ViewGroup) web.getParent();
        at = place.indexOfChild(web);
        as = web.getLayoutParams();
        pad = new Pad(a);
        place.removeView(web);
        place.addView(pad, at, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        ViewCompat.requestApplyInsets(pad);
        box.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.requestFocus();
        p.setOnDismissListener((x) -> went());
        return true;
    }

    // Android takes it down by itself when their screen goes: unplugged; or for a moment, as they're switched to their 3D
    // mode or back (another size of screen). The page is here meanwhile, and there again once their screen is.
    private void went() {
        leave();
        long until = SystemClock.uptimeMillis() + BACK_MS;
        View here = getActivity().getWindow().getDecorView();
        here.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (!wanted || there != null || go()) return;
                if (SystemClock.uptimeMillis() < until) here.postDelayed(this, 300);
                else {
                    wanted = false;
                    notifyListeners("back", new JSObject());
                }
            }
        }, 300);
    }

    private void leave() {
        Presentation p = there;
        if (p == null) return;
        there = null;
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        if (web != null && place != null) {
            if (web.getParent() instanceof ViewGroup) ((ViewGroup) web.getParent()).removeView(web);
            place.removeView(pad);
            place.addView(web, Math.min(at, place.getChildCount()), as);
            web.requestFocus();
        }
        pad = null;
        place = null;
        p.setOnDismissListener(null);
        if (p.isShowing()) p.dismiss();
    }

    @PluginMethod
    public void pad(PluginCall call) {
        JSArray list = call.getArray("buttons", new JSArray());
        List<String[]> now = new ArrayList<>();
        for (int i = 0; i < list.length(); i++) {
            JSONObject o = list.optJSONObject(i);
            if (o != null && !o.optString("id").isEmpty()) now.add(new String[] {o.optString("id"), o.optString("label")});
        }
        getActivity().runOnUiThread(() -> {
            buttons = now;
            if (pad != null) pad.fill();
            call.resolve(new JSObject());
        });
    }

    private void say(String event, Object... values) {
        JSObject e = new JSObject();
        for (int i = 0; i + 1 < values.length; i += 2) e.put((String) values[i], values[i + 1]);
        notifyListeners(event, e);
    }

    /** This phone's screen while the view is in the glasses: a pad to drag and pinch on, and the view's buttons. */
    private final class Pad extends LinearLayout {
        private final float dp = getResources().getDisplayMetrics().density;
        private final GridLayout grid;

        Pad(Context c) {
            super(c);
            setOrientation(VERTICAL);
            setBackgroundColor(Color.BLACK);
            setClickable(true); // (nothing under it is reached through it)
            setKeepScreenOn(true); // (this phone's screen off, the page would stop)
            TextView head = words(c, title.isEmpty() ? "In the glasses" : "In the glasses: " + title, 18, 0xffeceef2);
            head.setPadding(px(16), px(12), px(16), px(8));
            addView(head, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
            TextView surface = new Surface(c);
            LayoutParams s = new LayoutParams(LayoutParams.MATCH_PARENT, 0, 1);
            s.setMargins(px(12), 0, px(12), px(8));
            addView(surface, s);
            grid = new GridLayout(c);
            grid.setPadding(px(8), 0, px(8), px(8));
            addView(grid, new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT));
            ViewCompat.setOnApplyWindowInsetsListener(this, (v, all) -> {
                Insets in = all.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                v.setPadding(in.left, in.top, in.right, in.bottom);
                return all;
            });
            fill();
        }

        private int px(float n) {
            return Math.round(n * dp);
        }

        private TextView words(Context c, String text, int size, int color) {
            TextView t = new TextView(c);
            t.setText(text);
            t.setTextSize(size);
            t.setTextColor(color);
            t.setGravity(Gravity.CENTER);
            return t;
        }

        private GradientDrawable box(int fill, int line) {
            GradientDrawable g = new GradientDrawable();
            g.setColor(fill);
            g.setCornerRadius(px(12));
            g.setStroke(px(1), line);
            return g;
        }

        void fill() {
            Configuration now = getResources().getConfiguration();
            int columns = now.screenWidthDp >= 600 ? 5 : 3;
            grid.removeAllViews();
            grid.setColumnCount(columns);
            for (String[] b : buttons) {
                Button button = new Button(getContext());
                button.setText(b[1]);
                button.setAllCaps(false);
                button.setTextSize(14);
                button.setTextColor(0xffeceef2);
                button.setBackground(box(0xff24272d, 0xff3a3e47));
                button.setStateListAnimator(null);
                button.setMinHeight(px(50));
                button.setPadding(px(6), px(4), px(6), px(4));
                button.setOnClickListener((v) -> say("press", "id", b[0]));
                GridLayout.LayoutParams p = new GridLayout.LayoutParams(GridLayout.spec(GridLayout.UNDEFINED, GridLayout.FILL), GridLayout.spec(GridLayout.UNDEFINED, 1, GridLayout.FILL, 1f));
                p.width = 0;
                p.setMargins(px(4), px(4), px(4), px(4));
                grid.addView(button, p);
            }
        }

        @Override
        protected void onConfigurationChanged(Configuration now) {
            super.onConfigurationChanged(now);
            fill(); // (turned on its side: more of them in a row)
        }

        /** What's dragged on it: one finger or two turn the view, two apart or together make it bigger or smaller. */
        private final class Surface extends androidx.appcompat.widget.AppCompatTextView {
            private float x, y, gap;
            private int fingers = 0;

            Surface(Context c) {
                super(c);
                setText("Drag here to turn it.\nPinch to make it bigger or smaller.");
                setTextSize(15);
                setTextColor(0xff9aa1ad);
                setGravity(Gravity.CENTER);
                setBackground(box(0xff121419, 0xff3a3e47));
            }

            @SuppressLint("ClickableViewAccessibility") // (what it does, its buttons do too)
            @Override
            public boolean onTouchEvent(MotionEvent e) {
                int gone = e.getActionMasked() == MotionEvent.ACTION_POINTER_UP ? e.getActionIndex() : -1;
                float sx = 0, sy = 0, ax = 0, ay = 0, bx = 0, by = 0;
                int n = 0;
                for (int i = 0; i < e.getPointerCount() && n < 2; i++) {
                    if (i == gone) continue;
                    if (n == 0) {
                        ax = e.getX(i);
                        ay = e.getY(i);
                    } else {
                        bx = e.getX(i);
                        by = e.getY(i);
                    }
                    sx += e.getX(i);
                    sy += e.getY(i);
                    n++;
                }
                if (e.getActionMasked() == MotionEvent.ACTION_UP || e.getActionMasked() == MotionEvent.ACTION_CANCEL) n = 0;
                float mx = n > 0 ? sx / n : 0, my = n > 0 ? sy / n : 0, d = n == 2 ? (float) Math.hypot(ax - bx, ay - by) : 0;
                if (n > 0 && n == fingers) {
                    if (mx != x || my != y) say("drag", "dx", (double) ((mx - x) / dp), "dy", (double) ((my - y) / dp));
                    if (n == 2 && gap > 20 * dp && d > 20 * dp && d != gap) say("pinch", "by", (double) (d / gap));
                }
                x = mx;
                y = my;
                gap = d;
                fingers = n;
                return true;
            }
        }
    }
}
