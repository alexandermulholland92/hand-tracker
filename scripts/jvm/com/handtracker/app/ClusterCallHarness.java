package com.handtracker.app;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * ClusterCallHarness — the phone's Cluster Call service (ClusterCallServer.java) run on a computer for the checks
 * (scripts/check-cluster-call.js): it listens on the port given (this computer's own requests allowed too), and says each
 * thing that comes as a line of JSON on stdout ({"signal": ...} or {"announce": [...], "from": ...}); each line on
 * stdin is a request: {"send": address, "signal": {...}} -> {"reply": ...}, {"trusted": ip} -> {"trusted": bool}.
 * With a meeting point's address (the checks' stand-in, fake-meet.js), its calls from outside Tailscale too
 * (OutsideManager.java and OutsideLink.java, as the phone's service runs them): {"outside": action, "args": {...}} ->
 * {"reply": ...}; each signal from outside a {"signal": ...} line (from.outside), each change {"outside": status}. A call
 * picked up from here: {"pulled": address, "signal": {...}} -> {"reply": true if kept for its caller}; and this phone
 * picking up: {"pull": address, "call": id, "after": n} -> {"reply": ...}.
 *   java -cp <classes> com.handtracker.app.ClusterCallHarness <port> <name> [meeting point's ws:// address]
 */
public class ClusterCallHarness {
    public static void main(String[] args) throws Exception {
        int port = Integer.parseInt(args[0]);
        String name = args.length > 1 ? args[1] : "Phone";
        final OutsideManager[] outsideHere = {null};
        ClusterCallServer server = new ClusterCallServer(name, port, true, new ClusterCallServer.Listener() {
            @Override
            public Map<String, Object> onSignal(Map<String, Object> signal) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("signal", signal);
                say(m);
                return null;
            }

            @Override
            public void onAnnounce(List<Map<String, Object>> devices, String from, Map<String, Object> home) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("announce", devices);
                m.put("from", from);
                if (home != null) m.put("home", home);
                say(m);
                // (as ClusterCallService.java: your home taken from the first computer that tells it)
                OutsideManager o = outsideHere[0];
                if (home != null && o != null && "none".equals(o.status().get("mode"))) o.act("home", home);
            }
        });
        server.start();
        OutsideManager outside = null;
        if (args.length > 2) {
            final String[] kept = {""};
            outside = new OutsideManager(args[2], new OutsideManager.Store() {
                @Override
                public String get() {
                    return kept[0];
                }

                @Override
                public void set(String json) {
                    kept[0] = json;
                }
            }, () -> name, new OutsideManager.Events() {
                @Override
                public void onSignal(Map<String, Object> signal) {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("signal", signal);
                    say(m);
                }

                @Override
                public void onChange(Map<String, Object> status) {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("outside", status);
                    say(m);
                }
            });
            outside.start();
            outsideHere[0] = outside;
        }
        Map<String, Object> ready = new LinkedHashMap<>();
        ready.put("ready", port);
        say(ready);
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        String line;
        while ((line = in.readLine()) != null) {
            Object o = ClusterCallServer.parse(line);
            if (!(o instanceof Map)) continue;
            Map<?, ?> m = (Map<?, ?>) o;
            Map<String, Object> out = new LinkedHashMap<>();
            if (m.get("send") instanceof String && m.get("signal") instanceof Map) {
                @SuppressWarnings("unchecked")
                Map<String, Object> signal = (Map<String, Object>) m.get("signal");
                out.put("reply", ClusterCallServer.send((String) m.get("send"), signal, name));
            } else if (m.get("trusted") instanceof String) {
                out.put("trusted", ClusterCallServer.onTailnet((String) m.get("trusted")));
            } else if (m.get("hello") instanceof String) {
                out.put("hello", ClusterCallServer.hello((String) m.get("hello")));
            } else if (m.get("outside") instanceof String && outside != null) {
                @SuppressWarnings("unchecked")
                Map<String, Object> a = m.get("args") instanceof Map ? (Map<String, Object>) m.get("args") : new LinkedHashMap<>();
                String action = (String) m.get("outside");
                if ("ice".equals(action)) out.put("reply", outside.ice(String.valueOf(a.get("address")), String.valueOf(a.get("call"))));
                else if ("send".equals(action)) {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> sig = a.get("signal") instanceof Map ? (Map<String, Object>) a.get("signal") : new LinkedHashMap<>();
                    out.put("reply", outside.send(String.valueOf(a.get("address")), sig));
                } else out.put("reply", outside.act(action, a));
            } else if (m.get("pulled") instanceof String && m.get("signal") instanceof Map) {
                @SuppressWarnings("unchecked")
                Map<String, Object> signal = (Map<String, Object>) m.get("signal");
                out.put("reply", server.pulled((String) m.get("pulled"), signal, name));
            } else if (m.get("pull") instanceof String) {
                out.put("reply", ClusterCallServer.pull((String) m.get("pull"), String.valueOf(m.get("call")), m.get("after") instanceof Double ? ((Double) m.get("after")).longValue() : 0));
            }
            say(out);
        }
        server.stop();
        if (outside != null) outside.stop();
    }

    static synchronized void say(Map<String, Object> m) {
        System.out.println(ClusterCallServer.json(m));
        System.out.flush();
    }
}
