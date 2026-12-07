/**
 * model-import.js — a 3D model's files (from a scanning app such as Polycam, RealityScan or KIRI Engine, from
 * Meshroom, COLMAP or OpenMVS, or anything else) made into one GLB for the model library (model-library.js).
 * A GLB is kept as it is; the rest is opened with three.js's loaders and written out as a GLB (its textures too).
 *
 *   const model = await ModelImport.fromFiles(files)   // files: File objects (or { name, data }), as picked or dropped
 *     -> { name, glb (ArrayBuffer), info, metresPerUnit, object (the three.js scene, for its picture) }
 *   ModelImport.ACCEPT                                  // for a file input's accept
 *   ModelImport.describe(object)                        -> info: { vertices, triangles, points, textured, size }
 *
 * Opens: .glb, .gltf (with its .bin and pictures), .obj (with its .mtl and pictures), .ply (a mesh, or a point cloud:
 * photogrammetry's dense points), .stl, .fbx, and a .zip holding any of those (a scanning app's export). A model's
 * other files (its .bin, .mtl, pictures) are found by name among those picked, whatever folder they were in.
 * USDZ (Apple's) is opened on an iPhone or a Mac (their own converter: model-native.js); elsewhere it's refused.
 */

(function (global) {
  const MAIN = ["glb", "gltf", "obj", "ply", "stl", "fbx"];
  const ACCEPT = ".glb,.gltf,.bin,.obj,.mtl,.ply,.stl,.fbx,.zip,.usdz,.jpg,.jpeg,.png,.webp,.bmp,.tga,.ktx2";
  const ext = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";
  const base = (name) => String(name).replace(/\\/g, "/").split("/").pop();
  const stem = (name) => base(name).replace(/\.[^.]+$/, "");

  async function bytesOf(f) {
    if (f.data instanceof ArrayBuffer) return new Uint8Array(f.data);
    if (ArrayBuffer.isView(f.data)) return new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength);
    return new Uint8Array(await f.arrayBuffer());
  }

  // Every file picked, zips opened: [{ name (its own name, no folder), path, bytes }].
  async function unpack(files) {
    const out = [];
    for (const f of files) {
      const bytes = await bytesOf(f);
      if (ext(f.name) === "zip") {
        const fflate = global.fflate;
        if (!fflate || !fflate.unzipSync) throw new Error("Zip files can't be opened here (fflate is missing).");
        let inside;
        try {
          inside = fflate.unzipSync(bytes);
        } catch (e) {
          throw new Error(`${f.name} couldn't be opened as a zip (${e.message}).`);
        }
        for (const [path, data] of Object.entries(inside)) {
          if (!path.endsWith("/") && !/(^|\/)(__MACOSX|\.)/.test(path)) out.push({ name: base(path), path, bytes: data, zip: f.name });
        }
      } else {
        out.push({ name: base(f.name), path: f.name, bytes });
      }
    }
    return out;
  }

  // The model among them: by kind (a GLB before a glTF before an OBJ ...), then the biggest.
  function mainFile(all) {
    for (const kind of MAIN) {
      const of = all.filter((f) => ext(f.name) === kind);
      if (of.length) return of.sort((a, b) => b.bytes.length - a.bytes.length)[0];
    }
    return null;
  }

  const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", bmp: "image/bmp", gif: "image/gif" };

  // A loading manager that finds a model's other files (its .bin, .mtl, pictures) among those picked, by name:
  // models made elsewhere name them with paths of their own (folders, Windows' backslashes, %20s).
  function managerFor(all) {
    const T = global.THREE;
    const urls = new Map();
    const blobs = [];
    for (const f of all) {
      const url = URL.createObjectURL(new Blob([f.bytes], { type: MIME[ext(f.name)] || "application/octet-stream" }));
      blobs.push(url);
      urls.set(f.name.toLowerCase(), url);
    }
    const manager = new T.LoadingManager();
    const missing = new Set();
    manager.setURLModifier((url) => {
      if (/^(blob:|data:)/.test(url)) return url;
      let name = url.split("?")[0];
      try {
        name = decodeURIComponent(name);
      } catch {}
      name = base(name).toLowerCase();
      const found = urls.get(name);
      if (!found) missing.add(base(url));
      return found || url;
    });
    return { manager, missing, done: () => blobs.forEach((u) => URL.revokeObjectURL(u)) };
  }

  const text = (bytes) => new TextDecoder().decode(bytes);
  const buffer = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

  function loadGltf(main, manager) {
    const T = global.THREE;
    return new Promise((resolve, reject) => {
      const loader = new T.GLTFLoader(manager);
      loader.parse(buffer(main.bytes), "", (gltf) => resolve(gltf.scene), (e) => reject(new Error(`${main.name}: ${e.message || e}`)));
    });
  }

  async function loadObj(main, all, manager) {
    const T = global.THREE;
    const source = text(main.bytes);
    const loader = new T.OBJLoader(manager);
    // Its materials: the .mtl it names (mtllib), or the only one picked, or one named as it is.
    const named = (source.match(/^\s*mtllib\s+(.+?)\s*$/m) || [])[1];
    const mtls = all.filter((f) => ext(f.name) === "mtl");
    const mtl = (named && mtls.find((f) => f.name.toLowerCase() === base(named).toLowerCase())) ||
      mtls.find((f) => stem(f.name).toLowerCase() === stem(main.name).toLowerCase()) || (mtls.length === 1 ? mtls[0] : null);
    if (mtl) {
      const materials = new T.MTLLoader(manager).parse(text(mtl.bytes), "");
      materials.preload();
      // (a wholly see-through material made solid: OpenMVS, as MeshLab, writes "Tr 1.000000" for a solid one (its Tr is
      // how solid, the MTL format's how see-through), which three.js reads as nothing to draw, so every COLMAP + OpenMVS
      // model came out as nothing (the user, 2026-12-05, the Wing, built through Cluster: "the 3d image on wing was blank"))
      for (const m of Object.values(materials.materials)) if (m.transparent && !(m.opacity > 0.01)) (m.opacity = 1), (m.transparent = false);
      loader.setMaterials(materials);
    }
    const object = loader.parse(source);
    await texturesLoaded(object);
    return object;
  }

  // Points (a point cloud: geometry.userData.points) or a mesh, its own colours if it has them.
  function pointsOrMesh(geometry) {
    const T = global.THREE;
    const colored = !!geometry.getAttribute("color");
    if (geometry.userData.points) {
      return new T.Points(geometry, new T.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: colored, color: colored ? 0xffffff : 0xcfd3dc }));
    }
    if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
    return new T.Mesh(geometry, new T.MeshStandardMaterial({ vertexColors: colored, color: colored ? 0xffffff : 0xcfd3dc, roughness: 0.85, metalness: 0 }));
  }

  // A PLY: a mesh, or photogrammetry's dense points (no faces).
  function loadPly(main) {
    const T = global.THREE;
    const bytes = main.bytes;
    const head = text(bytes.subarray(0, Math.min(bytes.length, 4096)));
    const faces = Number((head.match(/element\s+face\s+(\d+)/) || [])[1] || 0);
    const geometry = new T.PLYLoader().parse(buffer(bytes));
    geometry.userData.faces = faces;
    geometry.userData.points = faces === 0;
    const object = new T.Group();
    object.add(pointsOrMesh(geometry));
    return object;
  }

  function loadStl(main) {
    const T = global.THREE;
    const geometry = new T.STLLoader().parse(buffer(main.bytes));
    const object = new T.Group();
    object.add(pointsOrMesh(geometry));
    return object;
  }

  async function loadFbx(main, manager) {
    const T = global.THREE;
    if (!global.fflate) throw new Error("FBX files can't be opened here (fflate is missing).");
    const object = new T.FBXLoader(manager).parse(buffer(main.bytes), "");
    await texturesLoaded(object);
    return object;
  }

  // Pictures a loader asked for, loaded (OBJ's and FBX's are loaded after the model is made).
  async function texturesLoaded(object) {
    const pending = [];
    object.traverse((o) => {
      for (const m of [].concat(o.material || [])) {
        for (const key of ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "bumpMap", "specularMap"]) {
          const t = m[key];
          if (t && t.image === undefined) pending.push(t);
        }
      }
    });
    const until = Date.now() + 30000;
    while (pending.some((t) => !t.image || (t.image.complete === false)) && Date.now() < until) {
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  function describe(object) {
    const T = global.THREE;
    let vertices = 0, triangles = 0, points = 0, textured = false;
    object.updateMatrixWorld(true);
    object.traverse((o) => {
      const g = o.geometry;
      if (!g || !g.getAttribute || !g.getAttribute("position")) return;
      const n = g.getAttribute("position").count;
      if (o.isPoints) points += n;
      else if (o.isMesh) {
        vertices += n;
        triangles += g.index ? g.index.count / 3 : n / 3;
      }
      for (const m of [].concat(o.material || [])) if (m && m.map) textured = true;
    });
    const box = global.ModelView && global.ModelView.box ? global.ModelView.box(object) : new T.Box3().setFromObject(object);
    const size = box.isEmpty() ? [0, 0, 0] : box.getSize(new T.Vector3()).toArray().map((v) => +v.toPrecision(5));
    return { vertices, triangles: Math.round(triangles), points, textured, size };
  }

  function toGlb(object) {
    const T = global.THREE;
    return new Promise((resolve, reject) => {
      try {
        new T.GLTFExporter().parse(object, (result) => {
          if (result instanceof ArrayBuffer) resolve(result);
          else reject(new Error("The model couldn't be written as a GLB."));
        }, { binary: true, onlyVisible: true, maxTextureSize: 8192 });
      } catch (e) {
        reject(e);
      }
    });
  }

  async function fromFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) throw new Error("No files given.");
    if (!global.THREE || !global.THREE.GLTFLoader) throw new Error("three.js's loaders aren't on this page.");
    const all = await unpack(list);
    const main = mainFile(all);
    if (!main) {
      if (all.some((f) => ext(f.name) === "usdz")) {
        if (global.ModelNative && global.ModelNative.canConvertUsdz && global.ModelNative.canConvertUsdz()) {
          const usdz = all.find((f) => ext(f.name) === "usdz");
          const converted = await global.ModelNative.convertUsdz(usdz.bytes, usdz.name);
          return fromFiles(converted.files.map((f) => ({ name: f.name, data: f.data })));
        }
        throw new Error("USDZ models (Apple's) open on an iPhone or a Mac. Here, open the model as GLB, OBJ or PLY (scanning apps can export those).");
      }
      throw new Error(`No 3D model among ${all.map((f) => f.name).slice(0, 6).join(", ")}${all.length > 6 ? "…" : ""} (GLB, glTF, OBJ, PLY, STL or FBX).`);
    }
    const kind = ext(main.name);
    const { manager, missing, done } = managerFor(all);
    let object;
    try {
      if (kind === "glb" || kind === "gltf") object = await loadGltf(main, manager);
      else if (kind === "obj") object = await loadObj(main, all, manager);
      else if (kind === "ply") object = loadPly(main);
      else if (kind === "stl") object = loadStl(main);
      else object = await loadFbx(main, manager);
      const info = describe(object);
      if (!info.vertices && !info.points) throw new Error(`${main.name} has nothing to show (no faces or points in it).`);
      // A GLB as it came (nothing lost); the rest written as one. glTF's units are metres; the others' aren't known.
      const glb = kind === "glb" ? buffer(main.bytes) : await toGlb(object);
      const warnings = missing.size ? [`Not found among the files: ${[...missing].slice(0, 5).join(", ")} (open them together with the model).`] : [];
      return { name: stem(main.name), glb, info, metresPerUnit: kind === "glb" || kind === "gltf" ? 1 : null, object, warnings, from: main.zip || main.name };
    } finally {
      done();
    }
  }

  global.ModelImport = { fromFiles, describe, toGlb, ACCEPT };
})(window);
