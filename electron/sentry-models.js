/**
 * sentry-models.js — Sentry mode's models for the Windows, Mac and Linux app (the page's
 * sentry-models.js says what they are): each downloaded the first time it's wanted (from this
 * project's sentry-models releases), checked against its size and SHA-256, and kept in the
 * app's data folder (<userData>/models). A copy kept there that isn't whole is downloaded again;
 * the ones before (SentryModels.OLD) are deleted. HAND_TRACKER_SENTRY_MODELS_URL (a folder's
 * address, ending in /) downloads them from elsewhere (the checks).
 *
 *   await sentryModel(dataDir, fetchFn, which [, expect, onBytes])   // its bytes (a Buffer); onBytes(n): so many so far
 *   hasModel(dataDir, which), removeModel(dataDir, which)   // kept there already? (by its size); let go of again
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { MODELS, OLD, patiently } = require("../sentry-models.js");

const whole = (data, expect) => !!data && data.length === expect.size && crypto.createHash("sha256").update(data).digest("hex") === expect.sha256;
const downloading = {}; // (one download of each at a time)

async function sentryModel(dataDir, fetchFn, which, expect = MODELS[which], onBytes = null) {
  if (!expect) throw new Error(`no such model (${which})`);
  const dir = path.join(dataDir, "models");
  const file = path.join(dir, expect.name);
  const kept = await fs.promises.readFile(file).catch(() => null);
  if (whole(kept, expect)) return kept;
  if (!downloading[expect.name]) {
    downloading[expect.name] = (async () => {
      for (const old of OLD) await fs.promises.rm(path.join(dir, old), { force: true }).catch(() => {});
      const base = process.env.HAND_TRACKER_SENTRY_MODELS_URL;
      const data = await patiently(async () => {
        const res = await fetchFn(base ? base + expect.name : expect.url);
        if (!res.ok) throw Object.assign(new Error(`its model's download failed (${res.status})`), { status: res.status });
        if (!onBytes || !res.body || !res.body.getReader) return Buffer.from(await res.arrayBuffer());
        const chunks = [], reader = res.body.getReader();
        for (let n = 0, told = 0; ; ) {
          const { done, value } = await reader.read();
          if (done) return Buffer.concat(chunks);
          chunks.push(value);
          n += value.length;
          if (n - told > 400000) onBytes((told = n));
        }
      });
      if (!whole(data, expect)) throw new Error("its model didn't download whole (it didn't match its checksum)");
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(file + ".part", data);
      await fs.promises.rename(file + ".part", file);
      return data;
    })().finally(() => delete downloading[expect.name]);
  }
  return downloading[expect.name];
}

const fileOf = (dataDir, which) => MODELS[which] && path.join(dataDir, "models", MODELS[which].name);
async function hasModel(dataDir, which) {
  const st = MODELS[which] && (await fs.promises.stat(fileOf(dataDir, which)).catch(() => null));
  return !!st && st.size === MODELS[which].size;
}
async function removeModel(dataDir, which) {
  if (MODELS[which]) await fs.promises.rm(fileOf(dataDir, which), { force: true });
}

module.exports = { sentryModel, hasModel, removeModel };
