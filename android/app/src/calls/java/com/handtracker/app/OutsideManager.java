package com.handtracker.app;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * OutsideManager — all of a phone's connections to Cluster Call's meeting point on hand-tracker.com, as
 * cluster-call-outside.js's Manager is in a page and on a computer (the same saved state, actions and status, so the page
 * shows them the same way): its home (a member: one of your devices on Tailscale, with your home's key; or paired: one
 * of yours without Tailscale) and each invite someone else gave it (as their guest). A signal from outside comes to
 * onSignal with from.address "o:<link>:<device's id>"; send() takes one. Plain Java (no Android): checked on a computer too.
 *   OutsideManager m = new OutsideManager(url, store, me, events); m.start(); m.status(); m.act("invite", args); ...
 */
public class OutsideManager {
    public static final String URL_DEFAULT = "wss://hand-tracker.com/call/ws";
    public static final String SITE = "https://hand-tracker.com";
    static final Pattern HOME = Pattern.compile("^[A-Za-z0-9_-]{16,43}$");
    static final Pattern ID = Pattern.compile("^[A-Za-z0-9_-]{8,64}$");
    static final Pattern KEY = Pattern.compile("^[A-Za-z0-9_-]{16,128}$");
    static final long REQUEST_MS = 12000;

    public interface Store {
        String get();

        void set(String json);
    }

    public interface Me {
        String name();
    }

    public interface Events {
        void onSignal(Map<String, Object> signal);

        void onChange(Map<String, Object> status);
    }

    private static final Map<String, String> WHY = new LinkedHashMap<>();

    static {
        WHY.put("key", "hand-tracker.com doesn't know this home's key: it may have been set up again on another of your devices.");
        WHY.put("no-home", "Your home on hand-tracker.com isn't there.");
        WHY.put("paired", "This device was removed from your devices (or its pairing isn't known there any more).");
        WHY.put("code", "That pairing link has been used already, or its 10 minutes are up: make a new one.");
        WHY.put("invite", "This invite link has been removed.");
        WHY.put("full", "Too many devices are connected to this home just now.");
        WHY.put("who", "hand-tracker.com didn't take this device.");
    }

    static class Entry {
        String key, kind, as, home;
        Map<String, Object> invite;
        OutsideLink link;
        volatile Map<String, Object> info = new LinkedHashMap<>();
        volatile String state = "connecting", why = "";
    }

    private final String url;
    private final Store store;
    private final Me me;
    private final Events events;
    private final Map<String, Entry> links = new LinkedHashMap<>();
    private volatile String lastError = "";
    private volatile Map<String, Object> pairing = null;

    public OutsideManager(String url, Store store, Me me, Events events) {
        this.url = url == null || url.isEmpty() ? URL_DEFAULT : url;
        this.store = store;
        this.me = me;
        this.events = events;
    }

    // ---------- what's kept ----------
    @SuppressWarnings("unchecked")
    synchronized Map<String, Object> saved() {
        Object o = null;
        try {
            String t = store.get();
            o = t == null || t.isEmpty() ? null : ClusterCallServer.parse(t);
        } catch (RuntimeException ignored) {
        }
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("home", null);
        s.put("device", null);
        s.put("ring", false);
        s.put("paired", null);
        s.put("invites", new ArrayList<Object>());
        s.put("guestDevice", null);
        if (o instanceof Map) s.putAll((Map<String, Object>) o);
        return s;
    }

    synchronized Map<String, Object> save(Map<String, Object> change) {
        Map<String, Object> s = saved();
        s.putAll(change);
        store.set(ClusterCallServer.json(s));
        return s;
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> map(Object o) {
        return o instanceof Map ? (Map<String, Object>) o : null;
    }

    static String str(Object o) {
        return o instanceof String ? (String) o : "";
    }

    @SuppressWarnings("unchecked")
    static List<Object> list(Object o) {
        return o instanceof List ? (List<Object>) o : new ArrayList<>();
    }

    private void changed() {
        try {
            events.onChange(status());
        } catch (RuntimeException ignored) {
        }
    }

    public void start() {
        Map<String, Object> s = saved();
        Map<String, Object> c = new LinkedHashMap<>();
        if (str(s.get("device")).isEmpty()) c.put("device", OutsideLink.newId(12));
        if (str(s.get("guestDevice")).isEmpty()) c.put("guestDevice", OutsideLink.newId(12));
        if (!c.isEmpty()) save(c);
        sync();
    }

    public synchronized void stop() {
        for (Entry e : links.values()) e.link.stop();
        links.clear();
    }

    // The links there should be, from what's kept: started or stopped to match.
    public void sync() {
        synchronized (this) {
            Map<String, Object> s = saved();
            Map<String, Entry> want = new LinkedHashMap<>();
            Map<String, Object> home = map(s.get("home")), paired = map(s.get("paired"));
            if (home != null && HOME.matcher(str(home.get("id"))).matches()) want.put("h", entry("h", "home", "member", str(home.get("id")), null));
            else if (paired != null && HOME.matcher(str(paired.get("home"))).matches()) want.put("h", entry("h", "home", "paired", str(paired.get("home")), null));
            for (Object o : list(s.get("invites"))) {
                Map<String, Object> inv = map(o);
                if (inv == null || !HOME.matcher(str(inv.get("home"))).matches() || !ID.matcher(str(inv.get("invite"))).matches()) continue;
                String key = "g-" + str(inv.get("invite"));
                want.put(key, entry(key, "guest", null, str(inv.get("home")), inv));
            }
            for (String key : new ArrayList<>(links.keySet())) {
                Entry l = links.get(key), w = want.get(key);
                if (w == null || !w.home.equals(l.home) || !String.valueOf(w.as).equals(String.valueOf(l.as))) {
                    l.link.stop();
                    links.remove(key);
                }
            }
            for (Map.Entry<String, Entry> w : want.entrySet()) if (!links.containsKey(w.getKey())) open(w.getValue());
        }
        changed();
    }

    private static Entry entry(String key, String kind, String as, String home, Map<String, Object> invite) {
        Entry e = new Entry();
        e.key = key;
        e.kind = kind;
        e.as = as;
        e.home = home;
        e.invite = invite;
        return e;
    }

    private Map<String, Object> from(Entry e, Map<String, Object> f) {
        Map<String, Object> m = new LinkedHashMap<>();
        String as = str(f.get("as")), name = str(f.get("name")), said = str(f.get("said"));
        m.put("address", "o:" + e.key + ":" + str(f.get("id")));
        m.put("name", "guest".equals(as) ? (!said.isEmpty() && !said.equals(name) ? name + " (" + said + ")" : name) : name.isEmpty() ? "A device" : name);
        m.put("as", as);
        m.put("outside", true);
        return m;
    }

    private void open(Entry e) {
        e.link = new OutsideLink(url, e.home, () -> {
            Map<String, Object> s = saved();
            Map<String, Object> h = new LinkedHashMap<>();
            if ("guest".equals(e.kind)) {
                h.put("as", "guest");
                h.put("invite", str(e.invite.get("invite")));
                h.put("secret", str(e.invite.get("secret")));
                h.put("device", str(s.get("guestDevice")));
                h.put("name", str(s.get("guestName")));
            } else if ("member".equals(e.as)) {
                Map<String, Object> home = map(s.get("home"));
                h.put("as", "member");
                h.put("key", home == null ? "" : str(home.get("key")));
                h.put("device", str(s.get("device")));
                h.put("name", me.name());
                h.put("os", "android");
                h.put("ring", Boolean.TRUE.equals(s.get("ring")));
                if (home != null && Boolean.TRUE.equals(home.get("create"))) h.put("create", true);
            } else {
                Map<String, Object> p = map(s.get("paired"));
                h.put("as", "paired");
                h.put("device", p == null ? "" : str(p.get("device")));
                h.put("key", p == null ? "" : str(p.get("key")));
                h.put("os", "android");
                h.put("ring", Boolean.TRUE.equals(s.get("ring")));
            }
            return h;
        }, new OutsideLink.Listener() {
            @Override
            public void onState(String state, String why) {
                e.state = state;
                e.why = why;
                if ("denied".equals(state) && "home".equals(e.kind) && "member".equals(e.as) && "key".equals(why)) lastError = WHY.get("key");
                changed();
            }

            @Override
            public void onMessage(Map<String, Object> m) {
                String t = str(m.get("t"));
                if ("welcome".equals(t)) {
                    e.info = new LinkedHashMap<>(m);
                    Map<String, Object> home = map(saved().get("home"));
                    if ("member".equals(e.as) && home != null && Boolean.TRUE.equals(home.get("create"))) {
                        Map<String, Object> h = new LinkedHashMap<>();
                        h.put("id", home.get("id"));
                        h.put("key", home.get("key"));
                        Map<String, Object> c = new LinkedHashMap<>();
                        c.put("home", h);
                        save(c);
                    }
                    if ("guest".equals(e.kind) && !str(m.get("from")).isEmpty()) rememberInvite(str(e.invite.get("invite")), str(m.get("from")));
                    changed();
                } else if ("people".equals(t)) {
                    Map<String, Object> info = new LinkedHashMap<>(e.info);
                    info.put("people", m.get("people"));
                    info.put("invites", m.get("invites"));
                    info.put("paired", m.get("paired"));
                    e.info = info;
                    changed();
                } else if ("available".equals(t)) {
                    Map<String, Object> info = new LinkedHashMap<>(e.info);
                    info.put("available", m.get("n"));
                    e.info = info;
                    changed();
                } else if ("signal".equals(t) && map(m.get("from")) != null && map(m.get("s")) != null) {
                    Map<String, Object> s = new LinkedHashMap<>(map(m.get("s")));
                    s.put("from", from(e, map(m.get("from"))));
                    events.onSignal(s);
                } else if ("knock".equals(t) && map(m.get("from")) != null) {
                    Map<String, Object> s = new LinkedHashMap<>();
                    s.put("kind", "knock");
                    s.put("call", str(m.get("call")));
                    s.put("video", !Boolean.FALSE.equals(m.get("video")));
                    s.put("from", from(e, map(m.get("from"))));
                    events.onSignal(s);
                } else if ("taken".equals(t)) {
                    Map<String, Object> s = new LinkedHashMap<>();
                    Map<String, Object> f = new LinkedHashMap<>();
                    f.put("address", "o:" + e.key + ":");
                    f.put("name", str(m.get("by")));
                    f.put("outside", true);
                    s.put("kind", "taken");
                    s.put("call", str(m.get("call")));
                    s.put("by", str(m.get("by")));
                    s.put("from", f);
                    events.onSignal(s);
                }
            }
        });
        links.put(e.key, e);
        e.link.start();
    }

    private void rememberInvite(String id, String fromName) {
        Map<String, Object> s = saved();
        List<Object> out = new ArrayList<>();
        for (Object o : list(s.get("invites"))) {
            Map<String, Object> inv = map(o);
            if (inv != null && id.equals(str(inv.get("invite")))) {
                inv = new LinkedHashMap<>(inv);
                inv.put("from", fromName);
            }
            out.add(inv);
        }
        Map<String, Object> c = new LinkedHashMap<>();
        c.put("invites", out);
        save(c);
    }

    // ---------- how it is ----------
    public Map<String, Object> status() {
        Map<String, Object> s = saved();
        Map<String, Object> home = map(s.get("home")), paired = map(s.get("paired"));
        Entry h;
        synchronized (this) {
            h = links.get("h");
        }
        Map<String, Object> info = h != null ? h.info : new LinkedHashMap<>();
        String homeId = home != null ? str(home.get("id")) : paired != null ? str(paired.get("home")) : null;
        Map<String, Object> st = new LinkedHashMap<>();
        st.put("url", url);
        st.put("mode", home != null ? "member" : paired != null ? "paired" : "none");
        st.put("home", homeId);
        st.put("state", h != null ? h.state : "off");
        st.put("why", h == null ? "" : "denied".equals(h.state) ? (WHY.containsKey(h.why) ? WHY.get(h.why) : h.why) : "full".equals(h.why) ? WHY.get("full") : "");
        st.put("me", info.get("me"));
        st.put("ring", Boolean.TRUE.equals(s.get("ring")));
        st.put("name", paired != null ? paired.get("name") : null);
        List<Object> people = new ArrayList<>();
        for (Object o : list(info.get("people"))) {
            Map<String, Object> p = map(o);
            if (p == null) continue;
            p = new LinkedHashMap<>(p);
            p.put("address", "o:h:" + str(p.get("id")));
            people.add(p);
        }
        st.put("people", people);
        List<Object> invites = new ArrayList<>();
        for (Object o : list(info.get("invites"))) {
            Map<String, Object> i = map(o);
            if (i == null || homeId == null) continue;
            i = new LinkedHashMap<>(i);
            i.put("link", inviteLink(homeId, str(i.get("id")), str(i.get("secret"))));
            invites.add(i);
        }
        st.put("invites", invites);
        st.put("paired", list(info.get("paired")));
        st.put("pairing", pairing);
        st.put("guestName", str(s.get("guestName")));
        List<Object> guestOf = new ArrayList<>();
        for (Object o : list(s.get("invites"))) {
            Map<String, Object> i = map(o);
            if (i == null) continue;
            String key = "g-" + str(i.get("invite"));
            Entry l;
            synchronized (this) {
                l = links.get(key);
            }
            Map<String, Object> g = new LinkedHashMap<>();
            g.put("key", key);
            g.put("home", i.get("home"));
            g.put("invite", i.get("invite"));
            g.put("from", str(i.get("from")));
            g.put("state", l != null ? l.state : "off");
            g.put("why", l != null && "denied".equals(l.state) ? (WHY.containsKey(l.why) ? WHY.get(l.why) : l.why) : "");
            Object n = l != null ? l.info.get("available") : null;
            g.put("available", n instanceof Double ? ((Double) n).intValue() : 0);
            guestOf.add(g);
        }
        st.put("guestOf", guestOf);
        st.put("error", lastError);
        return st;
    }

    // ---------- the page's actions ----------
    private Map<String, Object> ask(String t, Map<String, Object> fields) {
        Entry h;
        synchronized (this) {
            h = links.get("h");
        }
        if (h == null) return OutsideLink.error("This device isn't set up for calls from outside Tailscale yet.");
        return h.link.request(t, fields, REQUEST_MS);
    }

    private static Map<String, Object> ok() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("ok", true);
        return m;
    }

    private static Map<String, Object> fields(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put((String) kv[i], kv[i + 1]);
        return m;
    }

    public Map<String, Object> act(String action, Map<String, Object> a) {
        if (a == null) a = new LinkedHashMap<>();
        Map<String, Object> s = saved();
        Entry h;
        synchronized (this) {
            h = links.get("h");
        }
        switch (action) {
            case "status":
                return status();
            case "home": {
                String id = str(a.get("id")), key = str(a.get("key"));
                if (!HOME.matcher(id).matches() || !KEY.matcher(key).matches()) return OutsideLink.error("Not a home.");
                lastError = "";
                Map<String, Object> home = fields("id", id, "key", key);
                if (Boolean.TRUE.equals(a.get("create"))) home.put("create", true);
                save(fields("home", home, "paired", null));
                sync();
                return ok();
            }
            case "ring": {
                boolean on = Boolean.TRUE.equals(a.get("on"));
                save(fields("ring", on));
                if (h != null) h.link.tell("set", fields("ring", on));
                changed();
                return ok();
            }
            case "invite": {
                Map<String, Object> r = ask("invite", fields("label", str(a.get("label")), "from", str(a.get("from"))));
                Map<String, Object> inv = map(r.get("invite"));
                if (inv == null) return r;
                Map<String, Object> out = ok();
                out.put("invite", inv);
                out.put("link", inviteLink(str(status().get("home")), str(inv.get("id")), str(inv.get("secret"))));
                return out;
            }
            case "uninvite":
                return ask("uninvite", fields("id", str(a.get("id"))));
            case "pair-code": {
                Map<String, Object> r = ask("pair-code", new LinkedHashMap<>());
                if (str(r.get("code")).isEmpty()) return r;
                Map<String, Object> p = fields("link", pairLink(str(status().get("home")), str(r.get("code"))), "expires", r.get("expires"));
                pairing = p;
                changed();
                Map<String, Object> out = ok();
                out.putAll(p);
                return out;
            }
            case "unpair":
                return ask("unpair", fields("id", str(a.get("id"))));
            case "name": {
                String name = str(a.get("name"));
                if (h != null) h.link.tell("set", fields("name", name));
                Map<String, Object> p = map(s.get("paired"));
                if (p != null) {
                    p = new LinkedHashMap<>(p);
                    p.put("name", name.length() > 80 ? name.substring(0, 80) : name);
                    save(fields("paired", p));
                }
                changed();
                return ok();
            }
            case "guest-name": {
                String name = str(a.get("name"));
                save(fields("guestName", name.length() > 80 ? name.substring(0, 80) : name));
                synchronized (this) {
                    for (Entry l : links.values()) if ("guest".equals(l.kind)) l.link.tell("set", fields("name", name));
                }
                changed();
                return ok();
            }
            case "link": {
                Map<String, String> p = parseLink(str(a.get("text")));
                if (p == null) return OutsideLink.error("That isn't a Cluster Call invite link or pairing link.");
                Map<String, Object> home = map(s.get("home"));
                if ("guest".equals(p.get("kind"))) {
                    if (home != null && p.get("home").equals(str(home.get("id")))) return OutsideLink.error("That's an invite to your own home: send it to the person it's for.");
                    List<Object> invites = new ArrayList<>();
                    for (Object o : list(s.get("invites"))) {
                        Map<String, Object> i = map(o);
                        if (i != null && !p.get("invite").equals(str(i.get("invite")))) invites.add(i);
                    }
                    invites.add(fields("home", p.get("home"), "invite", p.get("invite"), "secret", p.get("secret"), "from", "", "added", (double) System.currentTimeMillis()));
                    save(fields("invites", invites));
                    sync();
                    Map<String, Object> out = ok();
                    out.put("kind", "guest");
                    out.put("key", "g-" + p.get("invite"));
                    return out;
                }
                if (home != null) return OutsideLink.error("This device is already one of your devices on Tailscale: it doesn't need pairing.");
                String name = str(a.get("name"));
                return pairWith(p, name.isEmpty() ? me.name() : name);
            }
            case "forget-invite": {
                String key = str(a.get("key"));
                List<Object> invites = new ArrayList<>();
                for (Object o : list(s.get("invites"))) {
                    Map<String, Object> i = map(o);
                    if (i != null && !key.equals("g-" + str(i.get("invite")))) invites.add(i);
                }
                save(fields("invites", invites));
                sync();
                return ok();
            }
            case "leave": {
                Map<String, Object> p = map(s.get("paired"));
                if (p != null && h != null && "open".equals(h.state)) ask("unpair", fields("id", str(p.get("device"))));
                save(fields("paired", null));
                sync();
                return ok();
            }
            default:
                return OutsideLink.error("Not something this does (" + action + ").");
        }
    }

    // Pairing: a connection of its own with the one-time code; once paired, this device's own key is kept.
    private Map<String, Object> pairWith(Map<String, String> p, String name) {
        CountDownLatch done = new CountDownLatch(1);
        final Map<String, Object>[] result = new Map[] {null};
        OutsideLink l = new OutsideLink(url, p.get("home"), () -> fields("as", "pair", "code", p.get("code"), "name", name, "os", "android", "ring", Boolean.TRUE.equals(saved().get("ring"))),
                new OutsideLink.Listener() {
                    @Override
                    public void onState(String state, String why) {
                        if ("denied".equals(state) && result[0] == null) {
                            result[0] = OutsideLink.error(WHY.containsKey(why) ? WHY.get(why) : why);
                            done.countDown();
                        }
                    }

                    @Override
                    public void onMessage(Map<String, Object> m) {
                        if (!"paired".equals(str(m.get("t"))) || result[0] != null) return;
                        save(fields("paired", fields("home", p.get("home"), "device", str(m.get("device")), "key", str(m.get("key")), "name", str(m.get("name"))), "home", null));
                        Map<String, Object> out = ok();
                        out.put("kind", "pair");
                        result[0] = out;
                        done.countDown();
                    }
                });
        l.start();
        try {
            done.await(20, TimeUnit.SECONDS);
        } catch (InterruptedException ignored) {
        }
        l.stop();
        if (result[0] == null) return OutsideLink.error("hand-tracker.com didn't answer.");
        if (Boolean.TRUE.equals(result[0].get("ok"))) sync();
        return result[0];
    }

    // ---------- calls ----------
    private Object[] route(String address) {
        Matcher m = Pattern.compile("^o:([^:]+):(.*)$").matcher(address == null ? "" : address);
        if (!m.matches()) return null;
        Entry e;
        synchronized (this) {
            e = links.get(m.group(1));
        }
        return e == null ? null : new Object[] {e, m.group(2)};
    }

    public Map<String, Object> send(String address, Map<String, Object> signal) {
        Object[] r = route(address);
        Map<String, Object> out = new LinkedHashMap<>();
        if (r == null) {
            out.put("ok", false);
            out.put("error", "That device isn't connected through hand-tracker.com any more.");
            return out;
        }
        Entry e = (Entry) r[0];
        String kind = str(signal.get("kind")), call = str(signal.get("call"));
        if ("knock-reply".equals(kind)) {
            e.link.tell("knock-reply", fields("call", call, "reply", str(signal.get("reply"))));
            return ok();
        }
        if ("unknock".equals(kind)) {
            e.link.tell("unknock", fields("call", call));
            return ok();
        }
        if ("knock".equals(kind)) {
            Map<String, Object> k = e.link.request("knock", fields("call", call, "video", !Boolean.FALSE.equals(signal.get("video"))), REQUEST_MS);
            if (Boolean.TRUE.equals(k.get("ok"))) {
                Map<String, Object> o = ok();
                o.put("n", k.get("n"));
                return o;
            }
            out.put("ok", false);
            out.put("error", "none".equals(k.get("error")) ? "none" : str(k.get("error")).isEmpty() ? "No answer." : str(k.get("error")));
            return out;
        }
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("kind", kind);
        s.put("call", call);
        if (signal.get("sdp") instanceof String) s.put("sdp", signal.get("sdp"));
        if (signal.get("state") instanceof Map) s.put("state", signal.get("state"));
        if (signal.get("video") instanceof Boolean) s.put("video", signal.get("video"));
        Map<String, Object> x = e.link.request("signal", fields("to", r[1], "s", s), REQUEST_MS);
        if (Boolean.TRUE.equals(x.get("ok"))) return ok();
        out.put("ok", false);
        out.put("error", "gone".equals(x.get("error")) ? "That device isn't connected any more." : str(x.get("error")).isEmpty() ? "No answer." : str(x.get("error")));
        return out;
    }

    /** The relay's addresses and credentials for a call with that device (null: none to be had). */
    public List<Object> ice(String address, String call) {
        Object[] r = route(address);
        if (r == null) return null;
        Map<String, Object> x = ((Entry) r[0]).link.request("ice", fields("call", call), REQUEST_MS);
        return x.get("error") == null && x.get("servers") instanceof List ? list(x.get("servers")) : null;
    }

    // ---------- links ----------
    static String inviteLink(String home, String id, String secret) {
        return SITE + "/cluster-call.html#guest=" + home + "." + id + "." + secret;
    }

    static String pairLink(String home, String code) {
        return SITE + "/cluster-call.html#pair=" + home + "." + code;
    }

    /** An invite link or a pairing link (the whole link, or what follows its #): kind, home, invite+secret or code. */
    static Map<String, String> parseLink(String text) {
        String t = text == null ? "" : text.trim();
        Matcher m = Pattern.compile("(?:^|[#&?\\s])guest=([A-Za-z0-9_-]{16,43})\\.([A-Za-z0-9_-]{8,64})\\.([A-Za-z0-9_-]{16,128})").matcher(t);
        Map<String, String> out = new LinkedHashMap<>();
        if (m.find()) {
            out.put("kind", "guest");
            out.put("home", m.group(1));
            out.put("invite", m.group(2));
            out.put("secret", m.group(3));
            return out;
        }
        m = Pattern.compile("(?:^|[#&?\\s])pair=([A-Za-z0-9_-]{16,43})\\.([A-Za-z0-9_-]{8,64})").matcher(t);
        if (m.find()) {
            out.put("kind", "pair");
            out.put("home", m.group(1));
            out.put("code", m.group(2));
            return out;
        }
        return null;
    }

    /** A new home: its id and key (made on a phone only when none of your computers has one). */
    static Map<String, Object> newHome() {
        return fields("id", OutsideLink.newId(16), "key", OutsideLink.newId(32));
    }
}
