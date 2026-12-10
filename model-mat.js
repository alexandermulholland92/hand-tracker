/**
 * model-mat.js — a 3D model built on any device (phones and the website too: no graphics card or computer needed) from
 * pictures of an object standing on a printed marker mat (the user, 2026-12-01: for Android and the website "Both": a
 * marker mat with the app's own builder, and COLMAP in the browser). The mat's 16 markers (ArUco, js-aruco2) give each
 * picture's camera — where it was, and its focal length from all the pictures — in millimetres, so the model comes out
 * at its real size. The object is what isn't the mat's paper in each picture; the space no picture sees as paper is
 * the object (its "visual hull": hollows that can't be seen round, such as a cup's inside, come out filled), coloured
 * from the pictures facing each part most. Filmed either way: the camera going round, or the mat turned with the
 * object on it (each picture's camera found from the mat, it's the same).
 *
 *   ModelMat.layout()   -> { page, mat, marker, inner, markers: [{ id, x, y }] }   (mm; x, y the top left on the mat)
 *   ModelMat.pdf()      -> Blob: the mat to print (A4, fits Letter), at 100%
 *   await ModelMat.solve(shots, { onProgress })   -> { focal, width, height, views: [{ shot, R, t, error }], skipped }
 *   await ModelMat.build(shots, { onProgress, stopped })   -> { glb, metresPerUnit: 1, source, note, size }
 * The mat's space: metres, its middle the origin, x to the right along the page, y towards its top, z up off the paper.
 */

(function (global) {
  const PAGE = { w: 210, h: 297 };   // A4 (its mat fits Letter, 216 x 279, too)
  const MAT = 180, S = 28, STEP = 38; // the mat's square, a marker's black square and the markers' pitch (mm)
  const LEFT = (PAGE.w - MAT) / 2, TOP = 18; // where the mat is on the page
  const INNER = [S + 8, MAT - S - 8];  // the object's square on the mat (36 to 144 mm: 10.8 cm across)
  const HEIGHT = 0.15;                 // m: the tallest object carved
  const DICT = "ARUCO_MIP_36h12";
  const DETECT_WIDEST = 1280, WORK_WIDEST = 800;

  function layout() {
    const markers = [];
    for (let k = 0; k < 4; k++) markers.push([k * STEP, 0]);
    for (let k = 0; k < 4; k++) markers.push([MAT - S, k * STEP]);
    for (let k = 0; k < 4; k++) markers.push([MAT - S - k * STEP, MAT - S]);
    for (let k = 0; k < 4; k++) markers.push([0, MAT - S - k * STEP]);
    return { page: PAGE, mat: MAT, marker: S, inner: INNER, at: [LEFT, TOP], markers: markers.map(([x, y], id) => ({ id, x, y })) };
  }
  // A point of the mat (mm from its top left) in the mat's space (metres).
  const world = (x, y) => [(x - MAT / 2) / 1000, (MAT / 2 - y) / 1000, 0];
  // Each marker's corners as js-aruco2 gives them (its printed top left, top right, bottom right, bottom left).
  const CORNERS = new Map(layout().markers.map((m) => [m.id, [world(m.x, m.y), world(m.x + S, m.y), world(m.x + S, m.y + S), world(m.x, m.y + S)]]));

  // ----- The mat to print: a PDF of black and white squares and a few words (Helvetica: no font to embed) -----
  function pdf() {
    const pt = 72 / 25.4, f = (v) => v.toFixed(2);
    const dict = new global.AR.Dictionary(DICT);
    const ops = [];
    const rect = (x, y, w, h) => ops.push(`${f(x * pt)} ${f((PAGE.h - y - h) * pt)} ${f(w * pt)} ${f(h * pt)} re f`);
    for (const m of layout().markers) {
      const x0 = LEFT + m.x, y0 = TOP + m.y, c = S / 8, code = dict.codeList[m.id];
      ops.push("0 g");
      rect(x0, y0, S, S);
      ops.push("1 g");
      for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) if (code[y * 6 + x] === "1") rect(x0 + (x + 1) * c, y0 + (y + 1) * c, c, c);
    }
    // the object's square, outlined in light grey
    ops.push("0.75 G 0.4 w", `${f((LEFT + INNER[0]) * pt)} ${f((PAGE.h - TOP - INNER[1]) * pt)} ${f((INNER[1] - INNER[0]) * pt)} ${f((INNER[1] - INNER[0]) * pt)} re S`);
    // a 10 cm line, to check it printed at its size
    const ly = TOP + MAT + 26;
    ops.push("0 g");
    rect(LEFT, ly, 100, 0.5);
    rect(LEFT, ly - 2, 0.5, 4.5);
    rect(LEFT + 99.5, ly - 2, 0.5, 4.5);
    const text = (x, y, size, s) => ops.push(`BT /F1 ${size} Tf ${f(x * pt)} ${f((PAGE.h - y) * pt)} Td (${s.replace(/[\\()]/g, "\\$&")}) Tj ET`);
    text(LEFT, TOP + MAT + 10, 11, "Hand Tracker's marker mat for 3D models");
    text(LEFT, TOP + MAT + 17, 8.5, "Print at 100% (actual size, not fit to page): the line below should be 10 cm long.");
    text(LEFT, TOP + MAT + 35, 8.5, "Stand the object in the middle square (up to 10 cm across, not white). Film it all the way round,");
    text(LEFT, TOP + MAT + 40, 8.5, "keeping the whole mat in each picture, from about 45 degrees above, then lower and higher.");
    text(LEFT, TOP + MAT + 45, 8.5, "Or keep the camera still and turn the mat with the object on it. Keep the mat flat.");
    const content = ops.join("\n");
    const objs = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(PAGE.w * pt)} ${f(PAGE.h * pt)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    let out = "%PDF-1.4\n";
    const offsets = [];
    objs.forEach((o, i) => {
      offsets.push(out.length);
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new Blob([out], { type: "application/pdf" });
  }

  // ----- Small linear algebra -----
  // A symmetric n x n matrix's eigenvalues and eigenvectors (Jacobi's method): { values, vectors (columns, by rows) }.
  function symEig(A, n) {
    const a = Float64Array.from(A), V = new Float64Array(n * n);
    for (let i = 0; i < n; i++) V[i * n + i] = 1;
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0;
      for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p * n + q] ** 2;
      if (off < 1e-24) break;
      for (let p = 0; p < n; p++) {
        for (let q = p + 1; q < n; q++) {
          const apq = a[p * n + q];
          if (Math.abs(apq) < 1e-300) continue;
          const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq);
          const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
          const c = 1 / Math.sqrt(t * t + 1), s = t * c;
          for (let k = 0; k < n; k++) {
            const akp = a[k * n + p], akq = a[k * n + q];
            a[k * n + p] = c * akp - s * akq;
            a[k * n + q] = s * akp + c * akq;
          }
          for (let k = 0; k < n; k++) {
            const apk = a[p * n + k], aqk = a[q * n + k];
            a[p * n + k] = c * apk - s * aqk;
            a[q * n + k] = s * apk + c * aqk;
          }
          for (let k = 0; k < n; k++) {
            const vkp = V[k * n + p], vkq = V[k * n + q];
            V[k * n + p] = c * vkp - s * vkq;
            V[k * n + q] = s * vkp + c * vkq;
          }
        }
      }
    }
    return { values: Array.from({ length: n }, (_, i) => a[i * n + i]), vectors: V };
  }
  // A small linear system (n x n, by rows) solved (Gaussian elimination with pivoting), or null.
  function linsolve(A, b, n) {
    const M = Float64Array.from(A), x = Float64Array.from(b);
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r * n + c]) > Math.abs(M[piv * n + c])) piv = r;
      if (Math.abs(M[piv * n + c]) < 1e-14) return null;
      if (piv !== c) {
        for (let k = 0; k < n; k++) [M[c * n + k], M[piv * n + k]] = [M[piv * n + k], M[c * n + k]];
        [x[c], x[piv]] = [x[piv], x[c]];
      }
      for (let r = c + 1; r < n; r++) {
        const fct = M[r * n + c] / M[c * n + c];
        if (!fct) continue;
        for (let k = c; k < n; k++) M[r * n + k] -= fct * M[c * n + k];
        x[r] -= fct * x[c];
      }
    }
    for (let r = n - 1; r >= 0; r--) {
      let s = x[r];
      for (let k = r + 1; k < n; k++) s -= M[r * n + k] * x[k];
      x[r] = s / M[r * n + r];
    }
    return x;
  }
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm3 = (a) => Math.hypot(a[0], a[1], a[2]);
  function rodrigues(w) {
    const th = norm3(w);
    if (th < 1e-14) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    const [x, y, z] = w.map((v) => v / th), c = Math.cos(th), s = Math.sin(th), C = 1 - c;
    return [c + x * x * C, x * y * C - z * s, x * z * C + y * s, y * x * C + z * s, c + y * y * C, y * z * C - x * s, z * x * C - y * s, z * y * C + x * s, c + z * z * C];
  }
  const mul3 = (A, B) => {
    const C = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[3 * i + j] = A[3 * i] * B[j] + A[3 * i + 1] * B[3 + j] + A[3 * i + 2] * B[6 + j];
    return C;
  };

  // The homography from the mat's plane (x, y) to the picture (u, v): 4 or more points (normalised DLT).
  function homography(src, dst) {
    const prep = (pts) => {
      const n = pts.length;
      const mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
      const d = pts.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / n || 1;
      const k = Math.SQRT2 / d;
      return { k, mx, my, pts: pts.map((p) => [(p[0] - mx) * k, (p[1] - my) * k]) };
    };
    const a = prep(src), b = prep(dst);
    const AtA = new Float64Array(81);
    const row = new Float64Array(9);
    for (let i = 0; i < src.length; i++) {
      const [x, y] = a.pts[i], [u, v] = b.pts[i];
      for (const r of [[-x, -y, -1, 0, 0, 0, u * x, u * y, u], [0, 0, 0, -x, -y, -1, v * x, v * y, v]]) {
        row.set(r);
        for (let p = 0; p < 9; p++) for (let q = 0; q < 9; q++) AtA[p * 9 + q] += row[p] * row[q];
      }
    }
    const { values, vectors } = symEig(AtA, 9);
    let k = 0;
    for (let i = 1; i < 9; i++) if (values[i] < values[k]) k = i;
    const h = Array.from({ length: 9 }, (_, i) => vectors[i * 9 + k]);
    // H = Tb^-1 Hn Ta
    const Ta = [a.k, 0, -a.k * a.mx, 0, a.k, -a.k * a.my, 0, 0, 1];
    const TbInv = [1 / b.k, 0, b.mx, 0, 1 / b.k, b.my, 0, 0, 1];
    return mul3(mul3(TbInv, h), Ta);
  }

  // The camera's focal length from the homographies of pictures taken at an angle to the mat (Zhang's two constraints
  // each, the picture's middle its optical centre, square pixels), or null.
  function focalFrom(Hs, cx, cy) {
    let ab = 0, aa = 0;
    for (const one of Hs) {
      // (a picture's own centre and size, { H, cx, cy, k }: its focal length k times the first's)
      const H = one.H || one, ox = one.H ? one.cx : cx, oy = one.H ? one.cy : cy, k = one.H ? one.k || 1 : 1;
      const P = mul3([1 / k, 0, -ox / k, 0, 1 / k, -oy / k, 0, 0, 1], H);
      const [h11, h12, , h21, h22, , h31, h32] = P;
      const eqs = [[h11 * h12 + h21 * h22, -h31 * h32], [h11 * h11 + h21 * h21 - h12 * h12 - h22 * h22, h32 * h32 - h31 * h31]];
      for (const [a, b] of eqs) (ab += a * b), (aa += a * a);
    }
    const w = aa ? ab / aa : 0;
    return w > 0 ? 1 / Math.sqrt(w) : null;
  }

  // A picture's camera (R, t: the mat's points into the camera's space; x right, y down, z ahead) from its homography,
  // then fitted to its corners (Gauss-Newton on the distances in the picture). -> { R, t, error (px, root mean square) }
  function pose(H, pts3, pts2, f, cx, cy) {
    const P = mul3([1 / f, 0, -cx / f, 0, 1 / f, -cy / f, 0, 0, 1], H);
    let m1 = [P[0], P[3], P[6]], m2 = [P[1], P[4], P[7]], m3 = [P[2], P[5], P[8]];
    const lam = 2 / (norm3(m1) + norm3(m2));
    let r1 = m1.map((v) => v * lam), r2 = m2.map((v) => v * lam), t = m3.map((v) => v * lam);
    if (t[2] < 0) (r1 = r1.map((v) => -v)), (r2 = r2.map((v) => -v)), (t = t.map((v) => -v));
    const n1 = norm3(r1);
    r1 = r1.map((v) => v / n1);
    const d = r1[0] * r2[0] + r1[1] * r2[1] + r1[2] * r2[2];
    r2 = [r2[0] - d * r1[0], r2[1] - d * r1[1], r2[2] - d * r1[2]];
    const n2 = norm3(r2);
    r2 = r2.map((v) => v / n2);
    const r3 = cross(r1, r2);
    let R = [r1[0], r2[0], r3[0], r1[1], r2[1], r3[1], r1[2], r2[2], r3[2]];
    let err = Infinity;
    for (let it = 0; it < 12; it++) {
      const JtJ = new Float64Array(36), Jtr = new Float64Array(6);
      let sum = 0;
      for (let k = 0; k < pts3.length; k++) {
        const X = pts3[k];
        const q = [R[0] * X[0] + R[1] * X[1] + R[2] * X[2], R[3] * X[0] + R[4] * X[1] + R[5] * X[2], R[6] * X[0] + R[7] * X[1] + R[8] * X[2]];
        const c = [q[0] + t[0], q[1] + t[1], q[2] + t[2]];
        if (c[2] <= 1e-6) continue;
        const u = (f * c[0]) / c[2] + cx, v = (f * c[1]) / c[2] + cy;
        const ru = u - pts2[k][0], rv = v - pts2[k][1];
        sum += ru * ru + rv * rv;
        // d(u, v)/d(the camera's point), and that by a small turn (left: -[q]x) and move
        const du = [f / c[2], 0, (-f * c[0]) / (c[2] * c[2])], dv = [0, f / c[2], (-f * c[1]) / (c[2] * c[2])];
        const S = [[0, q[2], -q[1]], [-q[2], 0, q[0]], [q[1], -q[0], 0]]; // -[q]x
        for (const [dd, r] of [[du, ru], [dv, rv]]) {
          const J = [0, 0, 0, dd[0], dd[1], dd[2]];
          for (let a = 0; a < 3; a++) J[a] = dd[0] * S[0][a] + dd[1] * S[1][a] + dd[2] * S[2][a];
          for (let p = 0; p < 6; p++) {
            Jtr[p] += J[p] * r;
            for (let q2 = 0; q2 < 6; q2++) JtJ[p * 6 + q2] += J[p] * J[q2];
          }
        }
      }
      err = Math.sqrt(sum / Math.max(1, pts3.length));
      for (let p = 0; p < 6; p++) JtJ[p * 6 + p] *= 1.0001;
      const x = linsolve(JtJ, Jtr.map((v) => -v), 6);
      if (!x) break;
      R = mul3(rodrigues([x[0], x[1], x[2]]), R);
      t = [t[0] + x[3], t[1] + x[4], t[2] + x[5]];
      if (Math.hypot(...x) < 1e-9) break;
    }
    return { R, t, error: err };
  }

  // ----- A picture: decoded at most w across -----
  async function decode(blob, widest) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, widest / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * k);
    c.height = Math.round(bmp.height * k);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const out = { w: c.width, h: c.height, scale: k, fullW: bmp.width, fullH: bmp.height, data: g.getImageData(0, 0, c.width, c.height).data };
    if (bmp.close) bmp.close();
    return out;
  }

  // Each picture's camera from the mat's markers; the focal length shared (its estimate from the pictures at an angle,
  // then the one their corners fit best, by golden-section search). In the pictures' own pixels.
  async function solve(shots, { onProgress = () => {} } = {}) {
    if (!global.AR || !global.CV) throw new Error("The marker reader (js-aruco2) isn't on this page.");
    const detector = new global.AR.Detector({ dictionaryName: DICT });
    const found = [];
    for (const [i, shot] of shots.entries()) {
      const img = await decode(shot.blob, DETECT_WIDEST);
      const markers = detector.detect({ width: img.w, height: img.h, data: img.data }).filter((m) => CORNERS.has(m.id));
      const pts3 = [], pts2 = [];
      for (const m of markers) {
        const corners = CORNERS.get(m.id);
        m.corners.forEach((c, k) => {
          pts3.push(corners[k]);
          pts2.push([(c.x + 0.5) / img.scale - 0.5, (c.y + 0.5) / img.scale - 0.5]);
        });
      }
      if (markers.length >= 2) found.push({ shot, w: img.fullW, h: img.fullH, pts3, pts2, H: homography(pts3.map((p) => [p[0], p[1]]), pts2), markers: markers.length });
      onProgress({ stage: "markers", progress: (i + 1) / shots.length, message: `Finding the mat's markers: ${i + 1} of ${shots.length}` });
      await new Promise((r) => setTimeout(r, 0));
    }
    if (found.length < 6) throw new Error(`Only ${found.length} of the ${shots.length} pictures show the mat's markers (2 or more each): keep the whole mat in each picture, and print it at 100%.`);
    // The pictures of one camera: the most of one shape, upright and on its side together (a phone turned: the same
    // camera, its picture turned), any size of that shape (its focal length in pixels in proportion). Only the first
    // picture's size was taken (the user, 2026-12-04, 76 pictures: "Only 2 pictures showed the mat clearly enough":
    // the first ones another size, the rest were left out).
    const shape = (v) => (Math.max(v.w, v.h) / Math.min(v.w, v.h)).toFixed(2);
    const shapes = new Map();
    for (const v of found) shapes.set(shape(v), (shapes.get(shape(v)) || 0) + 1);
    const main = [...shapes.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const same = found.filter((v) => shape(v) === main);
    const big = same.reduce((m, v) => (Math.max(v.w, v.h) > Math.max(m.w, m.h) ? v : m), same[0]);
    const W = big.w, H = big.h, longest = Math.max(W, H);
    for (const v of same) (v.k = Math.max(v.w, v.h) / longest), (v.cx = v.w / 2 - 0.5), (v.cy = v.h / 2 - 0.5);
    const cx = W / 2 - 0.5, cy = H / 2 - 0.5;
    const total = (f) => same.reduce((s, v) => s + Math.min(25, pose(v.H, v.pts3, v.pts2, f * v.k, v.cx, v.cy).error / v.k) ** 2, 0);
    const guess = focalFrom(same.map((v) => ({ H: v.H, cx: v.cx, cy: v.cy, k: v.k })));
    let lo = guess ? guess * 0.7 : 0.4 * longest, hi = guess ? guess * 1.4 : 2.5 * longest;
    const g = (Math.sqrt(5) - 1) / 2;
    let a = hi - g * (hi - lo), b = lo + g * (hi - lo), fa = total(a), fb = total(b);
    for (let it = 0; it < 30; it++) {
      if (fa < fb) (hi = b), (b = a), (fb = fa), (a = hi - g * (hi - lo)), (fa = total(a));
      else (lo = a), (a = b), (fa = fb), (b = lo + g * (hi - lo)), (fb = total(b));
    }
    const focal = (lo + hi) / 2;
    // Each picture kept when its markers' corners fit within 3 pixels as they were found (at most 1280 across), or
    // within 2.5 times what most pictures do: a mat that isn't quite flat (paper on a bed, say) puts every picture's
    // corners a little off, and only a third of a sagging mat's pictures were kept (up to 12)
    const fits = same.map((v) => ({ v, p: pose(v.H, v.pts3, v.pts2, focal * v.k, v.cx, v.cy), px: Math.max(1, (Math.max(v.w, v.h)) / DETECT_WIDEST) }));
    const rel = fits.filter((x) => x.p.t[2] > 0).map((x) => x.p.error / x.px).sort((a, b) => a - b);
    const usual = rel.length ? rel[rel.length >> 1] : 0, limit = Math.min(12, Math.max(3, 2.5 * usual));
    const views = [];
    for (const { v, p, px } of fits) {
      if (p.error <= limit * px && p.t[2] > 0) views.push({ shot: v.shot, R: p.R, t: p.t, error: p.error, markers: v.markers, focal: focal * v.k, cx: v.cx, cy: v.cy });
    }
    return { focal, cx, cy, width: W, height: H, views, skipped: shots.length - views.length, bent: usual > 2, otherShape: found.length - same.length };
  }

  // ----- Where each picture shows paper -----
  // What the mat looks like where it's printed (mm from its top left): 1 white paper, 0 black, -1 near an edge
  // (a cell's, a marker's or the mat's: not judged, as a camera's small error could put it either side).
  let codes = null;
  function matColour(x, y) {
    const near = 1.0;
    if (x < near || y < near || x > MAT - near || y > MAT - near) return -1;
    if (!codes) codes = new global.AR.Dictionary(DICT).codeList;
    for (const m of layout().markers) {
      const dx = x - m.x, dy = y - m.y;
      if (dx < -near || dy < -near || dx > S + near || dy > S + near) continue;
      const c = S / 8, i = Math.floor(dx / c), j = Math.floor(dy / c);
      const fx = dx - i * c, fy = dy - j * c;
      if (dx < near || dy < near || dx > S - near || dy > S - near || fx < near || fy < near || fx > c - near || fy > c - near) return -1;
      if (i <= 0 || j <= 0 || i >= 7 || j >= 7) return 0;
      return codes[m.id][(j - 1) * 6 + (i - 1)] === "1" ? 1 : 0;
    }
    return 1;
  }

  // A picture's mask at its working size: 0 paper (the mat's white, seen bare: its middle square, and the white round
  // and in its markers), 1 not paper where it should be (the object in front of it), 255 not known (off the mat, or
  // its markers' black, which a dark object in front of it would look like). The paper's colour from a band round
  // the square's edge (its brightness fitted as a slope across the picture: light falls off), shadows on it (darker,
  // the same colour) still paper.
  function maskOf(img, view, cam) {
    const k = img.scale, f = view.focal * k, cx = (view.cx + 0.5) * k - 0.5, cy = (view.cy + 0.5) * k - 0.5;
    const { R, t } = view;
    const project = (X) => {
      const c = [R[0] * X[0] + R[1] * X[1] + R[2] * X[2] + t[0], R[3] * X[0] + R[4] * X[1] + R[5] * X[2] + t[1], R[6] * X[0] + R[7] * X[1] + R[8] * X[2] + t[2]];
      return [(f * c[0]) / c[2] + cx, (f * c[1]) / c[2] + cy];
    };
    // the mat's plane to the picture, and back: each pixel's place on the mat
    const Hm = homography([[0, 0], [1, 0], [1, 1], [0, 1]].map(([a, b]) => [a, b]), [world(0, 0), world(MAT, 0), world(MAT, MAT), world(0, MAT)].map(project));
    // (Hm maps the unit square to the mat's corners in the picture; its inverse gives a pixel's place, 0-1, on the mat)
    const inv = invert3(Hm);
    const { w, h, data } = img;
    const mask = new Uint8Array(w * h).fill(255);
    // (pixels past the mat's horizon map back to its plane behind the camera: the other sign)
    const middle = project(world(MAT / 2, MAT / 2)), side = Math.sign(inv[6] * middle[0] + inv[7] * middle[1] + inv[8]);
    const lo = INNER[0] / MAT, hi = INNER[1] / MAT, band = 8 / MAT;
    const samples = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = inv[6] * x + inv[7] * y + inv[8];
        if (Math.sign(d) !== side) continue;
        const u = (inv[0] * x + inv[1] * y + inv[2]) / d, v = (inv[3] * x + inv[4] * y + inv[5]) / d;
        const i = y * w + x;
        if (u < 0 || u > 1 || v < 0 || v > 1) continue;
        if (u < lo || u > hi || v < lo || v > hi) {
          // (the mat round the square: its white parts judged as its paper is)
          if (matColour(u * MAT, v * MAT) === 1) mask[i] = 2;
          continue;
        }
        mask[i] = 0;
        if (u < lo + band || u > hi - band || v < lo + band || v > hi - band) samples.push(i);
      }
    }
    if (samples.length < 50) return { mask: mask.fill(255), white: null };
    // the paper's colour: its middle colour, and its brightness as a plane across the picture (fitted, then again
    // without what's far off it: the object where it reaches the band)
    const med = [0, 1, 2].map((c) => {
      const vals = samples.map((i) => data[4 * i + c]).sort((a, b) => a - b);
      return vals[vals.length >> 1] || 1;
    });
    const lum = (i) => data[4 * i] + data[4 * i + 1] + data[4 * i + 2];
    let plane = [0, 0, med[0] + med[1] + med[2]];
    for (let round = 0; round < 2; round++) {
      const A = new Float64Array(9), b = new Float64Array(3);
      for (const i of samples) {
        const x = i % w, y = (i - x) / w, l = lum(i);
        if (round && Math.abs(l - (plane[0] * x + plane[1] * y + plane[2])) > 0.25 * plane[2]) continue;
        const r = [x, y, 1];
        for (let p = 0; p < 3; p++) {
          b[p] += r[p] * l;
          for (let q = 0; q < 3; q++) A[p * 3 + q] += r[p] * r[q];
        }
      }
      plane = linsolve(A, b, 3) || plane;
    }
    const chroma = [med[0] / (med[0] + med[1] + med[2]), med[1] / (med[0] + med[1] + med[2])];
    for (let i = 0; i < w * h; i++) {
      if (mask[i] !== 0 && mask[i] !== 2) continue;
      const x = i % w, y = (i - x) / w, l = lum(i), expect = Math.max(30, plane[0] * x + plane[1] * y + plane[2]);
      const ratio = l / expect;
      const cr = l > 0 ? Math.hypot(data[4 * i] / l - chroma[0], data[4 * i + 1] / l - chroma[1]) : 1;
      // paper: as bright as it should be; darker but its colour, 4: a shadow, or a grey or black object (which looks
      // the same: shadowsToo tells them apart, by other pictures); else the object
      mask[i] = ratio > 0.82 && cr < 0.05 ? 0 : ratio > 0.3 && cr < 0.05 ? 4 : 1;
    }
    return { mask: tidy(mask.map((m) => (m === 4 ? 0 : m)), w, h), raw: mask, white: med, light: plane };
  }

  // A picture's mask made tidy: lone pixels made like their neighbours (a 3 x 3 majority), and the object's edge
  // pixels, half paper half object, made paper (the outline a pixel in, as it really is).
  function tidy(mask, w, h) {
    const out = mask.slice();
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (mask[i] === 255) continue;
        let ones = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const m = mask[i + dy * w + dx];
          if (m !== 255) (n += 1), (ones += m);
        }
        out[i] = ones * 2 > n ? 1 : 0;
      }
    }
    const edge = out.slice();
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (out[i] === 1 && (out[i - 1] === 0 || out[i + 1] === 0 || out[i - w] === 0 || out[i + w] === 0)) edge[i] = 0;
      }
    }
    return edge;
  }

  // A shine on the object (the user, 2026-12-04, an IR camera board, 3.8 cm square, black, glossy, a lens on it: "What
  // is this blob supposed to be"): its board and lens, white where they mirror the light, look just like the paper, so
  // the pictures from above carved them away. Bare paper on the object's square is bare paper from other sides too:
  // each picture's paper there is kept if 2 or more pictures taken well round from it (25 degrees or more) see bright
  // paper where its line of sight meets the mat; else (the spot hidden under the object) it's not known.
  function shineToo(views, cam) {
    const H = views.map((v) => planeToPicture(v, cam)), Hinv = H.map(invert3), inner = (INNER[1] - INNER[0]) / 2000;
    const dir = views.map((v) => [v.R[6], v.R[7], v.R[8]]);
    const out = views.map((v, a) => {
      const raw = v.raw;
      if (!raw) return null;
      const others = [];
      for (const [b, o] of views.entries()) {
        if (b === a || !o.raw) continue;
        const c = dir[a][0] * dir[b][0] + dir[a][1] * dir[b][1] + dir[a][2] * dir[b][2];
        if (c <= Math.cos((25 * Math.PI) / 180)) others.push(b);
      }
      const step = Math.max(1, Math.floor(others.length / 12)), pick = others.filter((_, n) => n % step === 0);
      const { w, h } = v.img, inv = Hinv[a], hidden = [];
      for (let i = 0; i < w * h; i++) {
        if (raw[i] !== 0) continue;
        const x = i % w, y = (i - x) / w, pz = inv[6] * x + inv[7] * y + inv[8];
        if (!(pz > 0)) continue;
        const X = (inv[0] * x + inv[1] * y + inv[2]) / pz, Y = (inv[3] * x + inv[4] * y + inv[5]) / pz;
        if (Math.abs(X) > inner || Math.abs(Y) > inner) continue;
        let bare = 0, looked = 0;
        for (const b of pick) {
          const Hb = H[b], qz = Hb[6] * X + Hb[7] * Y + Hb[8];
          if (!(qz > 0)) continue;
          const o = views[b].img, u = Math.round((Hb[0] * X + Hb[1] * Y + Hb[2]) / qz), vv = Math.round((Hb[3] * X + Hb[4] * Y + Hb[5]) / qz);
          if (u < 0 || vv < 0 || u >= o.w || vv >= o.h) continue;
          looked++;
          if (views[b].raw[vv * o.w + u] === 0 && ++bare >= 2) break;
        }
        // (only where 2 or more other pictures show that spot: pictures all from one side can't tell, and their paper
        // stays paper)
        if (bare < 2 && looked >= 2) hidden.push(i);
      }
      return hidden;
    });
    for (const [a, v] of views.entries()) if (out[a]) for (const i of out[a]) v.raw[i] = 255;
  }

  // A shadow or a grey object (the user, 2026-12-04: a grey box came out paper, carved away, as dark as a shadow and
  // as colourless): a shadow lies on the paper, so other pictures see that spot of the paper darker too (or the
  // object in front of it); in front of a grey object, the paper behind it is seen bare and bright by other pictures.
  // Each such pixel: the object if 2 or more pictures see bright paper where its line of sight meets the paper, else
  // not known (a shadow, or the object's lower part, whose line of sight meets the paper under it, which no picture
  // sees: taken for a shadow, a grey box's lower half was carved away); the space above a shadow is carved by the
  // pictures that see past it. Then each picture's mask made tidy.
  // A shadow lies on the paper, so it is the same spot of the paper, just as dark, from every side; an object in front
  // of the paper isn't (the user, 2026-12-05, a camera board under a lamp: "Why did my model come out like a blob
  // again?": its shadow, not known, was kept, a flap round its foot, 4.4 x 4.6 cm for a board 3.8 cm square). So such a
  // pixel is the paper (its space carved) when 3 or more pictures taken well round from it (30 degrees or more, one
  // of them 60 or more) see that spot of the paper as dark as it does, and at most half as many see it otherwise.
  // Only when the object mostly isn't as grey as a shadow itself: a plain grey object looks the same from every side
  // too, so where its line of sight meets the paper under it, every picture sees the same grey (an unlit grey box was
  // carved away whole); its shadows stay not known, as before.
  function shadowsToo(views, cam) {
    const H = views.map((v) => planeToPicture(v, cam)), Hinv = H.map(invert3);
    const inner = (INNER[1] - INNER[0]) / 2000;
    let dark = 0, grey = 0; // (what stands on the object's square: dark or colourful, 1; as grey as a shadow, 4)
    for (const [a, v] of views.entries()) {
      if (!v.raw) continue;
      const { w, h } = v.img, inv = Hinv[a], raw = v.raw;
      for (let y = 0; y < h; y += 2) {
        for (let x = 0; x < w; x += 2) {
          const r = raw[y * w + x];
          if (r !== 1 && r !== 4) continue;
          const pz = inv[6] * x + inv[7] * y + inv[8];
          if (!(pz > 0) || Math.abs((inv[0] * x + inv[1] * y + inv[2]) / pz) > inner || Math.abs((inv[3] * x + inv[4] * y + inv[5]) / pz) > inner) continue;
          if (r === 1) dark++;
          else grey++;
        }
      }
    }
    const byPlane = dark >= grey;
    const dir = views.map((v) => [v.R[6], v.R[7], v.R[8]]);
    const cos = (a, b) => dir[a][0] * dir[b][0] + dir[a][1] * dir[b][1] + dir[a][2] * dir[b][2];
    // a pixel's brightness as a share of the paper's there (its light falling off across the picture)
    const shade = (v, i) => {
      const { w, data } = v.img, x = i % w, y = (i - x) / w, L = v.light;
      return (data[4 * i] + data[4 * i + 1] + data[4 * i + 2]) / Math.max(30, L[0] * x + L[1] * y + L[2]);
    };
    for (const [a, v] of views.entries()) {
      const { w, h } = v.img, raw = v.raw;
      if (!raw) continue;
      const step = Math.max(1, Math.floor(views.length / 12)), others = [];
      for (let b = (a + 1) % views.length, n = 0; n < views.length - 1; b = (b + 1) % views.length, n++) if (n % step === 0 && b !== a && views[b].raw) others.push(b);
      const round = views.map((_, b) => b).filter((b) => b !== a && views[b].raw && views[b].light && cos(a, b) <= Math.cos(Math.PI / 6));
      const pace = Math.max(1, Math.floor(round.length / 16)), apart = round.filter((_, n) => n % pace === 0);
      const inv = Hinv[a], out = raw.slice();
      for (let i = 0; i < w * h; i++) {
        if (raw[i] !== 4) continue;
        const x = i % w, y = (i - x) / w, pz = inv[6] * x + inv[7] * y + inv[8];
        if (!(pz > 0)) continue;
        const X = (inv[0] * x + inv[1] * y + inv[2]) / pz, Y = (inv[3] * x + inv[4] * y + inv[5]) / pz;
        const spot = (b) => {
          const Hb = H[b], qz = Hb[6] * X + Hb[7] * Y + Hb[8];
          if (!(qz > 0)) return -1;
          const o = views[b].img, u = Math.round((Hb[0] * X + Hb[1] * Y + Hb[2]) / qz), vv = Math.round((Hb[3] * X + Hb[4] * Y + Hb[5]) / qz);
          return u >= 0 && vv >= 0 && u < o.w && vv < o.h ? vv * o.w + u : -1;
        };
        let bright = 0;
        for (const b of others) {
          const j = spot(b);
          if (j >= 0 && views[b].raw[j] === 0 && ++bright >= 2) break;
        }
        if (bright >= 2) {
          out[i] = 1;
          continue;
        }
        let same = 0, otherwise = 0, wide = false;
        if (byPlane && v.light) {
          const s = shade(v, i), tol = Math.max(0.06, 0.12 * s);
          for (const b of apart) {
            const j = spot(b);
            if (j < 0) continue;
            const rb = views[b].raw[j];
            if (rb === 0) otherwise++;
            else if (rb === 4) {
              if (Math.abs(shade(views[b], j) - s) <= tol) {
                same++;
                if (cos(a, b) <= 0.5) wide = true;
              } else otherwise++;
            }
          }
        }
        out[i] = same >= 3 && wide && otherwise * 2 <= same ? 0 : 255;
      }
      v.mask = tidy(out, w, h);
    }
  }

  // The mat's plane (the table it lies on, x and y in metres) to a picture's pixels (its working size): H = K [r1 r2 t].
  function planeToPicture(view, cam) {
    const s = view.img.scale, f = view.focal * s, cx = (view.cx + 0.5) * s - 0.5, cy = (view.cy + 0.5) * s - 0.5, R = view.R, t = view.t;
    return [f * R[0] + cx * R[6], f * R[1] + cx * R[7], f * t[0] + cx * t[2], f * R[3] + cy * R[6], f * R[4] + cy * R[7], f * t[1] + cy * t[2], R[6], R[7], t[2]];
  }

  // What else each picture shows of the table the mat lies on (and the mat's markers): a pixel outside the paper's
  // square whose point of the table looks the same (each picture's white made equal) in three or more pictures taken
  // well round from it, all of them, is the table, nothing standing on it: empty (0), as paper is. Without this, only
  // the paper's square says where the object isn't, and a roof of space above the object is never carved.
  function tableToo(views, cam) {
    const H = views.map((v) => planeToPicture(v, cam)), Hinv = H.map(invert3);
    const dir = views.map((v) => [v.R[6], v.R[7], v.R[8]]); // (each camera's forward, in the mat's space)
    const inner = (INNER[1] - INNER[0]) / 2000;
    for (const [a, v] of views.entries()) {
      if (!v.white) continue;
      // the pictures to compare with: well round from it (their views 35 to 75 degrees apart: one close by sees the same
      // flat side of the object where this one does), the nearest 50 first
      const others = views.map((o, b) => ({ b, ang: (Math.acos(Math.max(-1, Math.min(1, dir[a][0] * dir[b][0] + dir[a][1] * dir[b][1] + dir[a][2] * dir[b][2]))) * 180) / Math.PI }))
        .filter((o) => o.b !== a && views[o.b].white && o.ang >= 35 && o.ang <= 75).sort((x, y) => Math.abs(x.ang - 50) - Math.abs(y.ang - 50)).slice(0, 4).map((o) => o.b);
      if (others.length < 3) continue;
      const { w, h, data } = v.img, mask = v.mask, inv = Hinv[a], wa = v.white;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (mask[i] !== 255) continue; // (the paper's square: its own colour says)
          const pz = inv[6] * x + inv[7] * y + inv[8];
          if (!(pz > 0)) continue; // (past the table's horizon)
          const X = (inv[0] * x + inv[1] * y + inv[2]) / pz, Y = (inv[3] * x + inv[4] * y + inv[5]) / pz;
          if (Math.abs(X) > 0.6 || Math.abs(Y) > 0.6) continue;
          // (not where the object stands, the paper's square: under a plain grey object, whose line of sight meets the
          // paper under it, every picture sees the same grey there, as flat paper would look)
          if (Math.abs(X) <= inner && Math.abs(Y) <= inner) continue;
          let same = 0, looked = 0;
          for (const b of others) {
            const Hb = H[b], qz = Hb[6] * X + Hb[7] * Y + Hb[8];
            if (!(qz > 0)) continue;
            const u = Math.round((Hb[0] * X + Hb[1] * Y + Hb[2]) / qz), vv = Math.round((Hb[3] * X + Hb[4] * Y + Hb[5]) / qz);
            const o = views[b].img;
            if (u < 0 || vv < 0 || u >= o.w || vv >= o.h) continue;
            looked++;
            const q = 4 * (vv * o.w + u), wb = views[b].white;
            const diff = Math.abs(data[4 * i] / wa[0] - o.data[q] / wb[0]) + Math.abs(data[4 * i + 1] / wa[1] - o.data[q + 1] / wb[1]) + Math.abs(data[4 * i + 2] / wa[2] - o.data[q + 2] / wb[2]);
            if (diff < 0.15) same++;
          }
          if (looked >= 3 && same === looked) mask[i] = 0;
        }
      }
    }
  }
  // What each picture shows past the paper, judged by its colour (the user, 2026-12-04: "the mat isn't helping for the
  // 3d builder, I'm just getting oblong and indistinguishable shapes"): only the paper said where the object isn't, so
  // the space above and round its top, seen against the table and the room in most pictures, stayed (a slab up to the
  // 15 cm roof). The background's colours: what's outside the space carved (it can't be the object) and the paper; the
  // object's: what stands in front of the paper. A pixel off the mat, in front of the space carved, then: 3 (empty by
  // its colour: counted less surely than paper) if it's far likelier the background's and a colour that picture's
  // background has plenty of (a part of the object never seen in front of the paper, its colour not known as the
  // object's, isn't taken for the background: a red head seen only from low down, with something red in the room), 1
  // if far likelier the object's.
  function colourToo(views, cam) {
    const ob = new Float64Array(4096), bgs = views.map(() => new Float64Array(4096));
    const bin = (d, q) => ((d[q] >> 4) << 8) | ((d[q + 1] >> 4) << 4) | (d[q + 2] >> 4);
    const half = (INNER[1] - INNER[0]) / 2000, edge = MAT / 2000;
    const box = [];
    for (const x of [-half, half]) for (const y of [-half, half]) for (const z of [0, HEIGHT]) box.push([x, y, z]);
    const looks = views.map((v) => {
      const s = v.img.scale, f = v.focal * s, cx = (v.cx + 0.5) * s - 0.5, cy = (v.cy + 0.5) * s - 0.5, R = v.R, t = v.t;
      const pts = box.map((X) => {
        const c = [R[0] * X[0] + R[1] * X[1] + R[2] * X[2] + t[0], R[3] * X[0] + R[4] * X[1] + R[5] * X[2] + t[1], R[6] * X[0] + R[7] * X[1] + R[8] * X[2] + t[2]];
        return [(f * c[0]) / c[2] + cx, (f * c[1]) / c[2] + cy];
      });
      // (the box's outline in the picture: its corners' convex hull)
      pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      const turn = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const lower = [], upper = [];
      for (const p of pts) {
        while (lower.length >= 2 && turn(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
        lower.push(p);
      }
      for (const p of pts.slice().reverse()) {
        while (upper.length >= 2 && turn(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
        upper.push(p);
      }
      const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
      const inside = (x, y) => {
        for (let k = 0; k < hull.length; k++) {
          const a = hull[k], b = hull[(k + 1) % hull.length];
          if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) < 0) return false;
        }
        return true;
      };
      const ys = hull.map((p) => p[1]), xs = hull.map((p) => p[0]);
      return { inside, x0: Math.floor(Math.min(...xs)), x1: Math.ceil(Math.max(...xs)), y0: Math.floor(Math.min(...ys)), y1: Math.ceil(Math.max(...ys)), Hinv: invert3(planeToPicture(v, cam)) };
    });
    const within = (L, x, y) => x >= L.x0 && x <= L.x1 && y >= L.y0 && y <= L.y1 && L.inside(x, y);
    for (const [a, v] of views.entries()) {
      const { w, h, data } = v.img, mask = v.mask, L = looks[a];
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x, m = mask[i];
          if (m === 1) ob[bin(data, 4 * i)] += 1;
          else if (m === 0 || !within(L, x, y)) bgs[a][bin(data, 4 * i)] += 1;
        }
      }
    }
    const no = ob.reduce((s, c) => s + c, 0) || 1;
    if (no < 200) return; // (too little of the object seen in front of the paper to know its colours)
    for (const [a, v] of views.entries()) {
      const { w, h, data } = v.img, mask = v.mask, L = looks[a], inv = L.Hinv, bg = bgs[a], nb = bg.reduce((s, c) => s + c, 0) || 1;
      for (let y = Math.max(0, L.y0); y <= Math.min(h - 1, L.y1); y++) {
        for (let x = Math.max(0, L.x0); x <= Math.min(w - 1, L.x1); x++) {
          const i = y * w + x;
          if (mask[i] !== 255 || !L.inside(x, y)) continue;
          // (not on the mat: its markers' black, which a dark object looks like, stays not known)
          const pz = inv[6] * x + inv[7] * y + inv[8];
          if (pz > 0 && Math.abs((inv[0] * x + inv[1] * y + inv[2]) / pz) <= edge && Math.abs((inv[3] * x + inv[4] * y + inv[5]) / pz) <= edge) continue;
          const b = bin(data, 4 * i), pb = (bg[b] + 0.5) / nb, po = (ob[b] + 0.5) / no;
          if (po * 4 < pb && pb > 0.002) mask[i] = 3;
          else if (pb * 4 < po) mask[i] = 1;
        }
      }
    }
  }

  function invert3(M) {
    const [a, b, c, d, e, f, g, h, i] = M;
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
  }

  // ----- The object carved, coloured and made a mesh -----
  async function build(shots, { onProgress = () => {}, stopped = () => false, cameras = null } = {}) {
    const halt = () => {
      if (stopped()) throw new Error("Stopped.");
    };
    if (!shots || shots.length < 8) throw new Error("A model on the marker mat needs pictures first: 30 or more, all round it.");
    // (cameras: solve's, found before: built again without finding them again)
    const cam = cameras || (await solve(shots, { onProgress: (p) => onProgress({ ...p, progress: 0.3 * p.progress }) }));
    if (cam.views.length < 8) throw new Error(`Only ${cam.views.length} pictures showed the mat clearly enough: film it all the way round, keeping the whole mat in each picture${cam.bent ? ", the mat flat on a table (it looks bent)" : ""}.`);
    halt();
    // each picture decoded at its working size, with its mask
    const views = [];
    for (const [k, v] of cam.views.entries()) {
      const img = await decode(v.shot.blob, WORK_WIDEST);
      const m = maskOf(img, v, cam);
      views.push({ ...v, img, mask: m.mask, raw: m.raw, white: m.white, light: m.light });
      onProgress({ stage: "masks", progress: 0.3 + 0.2 * ((k + 1) / cam.views.length), message: `Finding the object in each picture: ${k + 1} of ${cam.views.length}` });
      await new Promise((r) => setTimeout(r, 0));
      halt();
    }
    onProgress({ stage: "masks", progress: 0.5, message: "Finding the table round it in each picture…" });
    await new Promise((r) => setTimeout(r, 0));
    shineToo(views, cam);
    shadowsToo(views, cam);
    for (const v of views) v.raw = null;
    tableToo(views, cam);
    colourToo(views, cam);
    halt();
    // The volume: the object's square on the mat, up to HEIGHT; two layers below the paper (empty: its bottom closed)
    const side = (INNER[1] - INNER[0]) / 1000, N = 160, voxel = HEIGHT / (N - 4);
    const o = [-HEIGHT / 2, -HEIGHT / 2, -2 * voxel];
    const n3 = N * N * N, seen = new Uint8Array(n3), paper = new Uint8Array(n3), soft = new Uint8Array(n3), framed = new Uint8Array(n3);
    const half = side / 2;
    for (const [k, v] of views.entries()) {
      const { R, t, img, mask } = v, s = img.scale, f = v.focal * s, cx = (v.cx + 0.5) * s - 0.5, cy = (v.cy + 0.5) * s - 0.5, w = img.w, hgt = img.h;
      for (let kz = 2; kz < N; kz++) {
        const z = o[2] + (kz + 0.5) * voxel;
        for (let ky = 0; ky < N; ky++) {
          const y = o[1] + (ky + 0.5) * voxel;
          if (Math.abs(y) > half) continue;
          let X = R[0] * (o[0] + 0.5 * voxel) + R[1] * y + R[2] * z + t[0];
          let Y = R[3] * (o[0] + 0.5 * voxel) + R[4] * y + R[5] * z + t[1];
          let Z = R[6] * (o[0] + 0.5 * voxel) + R[7] * y + R[8] * z + t[2];
          const sx = R[0] * voxel, sy = R[3] * voxel, sz = R[6] * voxel;
          let idx = N * (ky + N * kz);
          for (let kx = 0; kx < N; kx++, idx++, X += sx, Y += sy, Z += sz) {
            const x = o[0] + (kx + 0.5) * voxel;
            if (x < -half || x > half || Z <= 0) continue;
            const u = Math.round((f * X) / Z + cx), vv = Math.round((f * Y) / Z + cy);
            if (u < 0 || vv < 0 || u >= w || vv >= hgt) continue;
            if (framed[idx] < 255) framed[idx]++;
            const m = mask[vv * w + u];
            if (m === 255) continue;
            if (seen[idx] < 255) seen[idx]++;
            if (m === 0 && paper[idx] < 255) paper[idx]++;
            else if (m === 3 && soft[idx] < 255) soft[idx]++;
          }
        }
      }
      onProgress({ stage: "carve", progress: 0.5 + 0.3 * ((k + 1) / views.length), message: `Carving the object from the pictures: ${k + 1} of ${views.length}` });
      await new Promise((r) => setTimeout(r, 0));
      halt();
    }
    // Inside: seen on the mat by 3 or more pictures, and as paper by at most one of them, or a thirtieth (masks aren't
    // perfect; but a flat side is only seen past by the few pictures taken almost edge-on to it, so more can't be
    // allowed), and as background by its colour by at most a fifth (colour is less sure than paper); then only what
    // stands on the mat (joined to it: what floats above it is space no picture showed paper behind); as a
    // distance-like field (-1 inside, +1 outside, smoothed over 3 voxels) for its surface
    // (or in 6 or more pictures, most of which couldn't say: a part only ever seen against the room, its colour never
    // seen in front of the paper, kept as long as it's joined to what stands on the mat)
    // Where that leaves too little to make a surface of (the object carved away: some of it taken for paper by a few
    // pictures, the user, 2026-12-04: "It couldn't be built: No surface came out of the pictures."), again with more of
    // the pictures allowed to have seen paper there: a fifteenth (2 or more), then an eighth (3 or more).
    const solid = new Uint8Array(n3), field = new Float32Array(n3), tmp = new Float32Array(n3), stack = [];
    const parts = global.ModelScan.parts;
    let inside = 0, mesh = null;
    for (const [least, part] of [[1, 30], [2, 15], [3, 8]]) {
      for (let i = 0; i < n3; i++) {
        solid[i] = (seen[i] >= 3 || (framed[i] >= 6 && seen[i] * 5 <= framed[i] * 2)) && paper[i] <= Math.max(least, Math.floor(seen[i] / part)) && soft[i] <= Math.max(2, Math.floor(seen[i] / 5)) ? 1 : 0;
      }
      field.fill(1);
      inside = 0;
      for (let i = N * N * 2; i < N * N * 4; i++) if (solid[i]) (solid[i] = 2), stack.push(i); // (its two lowest layers)
      while (stack.length) {
        const i = stack.pop();
        field[i] = -1;
        inside++;
        const kx = i % N, ky = ((i - kx) / N) % N;
        for (const [d, ok] of [[1, kx < N - 1], [-1, kx > 0], [N, ky < N - 1], [-N, ky > 0], [N * N, i + N * N < n3], [-N * N, i >= N * N]]) {
          if (ok && solid[i + d] === 1) (solid[i + d] = 2), stack.push(i + d);
        }
      }
      if (!inside) continue;
      for (const [dx, dy, dz] of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
        const step = dx + dy * N + dz * N * N;
        for (let i = 0; i < n3; i++) {
          const a = i - step >= 0 ? field[i - step] : 1, c = i + step < n3 ? field[i + step] : 1;
          tmp[i] = (a + field[i] + c) / 3;
        }
        field.set(tmp);
      }
      halt();
      onProgress({ stage: "mesh", progress: 0.82, message: "Making its surface a mesh…" });
      await new Promise((r) => setTimeout(r, 0));
      const V = { N, voxel, o, tsdf: field, weight: new Uint8Array(n3).fill(1), cw: new Uint8Array(n3), r: new Uint8Array(n3), g: new Uint8Array(n3), b: new Uint8Array(n3) };
      mesh = parts.bigPieces(parts.surfaceNets(V));
      if (mesh.idx.length) break;
    }
    if (!inside) throw new Error("Nothing was left standing on the mat: is the object inside its middle square, and not white?");
    if (!mesh || !mesh.idx.length) throw new Error("No surface came out of the pictures.");
    // Then shaped by matching the pictures too, where this device has WebGPU (the user, 2026-12-10: "why does using the mat
    // still produce blobs?", then "Mat uses picture matching"): carving keeps all that no picture saw paper behind, so a
    // hollow, the space between parts or a top filmed only from above stays solid; the pictures matched where the carved
    // shape is (model-mvs.js fusePosed, its cameras the markers'), each voxel they saw empty, from three or more of them, is
    // left out of it. Only taken away: what the matching says is there but carving doesn't (a wrong match) isn't added.
    let matched = 0;
    if (global.ModelMvs && global.ModelMvs.fusePosed && !global.ModelMvs.ready()) {
      try {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (let i = 0; i < n3; i++) {
          if (field[i] >= 0) continue;
          const kx = i % N, ky = ((i - kx) / N) % N, kz = (i - kx - N * ky) / (N * N), p = [kx, ky, kz].map((q, a) => o[a] + (q + 0.5) * voxel);
          for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], p[a])), (hi[a] = Math.max(hi[a], p[a]));
        }
        const pad = 0.004, one = views.filter((v) => Math.abs(v.focal - cam.focal) < 1e-6 * cam.focal); // (the pictures of the main size)
        if (lo[0] < hi[0] && one.length >= 8) {
          const placed = { camera: { focal: cam.focal, cx: cam.cx + 0.5, cy: cam.cy + 0.5 }, images: one.map((v) => ({ shot: shots.indexOf(v.shot), R: v.R, t: v.t })).filter((im) => im.shot >= 0) };
          const box = { lo: [lo[0] - pad, lo[1] - pad, Math.max(o[2], lo[2] - pad)], hi: [hi[0] + pad, hi[1] + pad, hi[2] + pad] };
          const fused = await global.ModelMvs.fusePosed(shots, placed, { box, grid: { o, voxel, N }, onProgress, stopped, from: 0.82, to: 0.89 });
          if (fused) {
            const { tsdf, weight } = fused.field;
            let out = 0;
            // (only where at least 3 pictures' matching see it well in front of a surface: half the band or more; a
            // shiny surface's matching, which mirrors what's round it, bit into it nearer than that)
            for (let i = 0; i < n3; i++) if (field[i] < 0 && weight[i] >= 3 && tsdf[i] > 0.5) (field[i] = Math.max(field[i], tsdf[i])), out++;
            const V = { N, voxel, o, tsdf: field, weight: new Uint8Array(n3).fill(1), cw: new Uint8Array(n3), r: new Uint8Array(n3), g: new Uint8Array(n3), b: new Uint8Array(n3) };
            const again = parts.bigPieces(parts.surfaceNets(V));
            if (again.idx.length && out) (mesh = again), (matched = fused.used);
          }
        }
      } catch (e) {
        if (/Stopped/.test(e && e.message)) throw e;
        // (the carved shape kept: matching is only a refinement)
      }
    }
    // Its colours: each point from the pictures facing it most (the three best, the best counting most)
    onProgress({ stage: "colour", progress: 0.9, message: "Colouring it from the pictures…" });
    await new Promise((r) => setTimeout(r, 0));
    const nv = mesh.pos.length / 3;
    const centres = views.map((v) => {
      const R = v.R, t = v.t; // camera centre = -R^T t
      return [-(R[0] * t[0] + R[3] * t[1] + R[6] * t[2]), -(R[1] * t[0] + R[4] * t[1] + R[7] * t[2]), -(R[2] * t[0] + R[5] * t[1] + R[8] * t[2])];
    });
    const col = new Float32Array(3 * nv);
    for (let i = 0; i < nv; i++) {
      const p = [mesh.pos[3 * i], mesh.pos[3 * i + 1], mesh.pos[3 * i + 2]], n = [mesh.nor[3 * i], mesh.nor[3 * i + 1], mesh.nor[3 * i + 2]];
      const best = [];
      views.forEach((v, k) => {
        const c = centres[k], d = [c[0] - p[0], c[1] - p[1], c[2] - p[2]], l = norm3(d);
        const facing = (n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / l;
        if (facing > 0.25) best.push({ k, facing });
      });
      best.sort((a, b) => b.facing - a.facing);
      let r = 0, g = 0, b = 0, ws = 0;
      for (const { k, facing } of best.slice(0, 3)) {
        const v = views[k], R = v.R, t = v.t, s = v.img.scale, f = v.focal * s;
        const c = [R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0], R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1], R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2]];
        const u = Math.round((f * c[0]) / c[2] + (v.cx + 0.5) * s - 0.5), vv = Math.round((f * c[1]) / c[2] + (v.cy + 0.5) * s - 0.5);
        if (u < 0 || vv < 0 || u >= v.img.w || vv >= v.img.h) continue;
        const q = 4 * (vv * v.img.w + u), wt = facing * facing;
        r += v.img.data[q] * wt, g += v.img.data[q + 1] * wt, b += v.img.data[q + 2] * wt, ws += wt;
      }
      const lin = (c) => {
        const x = c / 255;
        return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      };
      col.set(ws ? [lin(r / ws), lin(g / ws), lin(b / ws)] : [0.4, 0.4, 0.4], 3 * i);
    }
    // In the model's space: y up (the mat's z), its front towards the mat's bottom edge (the mat's -y), its bottom's
    // middle at the origin
    const positions = new Float32Array(3 * nv), normals = new Float32Array(3 * nv);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < nv; i++) {
      const q = [mesh.pos[3 * i], mesh.pos[3 * i + 2], -mesh.pos[3 * i + 1]];
      positions.set(q, 3 * i);
      normals.set([mesh.nor[3 * i], mesh.nor[3 * i + 2], -mesh.nor[3 * i + 1]], 3 * i);
      for (let a = 0; a < 3; a++) (lo[a] = Math.min(lo[a], q[a])), (hi[a] = Math.max(hi[a], q[a]));
    }
    const mid = [(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2];
    for (let i = 0; i < nv; i++) for (let a = 0; a < 3; a++) positions[3 * i + a] -= mid[a];
    onProgress({ stage: "write", progress: 0.96, message: "Writing the model…" });
    const object = global.ModelScan.toObject({ positions, normals, colours: col, indices: Uint32Array.from(mesh.idx) });
    object.name = "Marker mat model";
    const scene = new global.THREE.Scene();
    scene.add(object);
    const glb = await global.ModelImport.toGlb(scene);
    object.geometry.dispose();
    object.material.dispose();
    const size = [hi[0] - lo[0], hi[1] - mid[1], hi[2] - lo[2]];
    const cm = (v) => (v * 100).toFixed(1);
    return {
      glb, source: "marker-mat", metresPerUnit: 1, size, views: cam.views.length, focal: cam.focal, matched,
      note: `${cam.views.length} of ${shots.length} pictures placed by the mat's markers; ${cm(size[0])} × ${cm(size[1])} × ${cm(size[2])} cm (wide × high × deep), from the mat's size.${matched ? ` Shaped by matching ${matched} of the pictures too.` : ""}${cam.bent ? " The mat looked bent (paper on something soft?): flat on a table, the model comes out sharper." : ""}`,
    };
  }

  global.ModelMat = { layout, pdf, solve, build, parts: { homography, focalFrom, pose, maskOf, shineToo, shadowsToo, tableToo, colourToo, CORNERS } };
})(window);
