/**
 * sign-host.js — Sign Reader's full translation (sign-translator.js) done on this computer for another of the user's
 * devices (remote-record.js signsApi asks, sign-host.html does it, in a window that's never shown). One at a time; its
 * window, and with it the networks' memory, goes once it's done or its device has gone quiet.
 *
 *   const host = new SignHost({ open: () => BrowserWindow, ready: async () => boolean })
 *   await host.tools()            // { ready (its files are here), slow (a small computer), busy }
 *   await host.start(by)          // { id }; by: whose it is (asked again, its answer lost on the way: the same one)
 *   await host.ask(id, what, data)   // what sign-host.js answers: "add", "read", "state"
 *   host.finish(id)
 *   ipcMain.on("signs:answer") -> host.answered(webContents, id, answer)
 */
const crypto = require("crypto");
const os = require("os");

const QUIET_MS = 3 * 60 * 1000; // (a device not heard from this long has gone)
const BUSY_MS = 20000; // (one heard from this lately keeps its turn)
const ANSWER_MS = 55000;

class SignHost {
  constructor({ open, ready }) {
    this.open = open;
    this.ready = ready;
    this.job = null; // { id, win, loaded, at, asked: Map }
    this.next = 1;
  }
  busy() {
    return !!this.job && Date.now() - this.job.at < BUSY_MS;
  }
  async tools() {
    const cpus = os.cpus() || [];
    return { ready: await this.ready(), slow: process.platform === "linux" && /^arm/.test(process.arch), cores: cpus.length, busy: this.busy() };
  }
  async start(by = "") {
    if (by && this.job && this.job.by === by) {
      const { id } = this.job;
      await this.ask(id, "start");
      return { id };
    }
    if (this.busy()) throw Object.assign(new Error("it's translating for another device now: try again once that's done"), { status: 409 });
    this.finish();
    const win = this.open(), job = { id: crypto.randomBytes(6).toString("hex"), by, win, at: Date.now(), asked: new Map() };
    this.job = job;
    job.loaded = new Promise((resolve, reject) => {
      win.webContents.once("did-finish-load", resolve);
      win.webContents.once("did-fail-load", () => reject(new Error("its translator didn't open")));
      win.once("closed", () => reject(new Error("its translator was closed")));
    });
    job.loaded.catch(() => {});
    win.on("closed", () => this.over(job));
    win.webContents.on("render-process-gone", () => this.over(job));
    job.timer = setInterval(() => Date.now() - job.at > QUIET_MS && this.over(job), 10000);
    if (job.timer.unref) job.timer.unref();
    await this.ask(job.id, "start");
    return { id: job.id };
  }
  async ask(id, what, data = null) {
    const job = this.job;
    if (!job || job.id !== id) throw Object.assign(new Error("that translation isn't being done here any more"), { status: 404 });
    job.at = Date.now();
    await job.loaded;
    if (job !== this.job) throw Object.assign(new Error("Stopped."), { status: 404 });
    const n = this.next++;
    return new Promise((resolve, reject) => {
      const late = setTimeout(() => (job.asked.delete(n), reject(new Error("its translator didn't answer"))), ANSWER_MS);
      job.asked.set(n, (answer) => (clearTimeout(late), resolve(answer)));
      job.win.webContents.send("signs:ask", { id: n, what, data });
    });
  }
  answered(wc, n, answer) {
    const job = this.job;
    if (!job || job.win.isDestroyed() || job.win.webContents !== wc || !job.asked.has(n)) return;
    job.at = Date.now();
    job.asked.get(n)(answer);
    job.asked.delete(n);
  }
  finish(id = this.job && this.job.id) {
    if (this.job && this.job.id === id) this.over(this.job);
  }
  over(job) {
    clearInterval(job.timer);
    if (this.job === job) this.job = null;
    for (const done of job.asked.values()) done({ error: "its translator was closed" });
    job.asked.clear();
    if (!job.win.isDestroyed()) job.win.destroy();
  }
}

module.exports = { SignHost };
