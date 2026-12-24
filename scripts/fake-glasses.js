// A stand-in for VITURE's glasses on WebHID, for trying glasses.js in a page: window.FakeGlasses.
//   FakeGlasses.plug({ productId, way, quaternion })   way: which of Glasses.packets.WAYS it answers to (0-2)
//   FakeGlasses.turn({ yaw, pitch, roll }, ms)   degrees, ours (left, up, tilted left: +)
(() => {
  const devices = [], said = [];
  const mk = (productId, interfaceNumber, usagePage) => {
    const d = new EventTarget();
    Object.assign(d, { vendorId: 0x35ca, productId, productName: "VITURE", opened: false, collections: [{ usagePage, usage: 1 }], interfaceNumber,
      async open() { d.opened = true; }, async close() { d.opened = false; },
      async sendReport(id, data) { said.push({ interfaceNumber, id, bytes: [...new Uint8Array(data.buffer || data)] }); if (interfaceNumber === 1) command(new Uint8Array(data.buffer || data)); } });
    return d;
  };
  const F = { yaw: 0, pitch: 0, roll: 0, on: false, way: 0, quaternion: false, rate: 100, said, devices, flip: null };
  let timer = null, move = null, count = 0;
  const crc = (b, from, to, c) => { for (let i = from; i < to; i++) { c ^= b[i] << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff; } return c; };
  function command(b) {
    // answered only when written the way this model takes
    const n = b[4] | (b[5] << 8), last = 6 + n - 1, ended = b[last] === 3 && last >= 19;
    const good = F.way === 1 ? (!ended && crc(b, 4, 19, 0) === (b[2] | (b[3] << 8))) : (ended && crc(b, 4, last + 1, 0xffff) === ((b[2] << 8) | b[3]) && (F.way === 0 ? b.length === 20 : b.length === 64));
    if (!good || b[1] !== 0xfe || b[14] !== 0x15) return;
    F.on = b[18] === 1;
    clearInterval(timer);
    if (F.on) timer = setInterval(send, 1000 / F.rate);
  }
  function packet() {
    const b = new Uint8Array(64), v = new DataView(b.buffer), D = Math.PI / 180;
    b.set([0xff, 0xfc, 0, 0, 0x30, 0]);
    // as sent: roll about ahead, pitch about left, yaw about up
    let a = [-F.roll, -F.pitch, F.yaw];
    if (F.flip) a = F.flip(a);
    a.forEach((x, i) => v.setFloat32(18 + 4 * i, x + (F.shake || 0) * (Math.random() - 0.5)));
    if (F.quaternion) {
      const [x, y, z, w] = Glasses.math.fromAngles(F.yaw * D, F.pitch * D, F.roll * D);
      [w, -z, -x, y].forEach((q, i) => v.setFloat32(38 + 4 * i, q));
    }
    return b;
  }
  // (the head turns whether they're sending or not)
  function turning() {
    if (!move) return;
    const { from, to, done } = move, t = Math.min(1, (performance.now() - move.at) / move.ms);
    for (const k of ["yaw", "pitch", "roll"]) F[k] = from[k] + (to[k] - from[k]) * t;
    if (t >= 1) { clearInterval(move.timer); move = null; done(); }
  }
  function send() {
    turning();
    const e = new Event("inputreport");
    e.data = new DataView(packet().buffer);
    e.reportId = 0;
    if (devices[0] && devices[0].opened) devices[0].dispatchEvent(e);
    count++;
  }
  F.plug = ({ productId = 0x1019, way = 0, quaternion = false } = {}) => {
    devices.splice(0, 9, mk(productId, 0, 0xff00), mk(productId, 1, 0xff00));
    Object.assign(F, { way, quaternion, on: false });
    for (const d of devices) { const e = new Event("connect"); e.device = d; navigator.hid.dispatchEvent(e); }
  };
  F.unplug = () => { clearInterval(timer); F.on = false; for (const d of devices.splice(0)) { const e = new Event("disconnect"); e.device = d; navigator.hid.dispatchEvent(e); } };
  F.turn = (to, ms = 300) => new Promise((done) => {
    if (move) { clearInterval(move.timer); move.done(); }
    const from = { yaw: F.yaw, pitch: F.pitch, roll: F.roll };
    move = { at: performance.now(), ms, from, to: { ...from, ...to }, done, timer: setInterval(turning, 10) };
  });
  F.count = () => count;
  let hid = navigator.hid;
  if (!hid) { hid = new EventTarget(); Object.defineProperty(navigator, "hid", { value: hid, configurable: true }); }
  Object.defineProperty(hid, "getDevices", { value: async () => [...devices], configurable: true });
  Object.defineProperty(hid, "requestDevice", { value: async () => [...devices], configurable: true });
  window.FakeGlasses = F;
})();
