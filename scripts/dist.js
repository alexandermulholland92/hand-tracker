/**
 * dist.js — builds the desktop app with electron-builder, stamping the build time
 * into the packaged package.json (the app shows it in its header).
 *   node scripts/dist.js portable | nsis   Windows (.exe)
 *   node scripts/dist.js deb               Linux (.deb) for this computer's processor, built on Linux
 *   node scripts/dist.js deb --arm64       Linux (.deb) for 64-bit ARM: Raspberry Pi 4 and 5 (64-bit
 *                                          Raspberry Pi OS) and other ARM boards; built on Linux
 *   node scripts/dist.js mac               macOS (.dmg) for this Mac's processor, built on a Mac
 *   node scripts/dist.js mac --x64         macOS (.dmg) for Intel Macs (or --arm64: Apple silicon)
 *   ... --app mouse | remote | converter | models | plants | signs | recipes | cluster | clustercall   Hand Mouse, Remote Recording, Recording Converter, 3D Models, Plant & Fungus Namer,
 *                                          Sign Reader, Recipe Builder, Cluster or Cluster Call, the
 *                                          apps of their own built from this one: the same files,
 *                                          their own name, ID, start page (electron/main.js
 *                                          reads appKind) and files' names, so each installs
 *                                          beside Hand Tracker
 * The Mac app is signed ad hoc (no Apple Developer ID), so macOS asks before opening it the first
 * time (see the README); it carries electron/input-helper-mac, built here first.
 * The .deb's install and removal scripts are electron-builder's own plus build/linux/*-*.sh
 * (the USB rule OAK cameras need, and the virtual mouse and keyboard's rule for Wayland desktops).
 */
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PLATFORM = { portable: "--win", nsis: "--win", deb: "--linux", mac: "--mac" };
const TARGET = { portable: "portable", nsis: "nsis", deb: "deb", mac: "dmg" };
const target = PLATFORM[process.argv[2]] ? process.argv[2] : "portable";
const arch = process.argv.includes("--arm64") ? "arm64" : process.argv.includes("--x64") ? "x64" : null;
// The apps of their own (--app): their names, and what they say about themselves.
const APPS = {
  mouse: {
    name: "Hand Mouse", id: "com.handtracker.mouse", slug: "hand-mouse", file: "HandMouse",
    synopsis: "Your hand as a mouse: for this computer, from a phone, or for an iPhone",
    camera: "Hand Mouse follows your hand with the camera.",
    rules: ["uinput"], // (the virtual mouse and keyboard on a Wayland desktop; no OAK cameras, no view for XR glasses)
  },
  remote: {
    name: "Remote Recording", id: "com.handtracker.remote", slug: "remote-recording", file: "RemoteRecording",
    synopsis: "Start and stop recording on camera rigs, or be one",
    camera: "Remote Recording records hand motion with the cameras when a phone or browser starts it.",
    rules: ["kinect", "oak", "ps4cam", "viture"], // (OAK cameras, Kinects and PS4 cameras; VITURE glasses; no hand mouse)
  },
  converter: {
    name: "Recording Converter", id: "com.handtracker.converter", slug: "recording-converter", file: "RecordingConverter",
    synopsis: "Open hand and motion capture recordings and videos, and convert them to other formats",
    camera: "Recording Converter doesn't use the camera.",
    rules: ["viture"], // (no cameras, no hand mouse; a take in 3D or a video seen in VITURE glasses)
  },
  // (3D Models: the 3D Models page alone, 2026-12-02; filming with an OAK camera's or a Kinect's depth too)
  models: {
    name: "3D Models", id: "com.handtracker.models", slug: "3d-models", file: "3DModels",
    synopsis: "Build 3D models of small objects from pictures, look around them and save them in other formats",
    camera: "3D Models films an object with the camera to build its model, and sees your hands to turn the model.",
    rules: ["kinect", "oak", "viture"], // (OAK cameras and Kinects; VITURE glasses; no hand mouse)
  },
  // (Plant & Fungus Namer: its page alone, 2026-12-23)
  plants: {
    name: "Plant & Fungus Namer", id: "com.handtracker.plants", slug: "plant-fungus-namer", file: "PlantFungusNamer",
    synopsis: "Name plants and fungi of North America with the camera, or in a photo or video (a beta)",
    camera: "Plant & Fungus Namer looks at plants and fungi with the camera to name them.",
    rules: ["viture"], // (webcams only, no hand mouse; VITURE glasses)
  },
  // (Sign Reader: its page alone, 2026-12-25)
  signs: {
    name: "Sign Reader", id: "com.handtracker.signs", slug: "sign-reader", file: "SignReader",
    synopsis: "Read American Sign Language with the camera, or in a video (a beta)",
    camera: "Sign Reader watches the signs you or someone else makes, to write them down.",
    rules: ["viture"], // (webcams only, no hand mouse; VITURE glasses)
  },
  // (Recipe Builder: its page alone, 2026-12-31)
  recipes: {
    name: "Recipe Builder", id: "com.handtracker.recipes", slug: "recipe-builder", file: "RecipeBuilder",
    synopsis: "Turn a cooking video and its recipe into one page with a clip next to each step",
    camera: "Recipe Builder doesn't use the camera.",
    rules: [], // (no cameras, no hand mouse, no view for XR glasses)
  },
  cluster: {
    name: "Cluster", id: "com.handtracker.cluster", slug: "hand-tracker-cluster", file: "Cluster",
    synopsis: "Your Raspberry Pis in one place: their health, camera rigs and updates",
    // (its Call tab: all of Cluster Call, 2026-11-29; as on the iPhone, scripts/ios-variant.js)
    camera: "Cluster's Call tab sends your camera's picture to the device you're calling.",
    microphone: "Cluster's Call tab sends your voice to the device you're calling.",
    rules: ["viture"], // (no cameras, no hand mouse; its Call tab in VITURE glasses)
  },
  clustercall: {
    name: "Cluster Call", id: "com.handtracker.clustercall", slug: "cluster-call", file: "ClusterCall",
    synopsis: "Video calls between your own devices over Tailscale",
    camera: "Cluster Call sends your camera's picture to the device you're calling.",
    microphone: "Cluster Call sends your voice to the device you're calling.",
    rules: ["viture"], // (webcams only; a rig's OAK, Kinect or PS4 camera through Hand Tracker; VITURE glasses)
  },
};
const appAt = process.argv.indexOf("--app");
const appKind = appAt >= 0 ? process.argv[appAt + 1] : null;
if (appAt >= 0 && !APPS[appKind]) {
  console.error("--app is mouse (Hand Mouse), remote (Remote Recording), converter (Recording Converter), models (3D Models), plants (Plant & Fungus Namer), signs (Sign Reader), recipes (Recipe Builder), cluster (Cluster) or clustercall (Cluster Call).");
  process.exit(1);
}
// The commit it's built from (Cluster's service reads it from a Pi's Hand Tracker, to tell whether
// GitHub's latest build is newer).
const commit = (() => {
  if (/^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA || "")) return process.env.GITHUB_SHA;
  const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  return git.status === 0 && /^[0-9a-f]{40}$/.test(git.stdout.trim()) ? git.stdout.trim() : null;
})();
const variant = APPS[appKind] || null;
// npm installs the ffmpeg for the computer it runs on, and the app bundles that one.
if (target === "deb" && process.platform !== "linux") {
  console.error("Build the .deb on Linux (or in WSL): the app bundles the ffmpeg npm installed, which here is for " + process.platform + ".");
  process.exit(1);
}
if (target === "mac") {
  if (process.platform !== "darwin") {
    console.error("Build the Mac app on a Mac (GitHub's macOS runners do: .github/workflows/build-apps.yml).");
    process.exit(1);
  }
  try {
    require("./build-mac-helper.js").buildMacHelper();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}

// For another processor, the app bundles that processor's ffmpeg instead, for this build only.
const ffmpegDir = path.join(__dirname, "..", "node_modules", "ffmpeg-static");
const ffmpeg = path.join(ffmpegDir, "ffmpeg");
const swapFfmpeg = target !== "portable" && target !== "nsis" && arch && arch !== process.arch;
if (swapFfmpeg) {
  fs.renameSync(ffmpeg, ffmpeg + ".host");
  const got = spawnSync(process.execPath, [path.join(ffmpegDir, "install.js")], {
    stdio: "inherit",
    env: { ...process.env, npm_config_arch: arch, npm_config_platform: process.platform },
  });
  if (got.status !== 0) {
    fs.renameSync(ffmpeg + ".host", ffmpeg);
    console.error(`Couldn't download ffmpeg for ${arch}.`);
    process.exit(1);
  }
}

// A script given to electron-builder replaces its own (which links the app into /usr/bin and
// sets up Chromium's sandbox), so ours are its own with our parts added. (In them,
// "$" + "{Name}" is one of electron-builder's template values: the OAK parts don't use that.)
function linuxScripts() {
  const templates = path.join(path.dirname(require.resolve("app-builder-lib/package.json")), "templates", "linux");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hand-tracker-deb-"));
  const out = [];
  for (const [name, option] of [["after-install", "afterInstall"], ["after-remove", "afterRemove"]]) {
    const own = fs.readFileSync(path.join(templates, `${name}.tpl`), "utf8");
    // build/linux/<name>-*.sh: the OAK cameras' rule, the Kinect's, the PS4 camera's, the virtual mouse and keyboard's, and
    // the VITURE glasses'.
    const linux = path.join(__dirname, "..", "build", "linux");
    // (An app of its own: only the rules it needs, under its own name, so removing it leaves
    // Hand Tracker's.)
    const ours = fs
      .readdirSync(linux)
      .filter((f) => f.startsWith(`${name}-`) && f.endsWith(".sh"))
      .filter((f) => !variant || variant.rules.includes(f.slice(name.length + 1, -3)))
      .sort()
      .map((f) => fs.readFileSync(path.join(linux, f), "utf8"))
      .map((text) => (variant ? text.replace(/hand-tracker-(oak|uinput|kinect|ps4cam|viture)\.rules/g, `${variant.slug}-$1.rules`).replace(/Hand Tracker/g, variant.name) : text));
    const file = path.join(dir, `${name}.tpl`);
    fs.writeFileSync(file, [own.trimEnd(), ...ours].join("\n\n").replace(/\r\n/g, "\n"));
    out.push(`-c.deb.${option}="${file}"`);
  }
  return out;
}

// An app of its own's settings, over package.json's. (Its files' names are written out here, not
// with electron-builder's \${…} values: the shell would take those for its own.)
function ownApp() {
  const version = require("../package.json").version;
  const builtFor = arch || process.arch;
  const q = (text) => `"${text}"`;
  return [
    `-c.appId=${variant.id}`,
    `-c.productName=${q(variant.name)}`,
    `-c.extraMetadata.name=${variant.slug}`,
    `-c.extraMetadata.productName=${q(variant.name)}`,
    `-c.extraMetadata.appKind=${appKind}`,
    `-c.extraMetadata.desktopName=${variant.slug}.desktop`,
    `-c.portable.artifactName=${variant.file}-${version}-portable.exe`,
    `-c.nsis.artifactName=${variant.file}-${version}-setup.exe`,
    `-c.linux.executableName=${variant.slug}`,
    `-c.linux.synopsis=${q(variant.synopsis)}`,
    `-c.deb.packageName=${variant.slug}`,
    `-c.deb.artifactName=${variant.slug}_${version}_${builtFor === "arm64" ? "arm64" : "amd64"}.deb`,
    `-c.dmg.artifactName=${variant.file}-${version}-mac-${builtFor === "arm64" ? "arm64" : "x64"}.dmg`,
    `-c.mac.extendInfo.NSCameraUsageDescription=${q(variant.camera)}`,
    ...(variant.microphone ? [`-c.mac.extendInfo.NSMicrophoneUsageDescription=${q(variant.microphone)}`] : []),
  ];
}

// three.js's examples (its loaders, exporters and controls: 3D Models, the viewer, the main page) copied beside the app
// as three-examples/: electron-builder leaves every node_modules folder named "examples" out, whatever "files" says
// (NodeModuleCopyHelper), so a built app had none (the user's Pi, 2026-12-02: "three.js's loaders aren't on this
// page"); the app serves node_modules/three/examples/ from there (electron/main.js).
const threeExamples = path.join(__dirname, "..", "three-examples");
fs.rmSync(threeExamples, { recursive: true, force: true });
fs.cpSync(path.join(__dirname, "..", "node_modules", "three", "examples", "js"), path.join(threeExamples, "js"), { recursive: true });

let status = 1;
try {
  const args = ["electron-builder", PLATFORM[target], TARGET[target], ...(arch ? [`--${arch}`] : []), `-c.extraMetadata.buildTime=${new Date().toISOString()}`, ...(commit ? [`-c.extraMetadata.commit=${commit}`] : [])];
  if (target === "deb") args.push(...linuxScripts());
  if (variant) args.push(...ownApp());
  const result = spawnSync("npx", args, { stdio: "inherit", shell: true });
  status = result.status === null ? 1 : result.status;
} finally {
  fs.rmSync(threeExamples, { recursive: true, force: true });
  if (swapFfmpeg) {
    fs.rmSync(ffmpeg, { force: true });
    fs.renameSync(ffmpeg + ".host", ffmpeg);
  }
}
process.exit(status);
