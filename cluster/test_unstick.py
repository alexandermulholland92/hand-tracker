#!/usr/bin/env python3
"""
test_unstick.py - checks Cluster's restart of a stuck Transmission (cluster/node/modules/apps.py unstick) on any
computer:  python3 cluster/test_unstick.py

The user, 2026-12-09: pi's Wi-Fi dropped again and again and, once back, its Transmission's trackers all kept
saying "Could not connect to tracker", so its downloads had no peers (its seeding torrents still uploaded). Checked,
with Transmission's answers and the internet stood in for and the clock given:
- downloading torrents with no peers whose trackers all fail: started again after STUCK_S, not before;
- not again within the hour, and given up after GIVE_UP restarts that didn't help, until something downloads;
- not when the internet itself is away, nor for a torrent nobody shares (its tracker answers: no peers),
  nor while any download has a peer, nor with only seeding torrents.
"""

import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("apps", os.path.join(HERE, "node", "modules", "apps.py"))
apps = importlib.util.module_from_spec(spec)
spec.loader.exec_module(apps)
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else "  (%s)" % (detail,)))


class Node:
    def __init__(self):
        self.events = []

    def event(self, module, text, bad=False):
        self.events.append(text)


starts = []
apps.start_here = lambda node, where, names: starts.append((where, list(names)))
failing = lambda: [{"status": 4, "peersConnected": 0, "rateDownload": 0,
                    "trackerStats": [{"lastAnnounceTime": 1, "lastAnnounceSucceeded": False, "lastAnnounceResult": "Could not connect to tracker"}]},
                   {"status": 6, "peersConnected": 3, "rateDownload": 0, "trackerStats": []}]
nobody = lambda: [{"status": 4, "peersConnected": 0, "rateDownload": 0,
                   "trackerStats": [{"lastAnnounceTime": 1, "lastAnnounceSucceeded": True}]}]
peers = lambda: [{"status": 4, "peersConnected": 2, "rateDownload": 5000, "trackerStats": []}]
seeding = lambda: [{"status": 6, "peersConnected": 3, "rateDownload": 0, "trackerStats": []}]
up, down = (lambda: True), (lambda: False)


def reset():
    apps._stuck.update(since=None, checked=0, restarted=None, tries=0)
    apps._run.update(where="local", names=["Downloads"], starting=False)
    starts.clear()


def run(read, online, t0, t1, step=60):
    n = Node()
    t = t0
    while t <= t1:
        apps.unstick(n, now=t, read=read, online=online)
        t += step
    return n


S = apps.STUCK_S
reset()
run(failing, up, 1000, 1000 + S - 120)
check("stuck less than %d minutes: left alone" % (S // 60), not starts, starts)
n = run(failing, up, 1000 + S - 60, 1000 + S + 60)
check("stuck %d minutes with the internet there: started again, with its folders" % (S // 60), starts == [("local", ["Downloads"])] and n.events, (starts, n.events))
run(failing, up, 1000 + S + 120, 1000 + S + 3000)
check("still stuck: not again within the hour", len(starts) == 1, starts)
run(failing, up, 1000 + S + 3001, 1000 + 4 * 3600 + 4 * S)
check("given up after %d restarts that didn't help" % apps.GIVE_UP, len(starts) == apps.GIVE_UP, starts)
run(peers, up, 30000, 30060)
run(failing, up, 30120, 30120 + S + 120)
check("downloading again, then stuck again: restarted again", len(starts) == apps.GIVE_UP + 1, starts)

reset()
run(failing, down, 1000, 1000 + 2 * S)
check("the internet away: not restarted", not starts, starts)
reset()
run(nobody, up, 1000, 1000 + 2 * S)
check("a torrent nobody shares (its tracker answers): not restarted", not starts, starts)
reset()
run(peers, up, 1000, 1000 + 2 * S)
check("downloads with peers: not restarted", not starts, starts)
reset()
run(seeding, up, 1000, 1000 + 2 * S)
check("only seeding: not restarted", not starts, starts)
reset()
apps.unstick(Node(), now=5000, read=lambda: (_ for _ in ()).throw(RuntimeError("no answer")), online=up)
check("Transmission not answering: nothing done", not starts, starts)

print("\n%d/%d checks passed" % (sum(results), len(results)))
sys.exit(0 if all(results) else 1)
