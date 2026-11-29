package com.handtracker.app;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * OutsideLink — one connection of a phone's Cluster Call to the meeting point on hand-tracker.com (cloudflare/call/home.js
 * says what's said there), kept going, as cluster-call-outside.js's connect() is in a page and on a computer: a WebSocket
 * of its own (ws:// or wss://, the certificate checked for its name), its first message saying who this is (hello), "ping"
 * every 25 s (Cloudflare answers "pong"; nothing heard for 45 s and the connection's taken as gone), connected again after
 * 1, 2, 4... 30 s unless the meeting point turned it away. Plain Java (no Android), so the checks run it on a computer too.
 *   OutsideLink l = new OutsideLink(url, home, hello, listener); l.start(); ... l.request("invite", fields, 12000); l.stop();
 */
public class OutsideLink {
    public interface Hello {
        Map<String, Object> make();
    }

    public interface Listener {
        /** "connecting" | "open" | "denied" | "closed", and why (the meeting point's word when denied). */
        void onState(String state, String why);

        /** Anything else the meeting point says: welcome, people, available, signal, knock, taken, paired. */
        void onMessage(Map<String, Object> m);
    }

    static final int PING_MS = 25000, QUIET_MS = 45000, CONNECT_MS = 10000;
    private static final String GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private static final SecureRandom RANDOM = new SecureRandom();

    private final String url, home;
    private final Hello hello;
    private final Listener listener;
    private volatile boolean stopped;
    private volatile Socket sock;
    private volatile OutputStream out;
    private final Object writing = new Object();
    private volatile String state = "connecting", why = "";
    private final AtomicInteger rids = new AtomicInteger();
    private final Map<Integer, Object[]> pending = new ConcurrentHashMap<>(); // rid -> { latch, reply }
    private Thread thread;

    public OutsideLink(String url, String home, Hello hello, Listener listener) {
        this.url = url;
        this.home = home;
        this.hello = hello;
        this.listener = listener;
    }

    public String state() {
        return state;
    }

    public String why() {
        return why;
    }

    public synchronized void start() {
        if (thread != null) return;
        thread = new Thread(this::run, "cluster-call-outside");
        thread.setDaemon(true);
        thread.start();
    }

    public void stop() {
        stopped = true;
        failAll("Closed.");
        Socket s = sock;
        if (s != null) {
            try {
                sendFrame(0x8, new byte[] {0x03, (byte) 0xe8});
            } catch (IOException ignored) {
            }
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
        if (thread != null) thread.interrupt();
        setState("closed", "stopped");
    }

    /** Connected again at once (the network changed, say). */
    public void again() {
        Socket s = sock;
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
    }

    private void setState(String st, String w) {
        if (st.equals(state) && w.equals(why)) return;
        state = st;
        why = w;
        try {
            listener.onState(st, w);
        } catch (RuntimeException ignored) {
        }
    }

    private volatile boolean welcomed;

    private void run() {
        int wait = 1000;
        while (!stopped) {
            boolean denied = false;
            welcomed = false;
            try {
                setState("connecting", "");
                denied = connectOnce();
            } catch (Exception e) {
                // (not reached, or the connection went)
            }
            sock = null;
            out = null;
            failAll("The connection to hand-tracker.com was lost.");
            if (stopped) break;
            if (denied && !"full".equals(why)) return; // (turned away: not again)
            if (welcomed) wait = 1000; // (it had been connected: soon again)
            if (!denied) setState("closed", "");
            try {
                Thread.sleep(denied ? 60000 : wait);
            } catch (InterruptedException e) {
                if (stopped) break;
            }
            wait = Math.min(30000, wait * 2);
        }
    }

    // One connection, until it goes: true when the meeting point turned it away.
    private boolean connectOnce() throws Exception {
        URI u = new URI(url + (url.contains("?") ? "&" : "?") + "home=" + home);
        boolean tls = "wss".equalsIgnoreCase(u.getScheme());
        String host = u.getHost();
        int port = u.getPort() > 0 ? u.getPort() : tls ? 443 : 80;
        Socket plain = new Socket();
        plain.connect(new InetSocketAddress(host, port), CONNECT_MS);
        Socket s = plain;
        if (tls) {
            SSLSocket ssl = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(plain, host, port, true);
            SSLParameters p = ssl.getSSLParameters();
            p.setEndpointIdentificationAlgorithm("HTTPS"); // (hand-tracker.com's certificate, checked for its name)
            ssl.setSSLParameters(p);
            ssl.startHandshake();
            s = ssl;
        }
        s.setSoTimeout(QUIET_MS);
        s.setTcpNoDelay(true);
        InputStream in = s.getInputStream();
        OutputStream o = s.getOutputStream();
        byte[] keyBytes = new byte[16];
        RANDOM.nextBytes(keyBytes);
        String key = base64(keyBytes);
        String path = u.getRawPath() + (u.getRawQuery() != null ? "?" + u.getRawQuery() : "");
        String head = "GET " + path + " HTTP/1.1\r\nHost: " + host + (u.getPort() > 0 ? ":" + port : "") + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                + "Sec-WebSocket-Key: " + key + "\r\nSec-WebSocket-Version: 13\r\nUser-Agent: ClusterCall\r\n\r\n";
        o.write(head.getBytes(StandardCharsets.ISO_8859_1));
        o.flush();
        String answer = readHead(in);
        if (answer == null || !answer.startsWith("HTTP/1.1 101")) throw new IOException("not a WebSocket: " + (answer == null ? "no answer" : answer.split("\r\n")[0]));
        String accept = base64(MessageDigest.getInstance("SHA-1").digest((key + GUID).getBytes(StandardCharsets.ISO_8859_1)));
        boolean ok = false;
        for (String line : answer.split("\r\n")) {
            int c = line.indexOf(':');
            if (c > 0 && line.substring(0, c).trim().equalsIgnoreCase("sec-websocket-accept") && line.substring(c + 1).trim().equals(accept)) ok = true;
        }
        if (!ok) throw new IOException("the WebSocket's answer didn't match");
        final Socket conn = s;
        sock = conn;
        out = o;
        Map<String, Object> h = new LinkedHashMap<>(hello.make());
        h.put("t", "hello");
        h.put("v", 1.0);
        sendText(ClusterCallServer.json(h));
        Thread pinger = new Thread(() -> {
            while (sock == conn && !stopped) {
                try {
                    Thread.sleep(PING_MS);
                    if (sock == conn) sendText("ping");
                } catch (InterruptedException | IOException e) {
                    return;
                }
            }
        }, "cluster-call-outside-ping");
        pinger.setDaemon(true);
        pinger.start();
        boolean[] denied = {false};
        try {
            ByteArrayOutputStream parts = new ByteArrayOutputStream();
            while (!stopped) {
                int b0 = in.read(), b1 = in.read();
                if (b0 < 0 || b1 < 0) throw new EOFException();
                boolean fin = (b0 & 0x80) != 0;
                int op = b0 & 0x0f;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7f;
                if (len == 126) len = ((long) readByte(in) << 8) | readByte(in);
                else if (len == 127) {
                    len = 0;
                    for (int i = 0; i < 8; i++) len = (len << 8) | readByte(in);
                }
                if (len > (1 << 20)) throw new IOException("too much");
                byte[] mask = masked ? readN(in, 4) : null;
                byte[] payload = readN(in, (int) len);
                if (mask != null) for (int i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
                if (op == 0x8) break;
                if (op == 0x9) {
                    sendFrame(0xA, payload);
                    continue;
                }
                if (op == 0xA) continue;
                parts.write(payload);
                if (!fin) continue;
                String text = new String(parts.toByteArray(), StandardCharsets.UTF_8);
                parts.reset();
                if (op == 0x2 || "pong".equals(text)) continue;
                onText(text, denied);
            }
        } finally {
            sock = null;
            try {
                s.close();
            } catch (IOException ignored) {
            }
            pinger.interrupt();
        }
        return denied[0];
    }

    private void onText(String text, boolean[] denied) {
        Object o;
        try {
            o = ClusterCallServer.parse(text);
        } catch (RuntimeException e) {
            return;
        }
        if (!(o instanceof Map)) return;
        @SuppressWarnings("unchecked")
        Map<String, Object> m = (Map<String, Object>) o;
        Object t = m.get("t");
        if ("re".equals(t)) {
            Object r = m.get("rid");
            Object[] p = r instanceof Double ? pending.remove(((Double) r).intValue()) : null;
            if (p != null) {
                p[1] = m;
                ((CountDownLatch) p[0]).countDown();
            }
            return;
        }
        if ("welcome".equals(t)) {
            welcomed = true;
            setState("open", "");
        }
        if ("denied".equals(t)) {
            denied[0] = true;
            setState("denied", String.valueOf(m.get("why")));
            return;
        }
        try {
            listener.onMessage(m);
        } catch (RuntimeException ignored) {
        }
    }

    /** A request to the meeting point and its reply ({ error } when there's none): waits up to ms. */
    public Map<String, Object> request(String t, Map<String, Object> fields, long ms) {
        if (!"open".equals(state) || out == null) return error("Not connected to hand-tracker.com just now.");
        int rid = rids.incrementAndGet();
        Object[] p = {new CountDownLatch(1), null};
        pending.put(rid, p);
        Map<String, Object> m = new LinkedHashMap<>(fields);
        m.put("t", t);
        m.put("rid", (double) rid);
        try {
            sendText(ClusterCallServer.json(m));
            if (!((CountDownLatch) p[0]).await(ms, TimeUnit.MILLISECONDS)) {
                pending.remove(rid);
                return error("hand-tracker.com didn't answer.");
            }
        } catch (IOException | InterruptedException e) {
            pending.remove(rid);
            return error(e.getMessage() == null ? "No answer." : e.getMessage());
        }
        @SuppressWarnings("unchecked")
        Map<String, Object> r = (Map<String, Object>) p[1];
        return r == null ? error("No answer.") : r;
    }

    /** Something said with no reply wanted. */
    public void tell(String t, Map<String, Object> fields) {
        Map<String, Object> m = new LinkedHashMap<>(fields);
        m.put("t", t);
        try {
            sendText(ClusterCallServer.json(m));
        } catch (IOException ignored) {
        }
    }

    private void failAll(String why) {
        for (Integer k : pending.keySet()) {
            Object[] p = pending.remove(k);
            if (p != null) {
                p[1] = error(why);
                ((CountDownLatch) p[0]).countDown();
            }
        }
    }

    static Map<String, Object> error(String why) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("error", why);
        return m;
    }

    private void sendText(String text) throws IOException {
        sendFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
    }

    // A frame to the meeting point: masked, as a client's must be.
    private void sendFrame(int op, byte[] data) throws IOException {
        synchronized (writing) {
            OutputStream o = out;
            if (o == null) throw new IOException("not connected");
            ByteArrayOutputStream b = new ByteArrayOutputStream(data.length + 14);
            b.write(0x80 | op);
            int len = data.length;
            if (len < 126) b.write(0x80 | len);
            else if (len < 65536) {
                b.write(0x80 | 126);
                b.write((len >> 8) & 0xff);
                b.write(len & 0xff);
            } else {
                b.write(0x80 | 127);
                for (int i = 7; i >= 0; i--) b.write((int) (((long) len >> (8 * i)) & 0xff));
            }
            byte[] mask = new byte[4];
            RANDOM.nextBytes(mask);
            b.write(mask, 0, 4);
            for (int i = 0; i < len; i++) b.write(data[i] ^ mask[i & 3]);
            o.write(b.toByteArray());
            o.flush();
        }
    }

    private static int readByte(InputStream in) throws IOException {
        int c = in.read();
        if (c < 0) throw new EOFException();
        return c;
    }

    private static byte[] readN(InputStream in, int n) throws IOException {
        byte[] b = new byte[n];
        int got = 0;
        while (got < n) {
            int r = in.read(b, got, n - got);
            if (r < 0) throw new EOFException();
            got += r;
        }
        return b;
    }

    private static String readHead(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c, st = 0;
        while ((c = in.read()) >= 0) {
            b.write(c);
            if (b.size() > 16384) return null;
            st = (c == '\r' && (st == 0 || st == 2)) ? st + 1 : (c == '\n' && (st == 1 || st == 3)) ? st + 1 : 0;
            if (st == 4) return new String(b.toByteArray(), StandardCharsets.ISO_8859_1);
        }
        return null;
    }

    private static final char[] B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();

    // (java.util.Base64 only from Android 8: this app goes back to Android 7)
    static String base64(byte[] d) {
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < d.length; i += 3) {
            int n = (d[i] & 0xff) << 16 | (i + 1 < d.length ? (d[i + 1] & 0xff) << 8 : 0) | (i + 2 < d.length ? d[i + 2] & 0xff : 0);
            s.append(B64[(n >> 18) & 63]).append(B64[(n >> 12) & 63]).append(i + 1 < d.length ? B64[(n >> 6) & 63] : '=').append(i + 2 < d.length ? B64[n & 63] : '=');
        }
        return s.toString();
    }

    /** Random letters for an id: base64url, as the page's (cluster-call-outside.js newId). */
    static String newId(int bytes) {
        byte[] b = new byte[bytes];
        RANDOM.nextBytes(b);
        return base64(b).replace('+', '-').replace('/', '_').replace("=", "");
    }

    static String lower(String s) {
        return s == null ? "" : s.toLowerCase(Locale.ROOT);
    }
}
