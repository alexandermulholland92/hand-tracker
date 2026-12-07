#!/usr/bin/env python3
"""
jobs_paper.py - bare paper round the object, for a 3D model built with COLMAP + OpenMVS (modules/jobs.py do_model runs it
between OpenMVS's dense points and its mesh, with a Python that has NumPy and Pillow):

  python jobs_paper.py DENSE_FOLDER DENSE.ply OUT.ply

OpenMVS finds no depth on plain white paper (nothing to match from one picture to the next), so round an object standing
on the mat's middle square there are no points, nothing tells the mesh that the space above the paper is empty, and it
closes over the object down to wherever points were: a blob, or a tent over the object as high as its top. Here the
table's plane is fitted to the dense points; a grid of spots on it is looked at in every picture (OpenMVS's own cameras,
from its depth maps); a spot that pictures taken well round from each other see as bare paper is added as a point seen by
just those pictures, so their lines of sight, which pass beside the object, say that space is empty. As the marker mat's
own builder (model-mat.js) tells paper: as bright as the paper and of its colour, seen so by this picture and 2 or more
taken 25 degrees or more round from it (a shiny object mirrors the white from one side only); or as grey as a shadow, as
dark as that from 3 or more pictures 30 degrees or more round (one 60) and seen otherwise from no more than half as many
(a shadow lies on the same spot of the paper from every side; an object doesn't). Shadows only when what stands in the
middle mostly isn't as grey as a shadow itself, and never where OpenMVS found the object standing (a grey object looks
the same from every side too). And a picture never sees a spot that the object's own points stand in front of, whatever
colour it shows there: a shiny object's side mirrors the white paper round it, and such a picture's line of sight to the
paper behind would cut through the object (the user's IR camera board, 2026-12-06: its lens holder, a black block about
2 x 3 cm, was carved down to thin fins so).

Writes OUT.ply (DENSE.ply's points and the new ones) only when it found the plane and enough paper; prints, at the end,
"done {json}" (what it found) or "skip {json}" (why not: then the mesh is made from DENSE.ply as before).
"""

import glob
import json
import os
import re
import struct
import sys

import numpy as np
from PIL import Image

TYPES = {"char": "i1", "int8": "i1", "uchar": "u1", "uint8": "u1", "short": "i2", "int16": "i2", "ushort": "u2", "uint16": "u2",
         "int": "i4", "int32": "i4", "uint": "u4", "uint32": "u4", "float": "f4", "float32": "f4", "double": "f8", "float64": "f8"}
MAX_VIEWS = 12  # (views given to each new point, spread round it: as many as OpenMVS's own points have, near enough)


def colmap_order(path):
    """The pictures' COLMAP IDs in images.bin's order: OpenMVS's own numbering of them (InterfaceCOLMAP reads it so)."""
    with open(path, "rb") as f:
        b = f.read()
    n = struct.unpack_from("<Q", b, 0)[0]
    o, ids = 8, []
    for _ in range(n):
        ids.append(struct.unpack_from("<I", b, o)[0])
        o = b.index(b"\x00", o + 4 + 8 * 7 + 4) + 1
        o += 8 + struct.unpack_from("<Q", b, o)[0] * 24
    return ids


def cameras(dense):
    """Each picture's camera as OpenMVS used it (its depth map's header: K, R world to camera, centre C), by OpenMVS's
    own number for the picture."""
    order = {image_id: i for i, image_id in enumerate(colmap_order(os.path.join(dense, "sparse", "images.bin")))}
    cams = {}
    for f in glob.glob(os.path.join(dense, "depth*.dmap")):
        if not re.match(r"depth\d+\.dmap$", os.path.basename(f)):  # (not the geometric pass's own, depth0001.geo.dmap)
            continue
        with open(f, "rb") as fh:
            b = fh.read(4096)
        if b[:2] != b"DR":
            continue
        iw, ih = struct.unpack_from("<II", b, 4)
        o = 28
        n = struct.unpack_from("<H", b, o)[0]
        img = b[o + 2:o + 2 + n].decode("utf-8", "replace")
        o += 2 + n
        nids = struct.unpack_from("<I", b, o)[0]
        first = struct.unpack_from("<I", b, o + 4)[0]
        o += 4 + 4 * nids
        K = np.array(struct.unpack_from("<9d", b, o)).reshape(3, 3)
        R = np.array(struct.unpack_from("<9d", b, o + 72)).reshape(3, 3)
        C = np.array(struct.unpack_from("<3d", b, o + 144))
        if first in order:
            cams[order[first]] = {"img": os.path.normpath(os.path.join(dense, img)), "K": K, "R": R, "C": C, "w": iw, "h": ih}
    return cams


def read_ply(path):
    """OpenMVS's dense points (binary PLY): where each is, and the pictures that saw it (its views)."""
    with open(path, "rb") as f:
        data = f.read()
    end = data.index(b"end_header\n") + len(b"end_header\n")
    head = data[:end].decode("ascii")
    if "binary_little_endian" not in head:
        raise ValueError("not a binary PLY")
    nv, props, el, after = 0, [], None, False
    for line in head.splitlines():
        p = line.split()
        if p and p[0] == "element":
            el = p[1]
            if el == "vertex":
                nv = int(p[2])
            elif props:
                after = after or int(p[2]) > 0
        elif p and p[0] == "property" and el == "vertex":
            props.append(("list", p[2], p[3], p[4]) if p[1] == "list" else ("one", p[1], p[2]))
    fixed = [p for p in props if p[0] == "one"]
    lists = [p for p in props if p[0] == "list"]
    if after or props[:len(fixed)] != fixed or any(p[1] not in ("uchar", "uint8") for p in lists) or [p[2] for p in fixed[:3]] != ["x", "y", "z"]:
        raise ValueError("not the dense points' usual layout")
    fdt = np.dtype([(p[2], "<" + TYPES[p[1]]) for p in fixed])
    names = [p[3] for p in lists]
    if "view_indices" not in names:
        raise ValueError("the dense points don't say which pictures saw them")
    sizes = [np.dtype(TYPES[p[2]]).itemsize for p in lists]
    starts = np.empty(nv, np.int64)
    lstart = {nm: np.empty(nv, np.int64) for nm in names}
    lcount = {nm: np.empty(nv, np.int64) for nm in names}
    o = end
    fs = fdt.itemsize
    for i in range(nv):  # (each point's lists have their own lengths: walked one by one)
        starts[i] = o
        o += fs
        for nm, sz in zip(names, sizes):
            cnt = data[o]
            lstart[nm][i], lcount[nm][i] = o + 1, cnt
            o += 1 + cnt * sz
    if o > len(data):
        raise ValueError("the dense points' file is cut short")
    if all(fdt.fields[a][0] == np.dtype("<f4") and fdt.fields[a][1] == 4 * i for i, a in enumerate("xyz")):
        buf = np.frombuffer(data, np.uint8)
        xyz = buf[starts[:, None] + np.arange(12)].copy().view("<f4").reshape(nv, 3).astype(np.float64)
    else:
        xyz = np.array([list(np.frombuffer(data, fdt, 1, int(s))[0][["x", "y", "z"]].tolist()) for s in starts], np.float64)
    return {"head": head, "fixed": fixed, "lists": lists, "xyz": xyz, "data": data, "end": end, "stop": o, "n": nv,
            "lstart": lstart, "lcount": lcount, "ltype": {p[3]: TYPES[p[2]] for p in lists}}


def list_of(ply, name, i):
    if name not in ply["lstart"]:
        return []
    return np.frombuffer(ply["data"], "<" + ply["ltype"][name], int(ply["lcount"][name][i]), int(ply["lstart"][name][i])).tolist()


def views_of(ply, i):
    return list_of(ply, "view_indices", i)


def plane_fit(P, cams):
    """The table's plane under the object: RANSAC on the dense points near the spot the pictures look at."""
    Cs = np.array([c["C"] for c in cams.values()])
    zs = np.array([c["R"][2] for c in cams.values()])
    A, b = np.zeros((3, 3)), np.zeros(3)
    for c, z in zip(Cs, zs):  # (the spot closest to every camera's line of sight)
        M = np.eye(3) - np.outer(z, z)
        A += M
        b += M @ c
    centre = np.linalg.solve(A, b)
    D = float(np.median(np.linalg.norm(Cs - centre, axis=1)))
    near = P[np.linalg.norm(P - centre, axis=1) < 0.6 * D]
    if len(near) < 100:
        return None
    rng = np.random.default_rng(1)
    tol = 0.004 * D
    best, bestn = None, -1
    for _ in range(400):
        s = near[rng.choice(len(near), 3, replace=False)]
        n = np.cross(s[1] - s[0], s[2] - s[0])
        if np.linalg.norm(n) < 1e-12:
            continue
        n /= np.linalg.norm(n)
        k = int((np.abs((near - s[0]) @ n) < tol).sum())
        if k > bestn:
            best, bestn = (n, s[0]), k
    if best is None:
        return None
    n, p0 = best
    inl = near[np.abs((near - p0) @ n) < tol]
    c0 = inl.mean(0)
    n = np.linalg.svd(inl - c0, full_matrices=False)[2][2]
    if ((Cs - c0) @ n).mean() < 0:
        n = -n
    # (on it or above it: not more than 2% of the cameras' distance below it, as a mat on something soft sags a little
    # (the user's own 151 pictures: 99% within 1%, 89% within the fit's own 0.4%); a plane fitted to the top of the
    # object instead has the table well below it)
    return {"n": n, "c0": c0, "centre": centre, "D": D, "tol": tol, "share": len(inl) / len(near),
            "above": float(np.mean((near - c0) @ n > -0.02 * D)), "camsAbove": float(np.mean((Cs - c0) @ n > 0))}


def spacing(Q):
    """How far apart the points Q are: the median distance from one to the nearest other, over up to 400 of them."""
    if len(Q) < 2:
        return 0.0
    sample = Q[(np.arange(min(400, len(Q))) * len(Q)) // min(400, len(Q))]
    best = np.full(len(sample), np.inf)
    for s in range(0, len(Q), 2000):
        d = np.linalg.norm(sample[:, None, :] - Q[None, s:s + 2000, :], axis=2)
        d[d < 1e-12] = np.inf  # (itself)
        best = np.minimum(best, d.min(1))
    return float(np.median(best))


def nearest_depths(c, Q, gap):
    """Each pixel of camera c's depth map: how far away (along its view) the nearest of the points Q is there (inf where
    none), each point drawn as wide as the gaps between them look from it, so that lines of sight can't slip between."""
    X = (Q - c["C"]) @ c["R"].T
    X = X[X[:, 2] > 1e-9]
    W, H = c["w"], c["h"]
    zb = np.full(H * W, np.inf)
    if not len(X):
        return zb.reshape(H, W)
    z = X[:, 2]
    r = int(min(3.0, 0.5 * gap * c["K"][0, 0] / float(np.median(z))))
    x = np.floor(c["K"][0, 0] * X[:, 0] / z + c["K"][0, 2]).astype(np.int64)
    y = np.floor(c["K"][1, 1] * X[:, 1] / z + c["K"][1, 2]).astype(np.int64)
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            xx, yy = x + dx, y + dy
            k = (xx >= 0) & (xx < W) & (yy >= 0) & (yy < H)
            np.minimum.at(zb, yy[k] * W + xx[k], z[k])
    return zb.reshape(H, W)


def main(dense, ply_in, ply_out):
    cams = cameras(dense)
    if len(cams) < 6:
        return "skip", {"why": "too few depth maps", "cameras": len(cams)}
    ply = read_ply(ply_in)
    P = ply["xyz"]
    # (the cameras must be the points' own: points seen from a picture land inside it)
    inside = []
    for k in range(0, ply["n"], max(1, ply["n"] // 3000)):
        for i in views_of(ply, k)[:3]:
            c = cams.get(int(i))
            if c is not None:
                X = c["R"] @ (P[k] - c["C"])
                x, y = c["K"][0, 0] * X[0] / X[2] + c["K"][0, 2], c["K"][1, 1] * X[1] / X[2] + c["K"][1, 2]
                inside.append(X[2] > 0 and 0 <= x < c["w"] and 0 <= y < c["h"])
    if not inside or np.mean(inside) < 0.95:
        return "skip", {"why": "the depth maps' cameras don't fit the points", "inside": round(float(np.mean(inside)), 2) if inside else 0}
    pl = plane_fit(P, cams)
    # (a table the object stands on: most points near the middle on it or above it, and every camera above it)
    if pl is None or pl["share"] < 0.25 or pl["above"] < 0.9 or pl["camsAbove"] < 0.95:
        return "skip", {"why": "no table under the object", **({k: round(pl[k], 2) for k in ("share", "above", "camsAbove")} if pl else {})}
    n, c0, centre, D, tol = pl["n"], pl["c0"], pl["centre"], pl["D"], pl["tol"]
    origin = centre - ((centre - c0) @ n) * n
    u = np.cross(n, [1, 0, 0] if abs(n[0]) < 0.9 else [0, 1, 0])
    u /= np.linalg.norm(u)
    v = np.cross(n, u)
    R1, step = 0.35 * D, D / 600
    k = int(R1 / step)
    iu, iv = np.meshgrid(np.arange(-k, k + 1), np.arange(-k, k + 1))
    keep = np.hypot(iu, iv) * step <= R1
    iu, iv = iu[keep], iv[keep]
    # (also where OpenMVS did find points on the paper: those beside the object, its blurred foot, are cut away so too)
    G = origin + (iu * step)[:, None] * u + (iv * step)[:, None] * v
    ids = sorted(cams)
    # (the object: OpenMVS's own points standing above the paper, as where it stands is told below. A spot one of them
    # stands in front of, by 1% of the spot's distance or more, is hidden from that picture. Not the points lower down,
    # even right under them: there OpenMVS leaves a blur round the object's foot, and spots under it, hidden so, never
    # cut it away (a 38 mm board came out 41.2 mm wide so, against 39.8 mm without them, 2026-12-06))
    hgt = (P - origin) @ n
    obj = P[(hgt > 3 * tol) & (hgt < 0.6 * D)]
    gap = spacing(obj)
    hid = np.zeros((len(ids), len(G)), bool)
    cls = np.zeros((len(ids), len(G)), np.uint8)  # 0 not seen, 1 paper, 2 as grey as a shadow, 3 something else
    shade = np.zeros((len(ids), len(G)), np.float16)  # (its brightness there as a share of the paper's)
    az = np.zeros(len(ids))
    papers = []
    for vi, i in enumerate(ids):
        c = cams[i]
        try:
            with Image.open(c["img"]) as im:
                img = np.asarray(im.convert("RGB"), np.float32)
        except OSError:
            continue
        h, w = img.shape[:2]
        sx, sy = w / c["w"], h / c["h"]
        X = (G - c["C"]) @ c["R"].T
        front = X[:, 2] > 1e-9
        z = np.maximum(X[:, 2], 1e-9)
        x = (c["K"][0, 0] * X[:, 0] / z + c["K"][0, 2]) * sx
        y = (c["K"][1, 1] * X[:, 1] / z + c["K"][1, 2]) * sy
        ray = c["C"] - G
        el = np.degrees(np.arcsin(np.clip((ray @ n) / np.linalg.norm(ray, axis=1), -1, 1)))
        ok = front & (x >= 2) & (y >= 2) & (x < w - 3) & (y < h - 3) & (el > 12)
        if len(obj) and ok.any():
            zb = nearest_depths(c, obj, gap)
            xd = np.clip(np.floor(c["K"][0, 0] * X[:, 0] / z + c["K"][0, 2]).astype(np.int64), 0, c["w"] - 1)
            yd = np.clip(np.floor(c["K"][1, 1] * X[:, 1] / z + c["K"][1, 2]).astype(np.int64), 0, c["h"] - 1)
            hid[vi] = ok & (zb[yd, xd] < 0.99 * z)
        if ok.sum() < 50:
            continue
        rgb = img[y[ok].astype(np.int64), x[ok].astype(np.int64)]
        lum = rgb.sum(1)
        # the paper's brightness across the picture: a plane through what's nearly as bright as the brightest tenth (the
        # paper: a grey object or the table round it is darker), then twice again through what's near the last plane
        # (its light falling off across the picture), as the mat's own builder does with the paper round its square
        A = np.stack([x[ok], y[ok], np.ones(int(ok.sum()))], 1)
        sel = lum > 0.8 * np.percentile(lum, 90)
        for _ in range(3):
            if sel.sum() < 20:
                break
            coef = np.linalg.lstsq(A[sel], lum[sel], rcond=None)[0]
            sel = np.abs(lum - A @ coef) < 0.25 * np.maximum(A @ coef, 1)
        if sel.sum() < 20:
            continue
        expect = np.maximum(30, A @ coef)
        med = np.median(rgb[sel], 0)
        papers.append(med)
        chroma = med[:2] / max(1.0, float(med.sum()))
        ratio = lum / expect
        cr = np.hypot(rgb[:, 0] / np.maximum(lum, 1) - chroma[0], rgb[:, 1] / np.maximum(lum, 1) - chroma[1])
        cls[vi, ok] = np.where((ratio > 0.82) & (cr < 0.05), 1, np.where((ratio > 0.3) & (cr < 0.05), 2, 3)).astype(np.uint8)
        shade[vi, ok] = np.minimum(ratio, 60000)
        d = c["C"] - origin
        az[vi] = np.degrees(np.arctan2(d @ v, d @ u))
    ang = np.abs((az[:, None] - az[None, :] + 180) % 360 - 180)
    a25 = (ang >= 25).astype(np.float32)
    middle = np.hypot(iu, iv) * step <= 0.2 * D
    by_plane = int((cls[:, middle] == 3).sum()) >= int((cls[:, middle] == 2).sum())  # (how the object itself looks: hidden spots too)
    hidden = int((hid & (cls > 0)).sum())
    cls[hid] = 0  # (a spot hidden from a picture: not seen by it, as paper or as a shadow)
    good = np.zeros(cls.shape, bool)
    for s in range(0, len(G), 20000):  # (in pieces: pictures x spots of floats would be large)
        paper = (cls[:, s:s + 20000] == 1).astype(np.float32)
        good[:, s:s + 20000] = (paper > 0) & ((a25 @ paper) >= 2)
    # As grey as a shadow: this picture's spot is the paper in shadow when 3 or more pictures 30 degrees or more round
    # from it (one 60) see it just as dark, and at most half as many of them see it otherwise (bright paper, or another
    # grey: behind the object, pictures from the near side see bright paper there). Only when what stands in the middle
    # mostly isn't as grey as a shadow itself, and not where OpenMVS found the object standing: a grey object looks the
    # same from every side too (the mat's builder carved an unlit grey box away whole so).
    shadows = 0
    if by_plane:
        h = (P - origin) @ n
        up = P[(h > 3 * tol) & (h < 0.6 * D)] - origin
        fu, fv = np.round(up @ u / step).astype(np.int64) + k, np.round(up @ v / step).astype(np.int64) + k
        on = (fu >= 0) & (fu <= 2 * k) & (fv >= 0) & (fv <= 2 * k)
        foot = np.zeros((2 * k + 1, 2 * k + 1), bool)
        foot[fv[on], fu[on]] = True
        for _ in range(2):  # (a step or two round it)
            grown = foot.copy()
            grown[1:] |= foot[:-1]
            grown[:-1] |= foot[1:]
            grown[:, 1:] |= foot[:, :-1]
            grown[:, :-1] |= foot[:, 1:]
            foot = grown
        a30, a60 = ang >= 30, ang >= 60
        for g in np.nonzero(((cls == 2).sum(0) >= 3) & (good.sum(0) < 3) & ~foot[iv + k, iu + k])[0]:
            gi, pi = np.nonzero(cls[:, g] == 2)[0], np.nonzero(cls[:, g] == 1)[0]
            sg = shade[gi, g].astype(np.float32)
            close = np.abs(sg[None, :] - sg[:, None]) <= np.maximum(0.06, 0.12 * sg)[:, None]
            apart = a30[np.ix_(gi, gi)]
            same = (close & apart).sum(1)
            wide = (close & a60[np.ix_(gi, gi)]).any(1)
            otherwise = a30[np.ix_(gi, pi)].sum(1) + (~close & apart).sum(1)
            yes = (same >= 3) & wide & (otherwise * 2 <= same)
            good[gi[yes], g] = True
            shadows += bool(yes.any())
    take = np.nonzero(good.sum(0) >= 3)[0]
    found = {"cameras": len(cams), "densePoints": int(ply["n"]), "planeShare": round(pl["share"], 2), "spots": int(len(G)),
             "paperPoints": int(len(take)), "shadowsToo": by_plane, "shadowSpots": shadows, "hiddenSpots": hidden}
    if len(take) < 50:
        return "skip", {"why": "too little bare paper seen", **found}
    colour = np.median(np.array(papers), 0) if papers else np.array([200.0, 200.0, 200.0])
    # (each new view weighed as OpenMVS usually weighed one)
    w_all = [w for i in range(0, ply["n"], max(1, ply["n"] // 2000)) for w in list_of(ply, "view_weights", i)]
    wmed = float(np.median(w_all)) if w_all else 1.0
    out = bytearray()
    for g in take:
        vis = np.nonzero(good[:, g])[0]
        if len(vis) > MAX_VIEWS:
            vis = vis[np.argsort(az[vis])][np.linspace(0, len(vis) - 1, MAX_VIEWS).round().astype(np.int64)]
        p = G[g]
        vals = {"x": p[0], "y": p[1], "z": p[2], "nx": n[0], "ny": n[1], "nz": n[2], "red": colour[0], "green": colour[1], "blue": colour[2]}
        for pr in ply["fixed"]:
            out += np.array([vals.get(pr[2], 0)], "<" + TYPES[pr[1]]).tobytes()
        vs = [ids[vi] for vi in vis]
        for lp in ply["lists"]:
            out += bytes([len(vs)])
            if lp[3] == "view_indices":
                out += np.array(vs, "<" + TYPES[lp[2]]).tobytes()
            else:
                out += np.full(len(vs), wmed, "<" + TYPES[lp[2]]).tobytes()
    head = ply["head"].replace("element vertex %d\n" % ply["n"], "element vertex %d\n" % (ply["n"] + len(take)), 1)
    tmp = ply_out + ".part"
    with open(tmp, "wb") as f:
        f.write(head.encode("ascii"))
        f.write(ply["data"][ply["end"]:ply["stop"]])
        f.write(bytes(out))
    os.replace(tmp, ply_out)
    return "done", found


if __name__ == "__main__":
    try:
        what, info = main(*sys.argv[1:4])
    except Exception as e:  # (anything odd: the mesh is made as before)
        what, info = "skip", {"why": "%s: %s" % (type(e).__name__, e)}
    print(what, json.dumps(info), flush=True)
