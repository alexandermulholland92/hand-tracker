#!/usr/bin/env python3
"""
test_in_turn.py - checks that Cluster's Transmission asks its torrents' trackers one torrent after another
(cluster/node/modules/apps.py ask_in_turn) on any computer:  python3 cluster/test_in_turn.py

2027-01-01: started on pi, its torrents asked their trackers ten, twenty, thirty... at the same moment, every half hour,
and the router got slow each time. Checked, with a stand-in Transmission (its queue, and each torrent asking again half
an hour after it last did) and the clock given:
- without it, the asks do come in bursts; with it, never more than a few in a minute, and so they stay;
- every waiting torrent is started, the first ones are asked again, paused ones and downloads are left alone;
- the queue's size still counts: none is started while that many are sending;
- once after each start, through this service's restarts, and when Transmission doesn't answer for a while.
"""

import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("apps", os.path.join(HERE, "node", "modules", "apps.py"))
apps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(apps)
results = []
HALF = 1800


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else "  (%s)" % (detail,)))


class Memory(dict):
    saves = 0

    def save(self):
        self.saves += 1


class Node:
    def __init__(self, at, **more):
        self.mem = Memory(started=dict({"where": "local", "names": ["Downloads"]}, **({} if at is None else {"at": at}), **more))

    def memory(self, module):
        return self.mem


class Transmission:
    """SEEDS finished torrents, two paused, one downloading; its queue: 10 at once, those running half an hour don't count."""
    def __init__(self, at, seeds=105, sending=0):
        self.t = [{"hashString": "%040x" % i, "status": 5, "queuePosition": i, "peersGettingFromUs": 0} for i in range(seeds)]
        self.t += [{"hashString": "%040x" % (1000 + i), "status": s, "queuePosition": seeds + i, "peersGettingFromUs": 0} for i, s in enumerate((0, 0, 4))]
        self.since, self.last, self.asks, self.calls, self.now, self.sending, self.away = {}, {}, [], [], at, sending, False

    def asked(self, h):
        self.last[h] = self.now
        self.asks.append((self.now, h))

    def start(self, t):
        t["status"] = 6
        t["peersGettingFromUs"] = 1 if len(self.since) < self.sending else 0
        self.since[t["hashString"]] = self.now
        self.asked(t["hashString"])

    def tick(self, now):
        self.now = now
        for t in self.t:
            if t["status"] == 6 and now - self.last[t["hashString"]] >= HALF:
                self.asked(t["hashString"])
        for t in self.t:
            busy = sum(1 for x in self.t if x["status"] == 6 and (x["peersGettingFromUs"] or now - self.since[x["hashString"]] < HALF))
            if t["status"] == 5 and busy < 10:
                self.start(t)

    def __call__(self, method, args):
        if self.away:
            raise OSError("no answer")
        self.calls.append((self.now, method))
        which = [t for t in self.t if t["hashString"] in (args.get("ids") or [])]
        if method == "torrent-get":
            return {"torrents": [dict(t) for t in self.t]}
        if method == "session-get":
            return {"seed-queue-enabled": True, "seed-queue-size": 10}
        for t in which:
            if method == "torrent-start-now" and t["status"] == 5:
                self.start(t)
            elif method == "torrent-reannounce" and t["status"] == 6:
                self.asked(t["hashString"])
        return {}


def run(tr, node, t0, t1, on=True):
    now = t0
    while now <= t1:
        tr.tick(now)
        if on:
            apps.ask_in_turn(node, now=now, ask=tr)
        now += 10


def most(tr, frm, to):
    """The most asks in any minute."""
    a = [t for t, _ in tr.asks if frm <= t < to]
    return max((sum(1 for x in a if m <= x < m + 60) for m in range(int(frm), int(to), 10)), default=0)


def forget():
    apps._turn.update(of=None, left=[], gap=0, next=0)


T = 1000000
H = 3600
apps._run.update(starting=False)
old = Transmission(T)
run(old, None, T, T + 7 * H, on=False)
check("without it, the asks come in bursts that grow: ten, twenty... a hundred at once", most(old, T, T + 60) == 10 and most(old, T + 6 * H, T + 7 * H) >= 100, [most(old, T + k * HALF, T + k * HALF + 60) for k in range(12)])

tr, node = Transmission(T), Node(T)
run(tr, node, T, T + 50)
check("nothing asked of it in its first minute", not tr.calls, tr.calls)
run(tr, node, T + 60, T + 7 * H)
seeds = tr.t[:105]
check("every torrent that waited is seeding, within half an hour", all(t["status"] == 6 for t in seeds) and max(tr.since.values()) < T + 60 + HALF, max(tr.since.values()) - T)
check("never more than 5 asks in a minute once the first ten are running", most(tr, T + 60, T + 7 * H) <= 5, most(tr, T + 60, T + 7 * H))
check("the paused ones and the download left alone", [t["status"] for t in tr.t[105:]] == [0, 0, 4], tr.t[105:])
n = len(tr.calls)
run(tr, node, T + 7 * H, T + 8 * H)
check("done once: noted, and nothing more is asked of it", node.mem["started"].get("inTurn") and node.mem.saves == 1 and len(tr.calls) == n, (node.mem, len(tr.calls) - n))

forget()
run(tr, node, T + 8 * H, T + 9 * H)
check("nor after this service's own restart", len(tr.calls) == n, len(tr.calls) - n)
forget()
tr, node = Transmission(T), Node(T)
run(tr, node, T, T + 600)
forget()  # (this service restarts in the middle of it)
run(tr, node, T + 610, T + 5 * H)
check("a restart of this service in the middle: gone on with, and even in the end", all(t["status"] == 6 for t in tr.t[:105]) and node.mem["started"].get("inTurn") and most(tr, T + 2 * H, T + 5 * H) <= 8, most(tr, T + 2 * H, T + 5 * H))

forget()
node = Node(None)
run(old, node, T + 7 * H, T + 7 * H + 2 * HALF)
run(old, node, T + 8 * H, T + 10 * H)
check("one started by the version before, in bursts already: put right too", node.mem["started"].get("inTurn") and most(old, T + 9 * H, T + 10 * H) <= 8, most(old, T + 9 * H, T + 10 * H))

forget()
tr, node = Transmission(T, sending=10), Node(T)
run(tr, node, T, T + 3 * H)
check("ten of them sending: no other is started (the queue's size)", sum(1 for t in tr.t if t["status"] == 6) == 10, sum(1 for t in tr.t if t["status"] == 6))
for t in tr.t:
    t["peersGettingFromUs"] = 0
run(tr, node, T + 3 * H, T + 6 * H)
check("... and the others once they no longer are", all(t["status"] == 6 for t in tr.t[:105]), sum(1 for t in tr.t if t["status"] == 6))

forget()
tr, node = Transmission(T), Node(T)
run(tr, node, T, T + 300)
tr.away = True
run(tr, node, T + 310, T + 900)
tr.away = False
run(tr, node, T + 910, T + 3 * H)
# (the queue starts ten by itself half an hour on, when not all have had their turn yet)
check("no answer for ten minutes: gone on with afterwards", all(t["status"] == 6 for t in tr.t[:105]) and node.mem["started"].get("inTurn") and most(tr, T + 910, T + 3 * H) <= 15, most(tr, T + 910, T + 3 * H))

forget()
few, node = Transmission(T, seeds=3), Node(T)
run(few, node, T, T + H)
check("only a few torrents: done within minutes", node.mem["started"].get("inTurn") and len(few.calls) < 12, few.calls)

print("\n%d/%d checks passed" % (sum(results), len(results)))
sys.exit(0 if all(results) else 1)
