"use strict";
/**
 * cluster-ftp.js — the FTP link to a device's shared folders, for the Cluster app on a computer (the user, 2026-12-02:
 * "allow computers to run the ftp as well": both ways, so a computer opens a Pi's or a PC's shared folders as a phone
 * does; the phones' are android/.../FtpPlugin.java and ios/App/App/ClusterFtp.swift, the devices' side
 * cluster/node/modules/ftp.py). The same calls as the phones' Ftp plugin, for cluster.js's Shared folders:
 *   list({ target, path })                  -> { path, entries: [{ name, dir, size, time }] }
 *   mkdir({ target, path })                 -> {}
 *   download({ target, path, name, size }, onProgress, saveAs) -> { saved }   saveAs(name): where (null: not fetched)
 *   upload({ target, dir }, pickFile)        -> { name, size }                  pickFile(): a file's path (null: none)
 * Its login: asked of the device itself (GET /api/ftp/login, which only this account's own devices may ask), good for
 * this computer's address only. Only over Tailscale (the device takes nothing else; simulated, on this computer);
 * passive FTP (EPSV, else PASV, its data from the same address), binary.
 */
const fs = require("fs");
const net = require("net");
const path = require("path");

const LOGIN_MS = 60 * 60 * 1000; // (asked again after this: the device keeps it 12 h)
const WAIT_MS = 30000;
const PATH = /^\/[^\u0000-\u001f]{0,1000}$/;
const NAME = /^[^/\\\u0000-\u001f]{1,200}$/;

// One FTP control connection: send(command) -> { code, text }, the replies read whole (several lines too).
class Control {
  constructor(sock) {
    this.sock = sock;
    this.buf = "";
    this.lines = [];
    this.waiting = null;
    this.closed = null;
    sock.setEncoding("utf8");
    sock.on("data", (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        this.lines.push(this.buf.slice(0, i).replace(/\r$/, ""));
        this.buf = this.buf.slice(i + 1);
      }
      this.feed();
    });
    const end = (why) => {
      this.closed = this.closed || why;
      this.feed();
    };
    sock.on("error", (e) => end(e.message));
    sock.on("close", () => end("The device closed the link."));
  }

  feed() {
    if (!this.waiting) return;
    // (a reply: "123 text", or "123-text" ... up to "123 text")
    if (this.lines.length) {
      const first = this.lines[0];
      const m = /^(\d{3})([ -])/.exec(first);
      if (!m) {
        this.lines.shift();
        return this.feed();
      }
      let last = 0;
      if (m[2] === "-") {
        last = this.lines.findIndex((l, i) => i > 0 && l.startsWith(m[1] + " "));
        if (last < 0) return this.closed ? this.fail(this.closed) : undefined;
      }
      const text = this.lines.splice(0, last + 1).map((l) => l.replace(/^\d{3}[ -]/, "")).join("\n");
      const w = this.waiting;
      this.waiting = null;
      clearTimeout(w.timer);
      return w.resolve({ code: Number(m[1]), text });
    }
    if (this.closed) this.fail(this.closed);
  }

  fail(why) {
    const w = this.waiting;
    this.waiting = null;
    if (w) {
      clearTimeout(w.timer);
      w.reject(new Error(why));
    }
  }

  reply() {
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject, timer: setTimeout(() => this.fail("The device didn't answer."), WAIT_MS) };
      this.feed();
    });
  }

  send(cmd) {
    if (/[\r\n]/.test(cmd)) return Promise.reject(new Error("Not a name it can use."));
    this.sock.write(cmd + "\r\n");
    return this.reply();
  }

  close() {
    try {
      this.sock.end("QUIT\r\n");
    } catch {}
    setTimeout(() => this.sock.destroy(), 1000).unref();
  }
}

const connect = (host, port) =>
  new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    const timer = setTimeout(() => sock.destroy(new Error("The device's FTP link didn't answer.")), 10000);
    sock.once("connect", () => {
      clearTimeout(timer);
      resolve(sock);
    });
    sock.once("error", (e) => {
      clearTimeout(timer);
      reject(e.code === "ECONNREFUSED" ? new Error("The device's FTP link isn't on (Get the FTP server, under its FTP link).") : e);
    });
  });

const expect = (r, codes, what) => {
  if (!codes.includes(r.code)) throw new Error(`${what}: ${r.text || `it answered ${r.code}`}`);
  return r;
};

class ClusterFtp {
  // cluster: electron/cluster.js's Cluster (which knows the devices, and asks them)
  constructor(cluster) {
    this.cluster = cluster;
    this.logins = new Map(); // target -> { user, key, port, at }
  }

  async login(target, again = false) {
    const t = this.cluster.target(target);
    const had = this.logins.get(t);
    if (had && !again && Date.now() - had.at < LOGIN_MS) return had;
    const a = await this.cluster.ask(t, "GET", "/api/ftp/login");
    if (a.status !== 200 || !a.key) throw new Error(a.error || `It didn't give a login (it answered ${a.status}).`);
    const got = { user: String(a.user || "computer"), key: String(a.key), port: Number(a.port) || 2121, at: Date.now() };
    this.logins.set(t, got);
    return got;
  }

  // A logged-in control connection to the device (once more with a new login, if the device forgot the last one).
  async open(target) {
    const host = this.cluster.target(target).split(":")[0];
    for (let attempt = 0; ; attempt++) {
      const l = await this.login(target, attempt > 0);
      const c = new Control(await connect(host, l.port));
      try {
        expect(await c.reply(), [220], "Its FTP link");
        const u = await c.send(`USER ${l.user}`);
        const p = u.code === 331 ? await c.send(`PASS ${l.key}`) : u;
        if (p.code === 530 && attempt === 0) {
          c.close();
          continue;
        }
        expect(p, [230], "It didn't take this computer");
        expect(await c.send("TYPE I"), [200], "Binary");
        c.host = host;
        return c;
      } catch (e) {
        c.close();
        throw e;
      }
    }
  }

  // A passive data connection, then the command that uses it: -> the data socket, once the device says it's coming.
  async data(c, cmd) {
    let port = null;
    const e = await c.send("EPSV");
    if (e.code === 229) port = Number((/\|\|\|(\d+)\|/.exec(e.text) || [])[1]);
    if (!port) {
      const p = expect(await c.send("PASV"), [227], "Passive");
      const n = (/(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/.exec(p.text) || []).map(Number);
      if (n.length === 7) port = n[5] * 256 + n[6];
    }
    if (!port) throw new Error("The device gave no address for the data.");
    const sock = await connect(c.host, port); // (its own address: never another the device names)
    const r = await c.send(cmd);
    if (r.code !== 150 && r.code !== 125) {
      sock.destroy();
      throw new Error(r.text || `It answered ${r.code}.`);
    }
    return sock;
  }

  async list({ target, path: p } = {}) {
    const dir = String(p || "/");
    if (!PATH.test(dir)) throw new Error("Not a folder there.");
    const c = await this.open(target);
    try {
      const sock = await this.data(c, `MLSD ${dir}`);
      const chunks = [];
      await new Promise((resolve, reject) => {
        sock.on("data", (d) => chunks.push(d));
        sock.on("end", resolve);
        sock.on("error", reject);
      });
      expect(await c.reply(), [226, 250], "The list");
      const entries = [];
      for (const line of Buffer.concat(chunks).toString("utf8").split(/\r?\n/)) {
        const at = line.indexOf(" ");
        if (at < 0) continue;
        const facts = {};
        for (const f of line.slice(0, at).split(";")) {
          const [k, v] = f.split("=");
          if (k) facts[k.toLowerCase()] = v || "";
        }
        const name = line.slice(at + 1);
        const type = (facts.type || "").toLowerCase();
        if (!name || type === "cdir" || type === "pdir" || name === "." || name === "..") continue;
        const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(facts.modify || "");
        entries.push({
          name,
          dir: type === "dir" || type.startsWith("os.unix=slink") ? true : false,
          size: Number(facts.size) || 0,
          time: m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0,
        });
      }
      return { path: dir, entries };
    } finally {
      c.close();
    }
  }

  async mkdir({ target, path: p } = {}) {
    const dir = String(p || "");
    if (!PATH.test(dir) || dir === "/") throw new Error("Not a folder there.");
    const c = await this.open(target);
    try {
      expect(await c.send(`MKD ${dir}`), [257], "The new folder");
      return {};
    } finally {
      c.close();
    }
  }

  // A file of the device's, saved where saveAs(name) says (its progress: onProgress({ name, got, size })).
  async download({ target, path: p, name, size } = {}, onProgress = () => {}, saveAs = async () => null) {
    const file = String(p || "");
    const base = String(name || path.posix.basename(file));
    if (!PATH.test(file) || !NAME.test(base)) throw new Error("Not a file there.");
    const out = await saveAs(base);
    if (!out) return { saved: null };
    const total = Number(size) || 0;
    const c = await this.open(target);
    const part = out + ".part";
    try {
      const sock = await this.data(c, `RETR ${file}`);
      const w = fs.createWriteStream(part);
      let got = 0;
      let told = 0;
      await new Promise((resolve, reject) => {
        sock.on("data", (d) => {
          got += d.length;
          if (Date.now() - told > 250) {
            told = Date.now();
            onProgress({ name: base, got, size: total });
          }
        });
        sock.on("error", reject);
        w.on("error", reject);
        w.on("finish", resolve);
        sock.pipe(w);
      });
      expect(await c.reply(), [226, 250], base);
      await fs.promises.rename(part, out);
      onProgress({ name: base, got, size: total || got });
      return { saved: out };
    } catch (e) {
      await fs.promises.unlink(part).catch(() => {});
      throw e;
    } finally {
      c.close();
    }
  }

  // A file of this computer's (pickFile(): its path, or null), sent into a folder of the device's.
  async upload({ target, dir } = {}, pickFile = async () => null) {
    const into = String(dir || "");
    if (!PATH.test(into) || into === "/") throw new Error("Not a folder there.");
    const from = await pickFile();
    if (!from) throw new Error("No file picked.");
    const name = path.basename(from);
    if (!NAME.test(name)) throw new Error("That file's name can't be sent.");
    const size = (await fs.promises.stat(from)).size;
    const c = await this.open(target);
    try {
      const sock = await this.data(c, `STOR ${into.replace(/\/+$/, "")}/${name}`);
      await new Promise((resolve, reject) => {
        const r = fs.createReadStream(from);
        r.on("error", reject);
        sock.on("error", reject);
        sock.on("close", resolve);
        r.pipe(sock);
      });
      expect(await c.reply(), [226, 250], name);
      return { name, size };
    } finally {
      c.close();
    }
  }
}

module.exports = { ClusterFtp };
