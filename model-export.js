/**
 * model-export.js — a model from the library (a GLB) saved in other 3D formats too (the user, 2026-12-01: "make sure
 * you can save and export to multiple formats"), every one at once, as the app's other exports are:
 *   GLB    as it is (Blender, Unity, Unreal, Windows 3D Viewer, three.js)
 *   glTF   the same as text, its data and pictures inside (.gltf)
 *   OBJ    with its .mtl and pictures (almost every 3D program)
 *   PLY    binary, with each point's colour (a texture's colour at it): MeshLab, CloudCompare, Blender
 *   STL    the shape alone, binary (3D printing); a mesh's only
 *   USDZ   Apple's (iPhone and iPad AR Quick Look, Reality Composer); a mesh's only
 *
 *   ModelExport.formats(info)                -> [{ id, label, detail, ext, available, why }] (for ExportUI's grid)
 *   await ModelExport.files(glb, ids, base)  -> [{ format, suffix, ext, data }] (ExportUI.saveFiles' files)
 * Each model is written in the model's own units, as it is (not placed anywhere).
 */

(function (global) {
  const FORMATS = [
    { id: "glb", label: "GLB (glTF binary)", detail: "Blender, Unity, Unreal, Windows 3D Viewer", ext: "glb" },
    { id: "gltf", label: "glTF (.gltf)", detail: "The same as text, everything inside", ext: "gltf" },
    { id: "obj", label: "OBJ + MTL", detail: "Almost every 3D program, with its pictures", ext: "obj" },
    { id: "ply", label: "PLY", detail: "MeshLab, CloudCompare: colour at each point", ext: "ply" },
    { id: "stl", label: "STL", detail: "3D printing: the shape alone", ext: "stl", meshOnly: true },
    { id: "usdz", label: "USDZ", detail: "iPhone and iPad (AR Quick Look)", ext: "usdz", meshOnly: true },
  ];

  function formats(info = {}) {
    const meshes = (info.triangles || 0) > 0;
    return FORMATS.map((f) => ({
      ...f,
      available: !f.meshOnly || meshes,
      why: f.meshOnly && !meshes ? `${f.label.split(" ")[0]} holds surfaces only, and this is a point cloud.` : "",
    }));
  }

  const load = (glb) => new Promise((resolve, reject) => {
    new global.THREE.GLTFLoader().parse(glb.slice(0), "", (g) => resolve(g.scene), (e) => reject(new Error(`The model couldn't be read: ${e.message || e}`)));
  });

  // Every mesh and point cloud in it, with its geometry in the model's own space (its parts' moves applied).
  function parts(scene) {
    scene.updateMatrixWorld(true);
    const out = [];
    scene.traverse((o) => {
      // (a splat build's splats left out: the mesh made from them is the model in these formats; GLB and glTF keep them)
      if (o.isPoints && o.geometry && (o.geometry.getAttribute("_scale") || o.geometry.getAttribute("__scale"))) return;
      if ((o.isMesh || o.isPoints) && o.geometry && o.geometry.getAttribute("position")) out.push(o);
    });
    return out;
  }

  // A picture as bytes: JPEG unless it has see-through parts. -> { bytes, ext }
  async function pictureBytes(image, alpha) {
    const canvas = document.createElement("canvas");
    canvas.width = image.width || image.videoWidth || 1;
    canvas.height = image.height || image.videoHeight || 1;
    canvas.getContext("2d").drawImage(image, 0, 0);
    const type = alpha ? "image/png" : "image/jpeg";
    const blob = await new Promise((r) => canvas.toBlob(r, type, 0.92));
    return { bytes: new Uint8Array(await blob.arrayBuffer()), ext: alpha ? "png" : "jpg" };
  }

  // The colour of a texture at each vertex (its UV), times the material's colour: for PLY and OBJ's point colours.
  function sampler(material) {
    const color = material && material.color ? material.color : { r: 1, g: 1, b: 1 };
    const map = material && material.map && material.map.image;
    if (!map) return () => [color.r, color.g, color.b];
    const canvas = document.createElement("canvas");
    const k = Math.min(1, 2048 / Math.max(map.width || 1, map.height || 1));
    canvas.width = Math.max(1, Math.round((map.width || 1) * k));
    canvas.height = Math.max(1, Math.round((map.height || 1) * k));
    const g = canvas.getContext("2d", { willReadFrequently: true });
    g.drawImage(map, 0, 0, canvas.width, canvas.height);
    const px = g.getImageData(0, 0, canvas.width, canvas.height).data;
    const flip = material.map.flipY;
    // (colours kept as the picture has them, sRGB, as PLY readers expect)
    return (u, v) => {
      u = u - Math.floor(u);
      v = v - Math.floor(v);
      const x = Math.min(canvas.width - 1, Math.max(0, Math.round(u * (canvas.width - 1))));
      const y = Math.min(canvas.height - 1, Math.max(0, Math.round((flip ? 1 - v : v) * (canvas.height - 1))));
      const i = (y * canvas.width + x) * 4;
      return [(px[i] / 255) * color.r, (px[i + 1] / 255) * color.g, (px[i + 2] / 255) * color.b];
    };
  }

  const firstMaterial = (o) => [].concat(o.material || [])[0] || null;
  const byte = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  // A vertex colour as 0-1 values (three.js 0.128's getX gives a normalized attribute's stored whole numbers,
  // 0-255 or 0-65535, as a glTF file's bytes or shorts are loaded).
  function colourAt(attr, i) {
    const a = attr.array;
    const most = !attr.normalized ? 1 : a instanceof Uint8Array || a instanceof Uint8ClampedArray ? 255 : a instanceof Uint16Array ? 65535
      : a instanceof Int8Array ? 127 : a instanceof Int16Array ? 32767 : 1;
    return [attr.getX(i) / most, attr.getY(i) / most, attr.getZ(i) / most];
  }

  // ----- PLY (binary, little-endian): x y z, nx ny nz (meshes), red green blue; faces for meshes -----
  function writePly(scene) {
    const T = global.THREE;
    const verts = [];
    const faces = [];
    let anyFaces = false;
    for (const o of parts(scene)) {
      const g = o.geometry;
      const pos = g.getAttribute("position"), nor = g.getAttribute("normal"), uv = g.getAttribute("uv"), col = g.getAttribute("color");
      const sample = sampler(firstMaterial(o));
      const normalMatrix = new T.Matrix3().getNormalMatrix(o.matrixWorld);
      const base = verts.length;
      const p = new T.Vector3(), n = new T.Vector3();
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        if (nor) n.fromBufferAttribute(nor, i).applyMatrix3(normalMatrix).normalize();
        else n.set(0, 0, 0);
        let rgb = col ? colourAt(col, i) : uv ? sample(uv.getX(i), uv.getY(i)) : sample(0, 0);
        if (col && uv && firstMaterial(o) && firstMaterial(o).map) rgb = sample(uv.getX(i), uv.getY(i)).map((c, k) => c * rgb[k]);
        verts.push([p.x, p.y, p.z, n.x, n.y, n.z, byte(rgb[0]), byte(rgb[1]), byte(rgb[2])]);
      }
      if (o.isMesh) {
        anyFaces = true;
        const idx = g.index;
        const count = idx ? idx.count : pos.count;
        for (let i = 0; i + 2 < count; i += 3) {
          const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
          faces.push([base + a, base + b, base + c]);
        }
      }
    }
    const header = ["ply", "format binary_little_endian 1.0", "comment Hand Tracker 3D Models", `element vertex ${verts.length}`,
      "property float x", "property float y", "property float z", "property float nx", "property float ny", "property float nz",
      "property uchar red", "property uchar green", "property uchar blue",
      ...(anyFaces ? [`element face ${faces.length}`, "property list uchar int vertex_indices"] : []), "end_header", ""].join("\n");
    const head = new TextEncoder().encode(header);
    const size = head.length + verts.length * (6 * 4 + 3) + faces.length * (1 + 12);
    const out = new Uint8Array(size);
    out.set(head, 0);
    const dv = new DataView(out.buffer);
    let at = head.length;
    for (const v of verts) {
      for (let k = 0; k < 6; k++, at += 4) dv.setFloat32(at, v[k], true);
      out[at++] = v[6];
      out[at++] = v[7];
      out[at++] = v[8];
    }
    for (const f of faces) {
      out[at++] = 3;
      for (let k = 0; k < 3; k++, at += 4) dv.setInt32(at, f[k], true);
    }
    return out;
  }

  // ----- OBJ + MTL + its pictures -----
  async function writeObj(scene, base) {
    const T = global.THREE;
    const lines = ["# Hand Tracker 3D Models", `mtllib ${base}.mtl`];
    const mtl = ["# Hand Tracker 3D Models"];
    const pictures = [];
    const materialNames = new Map();
    let v = 1, vt = 1, vn = 1, part = 0;
    const nameOf = async (m) => {
      if (materialNames.has(m)) return materialNames.get(m);
      const name = `material${materialNames.size + 1}`;
      materialNames.set(m, name);
      const c = m.color || { r: 1, g: 1, b: 1 };
      mtl.push("", `newmtl ${name}`, `Kd ${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)}`, "Ka 0 0 0", "Ks 0 0 0", `d ${m.opacity != null ? m.opacity : 1}`, "illum 1");
      if (m.map && m.map.image) {
        const pic = await pictureBytes(m.map.image, !!(m.transparent || m.alphaTest > 0));
        const suffix = `-texture${pictures.length + 1}`;
        pictures.push({ suffix, ext: pic.ext, data: pic.bytes });
        mtl.push(`map_Kd ${base}${suffix}.${pic.ext}`);
      }
      return name;
    };
    for (const o of parts(scene)) {
      const g = o.geometry;
      const pos = g.getAttribute("position"), nor = g.getAttribute("normal"), uv = g.getAttribute("uv"), col = g.getAttribute("color");
      const normalMatrix = new T.Matrix3().getNormalMatrix(o.matrixWorld);
      const p = new T.Vector3(), n = new T.Vector3();
      lines.push(`o ${String(o.name || `part${++part}`).replace(/\s+/g, "_")}`);
      const sample = o.isPoints ? sampler(firstMaterial(o)) : null;
      for (let i = 0; i < pos.count; i++) {
        p.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        // (a point cloud's colour after each point, as MeshLab and CloudCompare read it)
        const rgb = o.isPoints ? (col ? colourAt(col, i) : sample(0, 0)) : null;
        lines.push(rgb ? `v ${p.x} ${p.y} ${p.z} ${rgb.map((c) => c.toFixed(4)).join(" ")}` : `v ${p.x} ${p.y} ${p.z}`);
      }
      if (o.isPoints) {
        v += pos.count;
        continue;
      }
      const m = firstMaterial(o);
      // (glTF's pictures are the right way up with v down; OBJ's v goes up)
      const flip = m && m.map ? !m.map.flipY : true;
      if (uv) for (let i = 0; i < uv.count; i++) lines.push(`vt ${uv.getX(i)} ${flip ? 1 - uv.getY(i) : uv.getY(i)}`);
      if (nor) for (let i = 0; i < nor.count; i++) {
        n.fromBufferAttribute(nor, i).applyMatrix3(normalMatrix).normalize();
        lines.push(`vn ${n.x} ${n.y} ${n.z}`);
      }
      const groups = g.groups && g.groups.length ? g.groups : [{ start: 0, count: g.index ? g.index.count : pos.count, materialIndex: 0 }];
      const mats = [].concat(o.material || []);
      for (const grp of groups) {
        const mm = mats[grp.materialIndex || 0] || mats[0];
        if (mm) lines.push(`usemtl ${await nameOf(mm)}`);
        const idx = g.index;
        for (let i = grp.start; i + 2 < grp.start + grp.count; i += 3) {
          const ids = [0, 1, 2].map((k) => (idx ? idx.getX(i + k) : i + k));
          lines.push("f " + ids.map((k) => `${v + k}/${uv ? vt + k : ""}/${nor ? vn + k : ""}`.replace(/\/\/$/, "").replace(/\/$/, "")).join(" "));
        }
      }
      v += pos.count;
      if (uv) vt += uv.count;
      if (nor) vn += nor.count;
    }
    const enc = new TextEncoder();
    return [
      { format: "obj", suffix: "", ext: "obj", data: enc.encode(lines.join("\n") + "\n") },
      { format: "obj", suffix: "", ext: "mtl", data: enc.encode(mtl.join("\n") + "\n") },
      ...pictures.map((p) => ({ format: "obj", suffix: p.suffix, ext: p.ext, data: p.data })),
    ];
  }

  function writeGltfText(scene) {
    return new Promise((resolve, reject) => {
      try {
        new global.THREE.GLTFExporter().parse(scene, (json) => resolve(new TextEncoder().encode(JSON.stringify(json))), { binary: false, onlyVisible: true, maxTextureSize: 8192 });
      } catch (e) {
        reject(e);
      }
    });
  }

  function writeStl(scene) {
    const T = global.THREE;
    const holder = new T.Group();
    for (const o of parts(scene)) {
      if (!o.isMesh) continue;
      const m = new T.Mesh(o.geometry, o.material);
      m.matrixAutoUpdate = false;
      m.matrix.copy(o.matrixWorld);
      holder.add(m);
    }
    holder.updateMatrixWorld(true);
    const out = new T.STLExporter().parse(holder, { binary: true });
    return new Uint8Array(out.buffer || out);
  }

  // USDZ: three.js's writer, given plain standard materials (its colour picture and colour) and the normals and UVs
  // it needs on every mesh.
  async function writeUsdz(scene) {
    const T = global.THREE;
    const holder = new T.Group();
    for (const o of parts(scene)) {
      if (!o.isMesh) continue;
      const g = o.geometry.clone();
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      if (!g.getAttribute("uv")) g.setAttribute("uv", new T.BufferAttribute(new Float32Array(g.getAttribute("position").count * 2), 2));
      const src = firstMaterial(o) || {};
      const mat = new T.MeshStandardMaterial({ color: src.color ? src.color.clone() : 0xffffff, map: src.map || null, roughness: 1, metalness: 0,
        transparent: !!src.transparent, opacity: src.opacity != null ? src.opacity : 1, side: T.DoubleSide });
      const mesh = new T.Mesh(g, mat);
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(o.matrixWorld);
      mesh.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
      holder.add(mesh);
    }
    holder.updateMatrixWorld(true);
    const bytes = await new T.USDZExporter().parse(holder);
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  }

  async function files(glb, ids, base) {
    const want = new Set(ids || []);
    const out = [];
    const scene = want.size === 1 && want.has("glb") ? null : await load(glb);
    try {
      for (const f of FORMATS) {
        if (!want.has(f.id)) continue;
        if (f.id === "glb") out.push({ format: "glb", suffix: "", ext: "glb", data: new Uint8Array(glb.slice(0)) });
        else if (f.id === "gltf") out.push({ format: "gltf", suffix: "", ext: "gltf", data: await writeGltfText(scene) });
        else if (f.id === "obj") out.push(...(await writeObj(scene, base)));
        else if (f.id === "ply") out.push({ format: "ply", suffix: "", ext: "ply", data: writePly(scene) });
        else if (f.id === "stl") out.push({ format: "stl", suffix: "", ext: "stl", data: writeStl(scene) });
        else if (f.id === "usdz") out.push({ format: "usdz", suffix: "", ext: "usdz", data: await writeUsdz(scene) });
      }
    } finally {
      if (scene && global.ModelView) global.ModelView.release(scene);
    }
    return out;
  }

  global.ModelExport = { formats, files, FORMATS, writePly, writeObj, writeUsdz };
})(window);
