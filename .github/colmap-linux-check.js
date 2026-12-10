// The app's own builder (electron/photogrammetry.js) with COLMAP for Linux (colmap-linux.yml's, before it's published)
// and OpenMVS (photogrammetry-tools-1's, as the app downloads it): a model made of a folder of photos.
//   HAND_TRACKER_PHOTOGRAMMETRY=<where COLMAP is unpacked> [GET_TOOLS=1] node colmap-linux-check.js <photos>
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Photogrammetry } = require(path.join(__dirname, "..", "electron", "photogrammetry.js"));

(async () => {
  const dir = process.argv[2];
  const pg = new Photogrammetry({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "pg-")), threads: os.cpus().length });
  let tools = pg.tools();
  console.log("tools:", JSON.stringify(tools));
  if (process.env.GET_TOOLS) {
    // (as the app does when This computer is chosen: OpenMVS downloaded, its checksum checked, unpacked)
    if (!tools.canGet) throw new Error(`The app wouldn't download it: ${tools.why}`);
    const t = Date.now();
    tools = await pg.getTools((p) => p.stage !== "download" && console.log(`${p.stage}: ${p.message}`));
    console.log(`downloaded in ${Math.round((Date.now() - t) / 1000)} s:`, JSON.stringify(tools));
  }
  if (!tools.ready) throw new Error(`COLMAP and OpenMVS aren't both ready: ${tools.why}`);
  const id = pg.start();
  const photos = fs.readdirSync(dir).filter((f) => /\.jpe?g$/i.test(f)).sort();
  for (const f of photos) await pg.addImage(id, f, fs.readFileSync(path.join(dir, f)));
  const t0 = Date.now();
  let lastStage = "";
  const r = await pg.build(id, (p) => {
    if (p.stage !== lastStage) console.log(`${Math.round((Date.now() - t0) / 1000)} s: ${p.stage}: ${p.message || ""}`);
    lastStage = p.stage;
  });
  const sizes = r.files.map((f) => `${f.name} ${f.data.length}`);
  console.log("built:", JSON.stringify({ photos: photos.length, images: r.images, registered: r.registered, seconds: r.seconds, files: sizes }));
  const obj = r.files.find((f) => /\.obj$/i.test(f.name));
  const faces = obj ? (obj.data.toString("latin1").match(/^f /gm) || []).length : 0;
  console.log("faces:", faces);
  if (r.registered < Math.min(8, photos.length) || faces < 1000) throw new Error(`Not a model: ${r.registered} of ${photos.length} photos placed, ${faces} faces.`);
  console.log("OK");
})().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
