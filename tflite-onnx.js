/**
 * tflite-onnx.js — MediaPipe's hand, body-pose and face models (.tflite) made into ONNX models, in the browser,
 * for hands-cpu-worker.js. Where a browser has no WebGL (Chrome with "Use graphics acceleration when
 * available" off, or no graphics card it can use: from Chrome 159 it no longer turns to its own software
 * WebGL there), MediaPipe can't take a picture at all (its pictures only go in through WebGL), so the
 * same models run in ONNX Runtime's WebAssembly build instead, on the processor.
 *
 * It knows what MediaPipe's palm detection, hand landmark, pose detection and pose landmark models, and its
 * face landmarker's face detection, face landmark and expression (blendshape) models, are made of, and nothing
 * more (anything else stops it, saying what): CONV_2D, DEPTHWISE_CONV_2D, PRELU, RELU, ADD, SUB, MUL, DIV,
 * SQUARED_DIFFERENCE, NEG, SQRT, RSQRT, MAX_POOL_2D, PAD, RESIZE_BILINEAR, DEPTH_TO_SPACE, RESHAPE, TRANSPOSE,
 * STRIDED_SLICE, CONCATENATION, MEAN, SUM, FULLY_CONNECTED, LOGISTIC, and DEQUANTIZE and DENSIFY of their
 * float16 weights (made float32 here, and the pose detector's sparse ones whole). Pictures are channels first
 * inside (NCHW): a model that takes a picture takes "input", [1, 3, H, W] (RGB planes); one that takes
 * anything else (the expression model's points) takes "input" as the .tflite does. Its outputs are the
 * .tflite's, by name and shape.
 *
 *   TfliteOnnx.convert(bytes) -> { model: Uint8Array (the ONNX model), input: "input",
 *                                  inputShape: [1, 3, H, W] (or the .tflite's own), outputs: { name: shape, ... } }
 */
(function (root) {
  "use strict";

  // The .tflite's operations (schema.fbs's BuiltinOperator) and tensor types (TensorType) known here.
  const OP = { ADD: 0, CONCATENATION: 2, CONV_2D: 3, DEPTHWISE_CONV_2D: 4, DEPTH_TO_SPACE: 5, DEQUANTIZE: 6, FULLY_CONNECTED: 9,
    LOGISTIC: 14, MAX_POOL_2D: 17, MUL: 18, RELU: 19, RESHAPE: 22, RESIZE_BILINEAR: 23, PAD: 34, TRANSPOSE: 39, MEAN: 40, SUB: 41, DIV: 42,
    STRIDED_SLICE: 45, PRELU: 54, NEG: 59, SUM: 74, SQRT: 75, RSQRT: 76, SQUARED_DIFFERENCE: 99, DENSIFY: 124 };
  const FLOAT32 = 0, FLOAT16 = 1, INT32 = 2;

  // ---------- the .tflite, read (a FlatBuffer: TensorFlow Lite's schema.fbs) ----------
  function flatbuffer(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = new TextDecoder();
    function table(pos) {
      const vt = pos - dv.getInt32(pos, true);
      const vtSize = dv.getUint16(vt, true);
      const at = (id) => (4 + 2 * id < vtSize ? dv.getUint16(vt + 4 + 2 * id, true) : 0);
      const ref = (id) => (at(id) ? pos + at(id) + dv.getUint32(pos + at(id), true) : -1);
      const vec = (id) => {
        const p = ref(id);
        return p < 0 ? null : { start: p + 4, n: dv.getUint32(p, true) };
      };
      return {
        int8: (id, d = 0) => (at(id) ? dv.getInt8(pos + at(id)) : d),
        int32: (id, d = 0) => (at(id) ? dv.getInt32(pos + at(id), true) : d),
        uint32: (id, d = 0) => (at(id) ? dv.getUint32(pos + at(id), true) : d),
        bool: (id, d = false) => (at(id) ? dv.getUint8(pos + at(id)) !== 0 : d),
        string(id) {
          const v = vec(id);
          return v ? text.decode(bytes.subarray(v.start, v.start + v.n)) : "";
        },
        table(id) {
          const p = ref(id);
          return p < 0 ? null : table(p);
        },
        tables(id) {
          const v = vec(id), out = [];
          for (let i = 0; v && i < v.n; i++) out.push(table(v.start + 4 * i + dv.getUint32(v.start + 4 * i, true)));
          return out;
        },
        ints(id) {
          const v = vec(id), out = [];
          for (let i = 0; v && i < v.n; i++) out.push(dv.getInt32(v.start + 4 * i, true));
          return out;
        },
        bytes(id) {
          const v = vec(id);
          return v ? bytes.subarray(v.start, v.start + v.n) : null;
        },
        uint16s(id) {
          const v = vec(id), out = [];
          for (let i = 0; v && i < v.n; i++) out.push(dv.getUint16(v.start + 2 * i, true));
          return out;
        },
      };
    }
    return table(dv.getUint32(0, true));
  }

  let halves = null; // every float16 as a float32
  function halfTable() {
    if (!halves) {
      halves = new Float32Array(65536);
      for (let h = 0; h < 65536; h++) {
        const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, f = h & 1023;
        halves[h] = e === 0 ? s * f * 2 ** -24 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15);
      }
    }
    return halves;
  }

  // A constant's values (float16 made float32), from its own copy of the bytes (a FlatBuffer's aren't aligned).
  function constant(type, raw) {
    const copy = new Uint8Array(raw.length);
    copy.set(raw);
    if (type === FLOAT32) return new Float32Array(copy.buffer);
    if (type === INT32) return new Int32Array(copy.buffer);
    if (type === FLOAT16) {
      const h = new Uint16Array(copy.buffer), t = halfTable(), out = new Float32Array(h.length);
      for (let i = 0; i < h.length; i++) out[i] = t[h[i]];
      return out;
    }
    throw new Error(`the .tflite has a constant of a type this converter doesn't know (${type})`);
  }

  // A sparse constant made whole (TensorFlow Lite's DENSIFY, as its FormatConverter does it): `values` are
  // the ones that aren't zero, in the order its dimensions (and blocks of them) are walked, which its
  // SparsityParameters give, with each dimension's size (DENSE) or where its values are (SPARSE_CSR).
  function densify(values, shape, sparsity) {
    const order = sparsity.ints(0), blockMap = sparsity.ints(1), rank = shape.length;
    const indexList = (d, at) => {
      const kind = d.int8(at), v = d.table(at + 1); // a SparseIndexVector: Int32Vector, Uint16Vector or Uint8Vector
      if (!v) return [];
      if (kind === 1) return v.ints(0);
      if (kind === 2) return v.uint16s(0);
      if (kind === 3) return Array.from(v.bytes(0) || []);
      throw new Error(`the .tflite has a sparse index list of a kind this converter doesn't know (${kind})`);
    };
    const dims = sparsity.tables(2).map((d) => (d.int8(0) === 0 ? { size: d.int32(1) } : { segments: indexList(d, 2), indices: indexList(d, 4) }));
    if (dims.length !== order.length) throw new Error("a sparse constant's dimensions don't add up");
    const blockSize = blockMap.map((_, b) => dims[rank + b].size);
    const out = new Float32Array(shape.reduce((a, v) => a * v, 1));
    const at = new Array(order.length).fill(0), orig = new Array(rank);
    let next = 0;
    (function walk(level, prev) {
      if (level === order.length) {
        for (let i = 0; i < rank; i++) orig[order[i]] = at[i];
        for (let i = rank; i < order.length; i++) {
          const b = order[i] - rank, d = blockMap[b];
          orig[d] = orig[d] * blockSize[b] + at[i];
        }
        let flat = 0;
        for (let i = 0; i < rank; i++) flat = flat * shape[i] + orig[i];
        out[flat] = values[next++];
        return;
      }
      const d = dims[level];
      if (d.size !== undefined) {
        for (let i = 0; i < d.size; i++) {
          at[level] = i;
          walk(level + 1, prev * d.size + i);
        }
      } else if (prev + 1 < d.segments.length) {
        for (let i = d.segments[prev]; i < d.segments[prev + 1]; i++) {
          at[level] = d.indices[i];
          walk(level + 1, i);
        }
      }
    })(0, 0);
    if (next !== values.length) throw new Error(`a sparse constant has ${values.length} values, but its layout places ${next}`);
    return out;
  }

  // ---------- the ONNX model, written (protocol buffers: onnx.proto) ----------
  const utf8 = new TextEncoder();
  function varint(value, out) {
    let v = BigInt.asUintN(64, BigInt(value));
    while (v > 0x7fn) {
      out.push(Number(v & 0x7fn) | 0x80);
      v >>= 7n;
    }
    out.push(Number(v));
  }
  // A message, as its parts (written out once, by bytes()).
  class Proto {
    constructor() {
      this.parts = [];
      this.size = 0;
    }
    add(bytes) {
      this.parts.push(bytes);
      this.size += bytes.length;
      return this;
    }
    head(field, wire, length) {
      const b = [];
      varint(field * 8 + wire, b);
      if (length !== undefined) varint(length, b);
      return this.add(Uint8Array.from(b));
    }
    int(field, value) {
      const b = [];
      varint(field * 8, b);
      varint(value, b);
      return this.add(Uint8Array.from(b));
    }
    ints(field, values) {
      for (const v of values) this.int(field, v);
      return this;
    }
    data(field, bytes) {
      return this.head(field, 2, bytes.length).add(bytes);
    }
    string(field, s) {
      return this.data(field, utf8.encode(s));
    }
    message(field, m) {
      this.head(field, 2, m.size);
      for (const p of m.parts) this.add(p);
      return this;
    }
    bytes() {
      const out = new Uint8Array(this.size);
      let o = 0;
      for (const p of this.parts) {
        out.set(p, o);
        o += p.length;
      }
      return out;
    }
  }
  const ONNX_FLOAT = 1, ONNX_INT64 = 7;
  const tensorProto = (name, dims, data) =>
    new Proto().ints(1, dims).int(2, data instanceof BigInt64Array ? ONNX_INT64 : ONNX_FLOAT).string(8, name)
      .data(9, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  function attribute(name, value) {
    const a = new Proto().string(1, name);
    if (typeof value === "string") return a.data(4, utf8.encode(value)).int(20, 3); // STRING
    if (Array.isArray(value)) return a.ints(8, value).int(20, 7); // INTS
    return a.int(3, value).int(20, 2); // INT
  }
  function nodeProto(op, inputs, outputs, attrs) {
    const n = new Proto();
    for (const i of inputs) n.string(1, i);
    for (const o of outputs) n.string(2, o);
    n.string(4, op);
    for (const [k, v] of Object.entries(attrs)) n.message(5, attribute(k, v));
    return n;
  }
  function valueInfo(name, dims) {
    const shape = new Proto();
    for (const d of dims) shape.message(1, new Proto().int(1, d));
    return new Proto().string(1, name).message(2, new Proto().message(1, new Proto().int(1, ONNX_FLOAT).message(2, shape)));
  }

  // A 4-dimensional array's values in another order: out dimension i is the input's perm[i].
  function transpose4(data, shape, perm) {
    const outShape = perm.map((p) => shape[p]);
    const stride = [shape[1] * shape[2] * shape[3], shape[2] * shape[3], shape[3], 1];
    const [A, B, C, D] = outShape, [sa, sb, sc, sd] = perm.map((p) => stride[p]);
    const out = new Float32Array(data.length);
    let k = 0;
    for (let a = 0; a < A; a++) for (let b = 0; b < B; b++) for (let c = 0; c < C; c++) for (let d = 0; d < D; d++) out[k++] = data[a * sa + b * sb + c * sc + d * sd];
    return { data: out, shape: outShape };
  }

  // TensorFlow's SAME padding along one side: [before, after].
  function same(size, k, stride, dilation) {
    const total = Math.max((Math.ceil(size / stride) - 1) * stride + (k - 1) * dilation + 1 - size, 0);
    return [Math.floor(total / 2), total - Math.floor(total / 2)];
  }

  // ---------- the conversion ----------
  function convert(bytes) {
    const model = flatbuffer(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    const codes = model.tables(1).map((c) => Math.max(c.int8(0), c.int32(3)));
    const buffers = model.tables(4);
    const graphs = model.tables(2);
    if (graphs.length !== 1) throw new Error(`the .tflite has ${graphs.length} graphs, not one`);
    const sg = graphs[0];
    const tensors = sg.tables(0).map((t) => ({ shape: t.ints(0), type: t.int8(1), buffer: t.uint32(2), name: t.string(3), sparsity: t.table(6) }));
    const consts = new Map(); // tensor -> its values (in the .tflite's layout)
    tensors.forEach((t, i) => {
      const raw = buffers[t.buffer] && buffers[t.buffer].bytes(0);
      if (raw && raw.length) consts.set(i, constant(t.type, raw));
    });
    const shapeOf = (id) => tensors[id].shape;
    const constOf = (id) => {
      if (!consts.has(id)) throw new Error(`${tensors[id].name} should be a constant`);
      return consts.get(id);
    };

    const nodes = [], inits = [], made = new Map();
    let count = 0;
    const fresh = (what) => `~${what}${count++}`;
    function init(key, dims, data) {
      if (!made.has(key)) {
        const name = fresh("w");
        inits.push(tensorProto(name, dims, data));
        made.set(key, name);
      }
      return made.get(key);
    }
    const int64s = (key, values) => init(key, [values.length], BigInt64Array.from(values, (v) => BigInt(v)));
    const scalar = (v) => init(`scalar ${v}`, [], Float32Array.of(v));
    function add(op, inputs, attrs = {}, output = fresh(op)) {
      nodes.push(nodeProto(op, inputs, [output], attrs));
      return output;
    }

    // Each tensor made so far: its ONNX name, and whether it's a picture held channels first.
    const values = new Map();
    const set = (id, name, nchw) => values.set(id, { name, nchw });
    const value = (id) => {
      const v = values.get(id);
      if (!v) throw new Error(`${tensors[id].name} is used before it's made`);
      return v;
    };
    function nchw(id) {
      const v = value(id);
      if (v.nchw) return v.name;
      if (shapeOf(id).length !== 4) throw new Error(`${tensors[id].name} isn't a picture`);
      if (!v.asNchw) v.asNchw = add("Transpose", [v.name], { perm: [0, 3, 1, 2] });
      return v.asNchw;
    }
    function plain(id) {
      const v = value(id);
      if (!v.nchw) return v.name;
      if (!v.asPlain) v.asPlain = add("Transpose", [v.name], { perm: [0, 2, 3, 1] });
      return v.asPlain;
    }
    // Whether a constant can go against a picture held channels first: a picture of its own, or a value per
    // channel (or one value).
    const fitsNchw = (id) => shapeOf(id).length === 4 || shapeOf(id).slice(0, -1).every((d) => d === 1);
    // A constant against a picture held channels first.
    function constNchw(id) {
      const data = constOf(id), shape = shapeOf(id);
      if (shape.length === 4) {
        const t = transpose4(data, shape, [0, 3, 1, 2]);
        return init(`nchw ${id}`, t.shape, t.data);
      }
      if (shape.slice(0, -1).some((d) => d !== 1)) throw new Error(`${tensors[id].name}: a constant of shape ${shape} against a picture`);
      return init(`channels ${id}`, data.length === 1 ? [1] : [data.length, 1, 1], data);
    }
    function activation(x, fn) {
      if (fn === 0) return x; // NONE
      if (fn === 1) return add("Relu", [x]);
      if (fn === 2) return add("Clip", [x, scalar(-1), scalar(1)]); // RELU_N1_TO_1
      if (fn === 3) return add("Clip", [x, scalar(0), scalar(6)]); // RELU6
      if (fn === 4) return add("Tanh", [x]);
      throw new Error(`the .tflite has an activation this converter doesn't know (${fn})`);
    }
    const bias = (id, n) => (id >= 0 ? init(`bias ${id}`, [n], constOf(id)) : init(`zeros ${n}`, [n], new Float32Array(n)));
    function pads(padding, inShape, kh, kw, sh, sw, dh, dw) {
      if (padding === 1) return [0, 0, 0, 0]; // VALID
      const [t, b] = same(inShape[1], kh, sh, dh), [l, r] = same(inShape[2], kw, sw, dw);
      return [t, l, b, r];
    }

    const input = sg.ints(1);
    if (input.length !== 1) throw new Error("the .tflite doesn't take one input");
    const inShape = shapeOf(input[0]), picture = inShape.length === 4;
    set(input[0], "input", picture);

    // Two values element by element (TensorFlow Lite broadcasts as ONNX does): channels first where one's a
    // picture held that way (and the other a picture too, or a constant that fits), as they are otherwise.
    function pair(a, b) {
      const ca = consts.has(a), cb = consts.has(b);
      if (ca && cb) throw new Error(`${tensors[a].name}: an operation on two constants`);
      if (ca || cb) {
        const [x, c] = ca ? [b, a] : [a, b];
        if (shapeOf(x).length === 4 && value(x).nchw && fitsNchw(c)) return { names: ca ? [constNchw(c), value(x).name] : [value(x).name, constNchw(c)], nchw: true };
        const k = init(`const ${c}`, shapeOf(c), constOf(c));
        return { names: ca ? [k, plain(x)] : [plain(x), k], nchw: false };
      }
      if (shapeOf(a).length === 4 && shapeOf(b).length === 4 && (value(a).nchw || value(b).nchw)) return { names: [nchw(a), nchw(b)], nchw: true };
      return { names: [plain(a), plain(b)], nchw: false };
    }
    // An operation on one value, in whichever order it's held.
    const unary = (id, op) => {
      const v = value(id);
      return { name: add(op, [v.name]), nchw: v.nchw };
    };
    // A reduction (ReduceMean or ReduceSum: their axes an attribute in this opset, or an input) over axes of id.
    function reduce(op, id, axes, keep) {
      const x = shapeOf(id), v = value(id);
      const run = (name, ax, keepdims) => (op === "ReduceSum" ? add(op, [name, int64s(`axes ${ax}`, ax)], { keepdims }) : add(op, [name], { axes: ax, keepdims }));
      // (a picture held channels first, its dimensions kept: the same dimensions, channels first)
      if (x.length === 4 && v.nchw && keep) return { name: run(v.name, axes.map((a) => [0, 2, 3, 1][a]), 1), nchw: true };
      // (over the whole picture: what's left, a value per channel, is in the same order either way)
      if (x.length === 4 && !keep && axes.length === 2 && axes.includes(1) && axes.includes(2)) return { name: run(nchw(id), [2, 3], 0), nchw: false };
      return { name: run(plain(id), axes, keep ? 1 : 0), nchw: false };
    }

    for (const op of sg.tables(3)) {
      const code = codes[op.uint32(0)];
      const ins = op.ints(1), out = op.ints(2)[0], o = op.table(4);
      switch (code) {
        case OP.DEQUANTIZE:
          consts.set(out, constOf(ins[0])); // (float16 already float32)
          break;
        case OP.DENSIFY: {
          const sparsity = tensors[ins[0]].sparsity;
          if (!sparsity) throw new Error(`${tensors[ins[0]].name} should be a sparse constant`);
          consts.set(out, densify(constOf(ins[0]), shapeOf(out), sparsity));
          break;
        }
        case OP.DEPTH_TO_SPACE: // (TensorFlow's order: ONNX's DCR)
          set(out, add("DepthToSpace", [nchw(ins[0])], { blocksize: o.int32(0), mode: "DCR" }), true);
          break;
        case OP.CONV_2D:
        case OP.DEPTHWISE_CONV_2D: {
          const depthwise = code === OP.DEPTHWISE_CONV_2D;
          const x = shapeOf(ins[0]), ws = shapeOf(ins[1]);
          const padding = o.int8(0), sw = o.int32(1), sh = o.int32(2);
          const fn = o.int8(depthwise ? 4 : 3), dw = o.int32(depthwise ? 5 : 4, 1), dh = o.int32(depthwise ? 6 : 5, 1);
          // weights [O, KH, KW, I] -> [O, I, KH, KW]; a depthwise layer's [1, KH, KW, C] -> [C, 1, KH, KW]
          const w = transpose4(constOf(ins[1]), ws, depthwise ? [3, 0, 1, 2] : [0, 3, 1, 2]);
          if (depthwise && w.shape[0] !== x[3] * o.int32(3, 1)) throw new Error("a depthwise layer's channels don't add up");
          const y = add("Conv", [nchw(ins[0]), init(`weights ${ins[1]}`, w.shape, w.data), bias(ins.length > 2 ? ins[2] : -1, w.shape[0])], {
            kernel_shape: [ws[1], ws[2]], strides: [sh, sw], dilations: [dh, dw], pads: pads(padding, x, ws[1], ws[2], sh, sw, dh, dw), group: depthwise ? x[3] : 1,
          });
          set(out, activation(y, fn), true);
          break;
        }
        case OP.PRELU:
          set(out, add("PRelu", [nchw(ins[0]), constNchw(ins[1])]), true);
          break;
        case OP.ADD:
        case OP.SUB:
        case OP.MUL:
        case OP.DIV: {
          const fn = o ? o.int8(0) : 0;
          const p = pair(ins[0], ins[1]);
          const name = { [OP.ADD]: "Add", [OP.SUB]: "Sub", [OP.MUL]: "Mul", [OP.DIV]: "Div" }[code];
          set(out, activation(add(name, p.names), fn), p.nchw);
          break;
        }
        case OP.SQUARED_DIFFERENCE: {
          const p = pair(ins[0], ins[1]), d = add("Sub", p.names);
          set(out, add("Mul", [d, d]), p.nchw);
          break;
        }
        case OP.NEG:
        case OP.SQRT:
        case OP.RELU: {
          const y = unary(ins[0], code === OP.NEG ? "Neg" : code === OP.SQRT ? "Sqrt" : "Relu");
          set(out, y.name, y.nchw);
          break;
        }
        case OP.RSQRT: {
          const y = unary(ins[0], "Sqrt");
          set(out, add("Reciprocal", [y.name]), y.nchw);
          break;
        }
        case OP.TRANSPOSE: {
          const perm = Array.from(constOf(ins[1])), v = value(ins[0]);
          // (from a picture held channels first: the two turns as one)
          const p = v.nchw ? perm.map((d) => [0, 2, 3, 1][d]) : perm;
          set(out, add("Transpose", [v.name], { perm: p }), false);
          break;
        }
        case OP.STRIDED_SLICE: {
          const x = shapeOf(ins[0]), begin = constOf(ins[1]), end = constOf(ins[2]), step = constOf(ins[3]);
          const beginMask = o ? o.int32(0) : 0, endMask = o ? o.int32(1) : 0, shrink = o ? o.int32(4) : 0, offset = o ? o.bool(5) : false;
          if (o && (o.int32(2) || o.int32(3))) throw new Error("the .tflite has a strided slice of a kind this converter doesn't know (ellipsis or new axis)");
          const starts = [], ends = [], axes = [], steps = [];
          for (let i = 0; i < begin.length; i++) {
            const n = x[i], cut = shrink & (1 << i), st = cut ? 1 : step[i] || 1, wrap = (v) => (v < 0 ? v + n : v);
            // (a dimension shrunk away: the one at begin, whatever its masks say)
            const b = beginMask & (1 << i) && !cut ? (st > 0 ? 0 : n - 1) : wrap(begin[i]);
            const e = cut ? b + 1 : endMask & (1 << i) ? (st > 0 ? n : -n - 1) : offset ? b + end[i] : wrap(end[i]);
            starts.push(b);
            ends.push(e);
            axes.push(i);
            steps.push(st);
          }
          const key = `${starts}|${ends}|${steps}`;
          const y = add("Slice", [plain(ins[0]), int64s(`starts ${key}`, starts), int64s(`ends ${key}`, ends), int64s(`axes ${axes}`, axes), int64s(`steps ${key}`, steps)]);
          // (its shrunk dimensions dropped: the .tflite's own shape)
          set(out, add("Reshape", [y, int64s(`shape ${shapeOf(out)}`, shapeOf(out))]), false);
          break;
        }
        case OP.MAX_POOL_2D: {
          const padding = o.int8(0), sw = o.int32(1), sh = o.int32(2), fw = o.int32(3), fh = o.int32(4);
          const y = add("MaxPool", [nchw(ins[0])], { kernel_shape: [fh, fw], strides: [sh, sw], pads: pads(padding, shapeOf(ins[0]), fh, fw, sh, sw, 1, 1) });
          set(out, activation(y, o.int8(5)), true);
          break;
        }
        case OP.PAD: {
          const p = constOf(ins[1]), r = shapeOf(ins[0]).length; // [[before, after] per dimension]
          if (r === 4) {
            // (N, H, W, C) -> (N, C, H, W): befores, then afters
            const v = int64s(`pads ${ins[1]}`, [p[0], p[6], p[2], p[4], p[1], p[7], p[3], p[5]]);
            set(out, add("Pad", [nchw(ins[0]), v], { mode: "constant" }), true);
          } else {
            const v = int64s(`pads ${ins[1]} plain`, [...Array.from({ length: r }, (_, i) => p[2 * i]), ...Array.from({ length: r }, (_, i) => p[2 * i + 1])]);
            set(out, add("Pad", [plain(ins[0]), v], { mode: "constant" }), false);
          }
          break;
        }
        case OP.RESIZE_BILINEAR: {
          const size = constOf(ins[1]), x = shapeOf(ins[0]);
          const align = o ? o.bool(2) : false, half = o ? o.bool(3) : false;
          const sizes = int64s(`sizes ${x[0]} ${x[3]} ${size[0]} ${size[1]}`, [x[0], x[3], size[0], size[1]]);
          set(out, add("Resize", [nchw(ins[0]), "", "", sizes], { mode: "linear", coordinate_transformation_mode: align ? "align_corners" : half ? "half_pixel" : "asymmetric" }), true);
          break;
        }
        case OP.RESHAPE: {
          const shape = shapeOf(out);
          set(out, add("Reshape", [plain(ins[0]), int64s(`shape ${shape}`, shape)]), false);
          break;
        }
        case OP.CONCATENATION: {
          const r = shapeOf(out).length;
          let axis = o.int32(0);
          if (axis < 0) axis += r;
          let y;
          if (r === 4 && ins.every((i) => !consts.has(i))) {
            y = add("Concat", ins.map(nchw), { axis: [0, 2, 3, 1][axis] });
            set(out, activation(y, o.int8(1)), true);
          } else {
            y = add("Concat", ins.map((i) => (consts.has(i) ? init(`const ${i}`, shapeOf(i), constOf(i)) : plain(i))), { axis });
            set(out, activation(y, o.int8(1)), false);
          }
          break;
        }
        case OP.MEAN:
        case OP.SUM: {
          const x = shapeOf(ins[0]);
          const axes = Array.from(constOf(ins[1]), (a) => (a < 0 ? a + x.length : a));
          const y = reduce(code === OP.MEAN ? "ReduceMean" : "ReduceSum", ins[0], axes, o ? o.bool(0) : false);
          set(out, y.name, y.nchw);
          break;
        }
        case OP.FULLY_CONNECTED: {
          const ws = shapeOf(ins[1]); // [outputs, inputs]
          if (o && (o.int8(1) !== 0 || o.bool(2))) throw new Error("the .tflite has a fully connected layer of a kind this converter doesn't know");
          let x = plain(ins[0]);
          if (shapeOf(ins[0]).length !== 2) x = add("Reshape", [x, int64s(`shape -1 ${ws[1]}`, [-1, ws[1]])]);
          const y = add("Gemm", [x, init(`weights ${ins[1]}`, ws, constOf(ins[1])), bias(ins.length > 2 ? ins[2] : -1, ws[0])], { transB: 1 });
          set(out, activation(y, o ? o.int8(0) : 0), false);
          break;
        }
        case OP.LOGISTIC: {
          const v = value(ins[0]);
          set(out, add("Sigmoid", [v.name]), v.nchw);
          break;
        }
        default:
          throw new Error(`the .tflite has an operation this converter doesn't know (TensorFlow Lite's builtin ${code})`);
      }
    }

    const outputs = {};
    for (const id of sg.ints(2)) {
      const name = tensors[id].name || `output${id}`;
      add("Identity", [plain(id)], {}, name);
      outputs[name] = shapeOf(id);
    }
    const inputShape = picture ? [inShape[0], inShape[3], inShape[1], inShape[2]] : inShape;
    const graph = new Proto();
    for (const n of nodes) graph.message(1, n);
    graph.string(2, "mediapipe");
    for (const t of inits) graph.message(5, t);
    graph.message(11, valueInfo("input", inputShape));
    for (const [name, shape] of Object.entries(outputs)) graph.message(12, valueInfo(name, shape));
    const onnx = new Proto().int(1, 8).string(2, "hand-tracker tflite-onnx.js").message(7, graph).message(8, new Proto().string(1, "").int(2, 17));
    return { model: onnx.bytes(), input: "input", inputShape, outputs };
  }

  const api = { convert };
  root.TfliteOnnx = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof self !== "undefined" ? self : globalThis);
