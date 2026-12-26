/**
 * check-signs.js — Sign Reader's checks (scripts/check.js runs them: npm run check -- --only sign-reader).
 *
 *   checkSignSums(check)     in Node: what its two networks are given, against numbers from the networks' own programs; the live
 *                            reader (sign-stream.js) with a stand-in for the networks, which knows what's "signed" when; what
 *                            it lets a written sentence say, and which of the sentences the model would write it shows
 *   checkSignCrops(check)    in Node: what its full translation (an add-on: sign-translator.js) cuts out of a picture, against
 *                            numbers from the translator's own way of cutting; where it cuts a long video into sentences
 *   FULL_PAGE                in its page: the full translation itself, a video gone through and its networks: see there
 *   signPage(js, { clip })   in its page, opened as the app opens it, with the networks themselves: see SIGN_PAGE
 *
 * Nobody's pictures are in here: the movements are made by formulas, and the hands are the checks' simulated one.
 */

const Points = require("../sign-points.js");
const Streams = require("../sign-stream.js");
const Words = require("../sign-words.js");
const { holds, orders, asSigned, Writer } = require("../sign-sentences.js");
const Crops = require("../sign-crops.js");
const { TEMPLATE } = require("./simulated-hands.js");

// ---------- what the networks are given ----------
// The movement SignReader.check() reads, with the hands gone for a while (the left one more than the right, so that it's
// mirrored for the spelling) and two moments with nothing seen: some of the numbers the networks' own files make of it.
const MADE = {
  signs: { n: 48, wide: 708, zeros: 5352, sum: 10841.0, some: [[38, 664, -0.2562], [4, 1, 0.5091], [8, 54, 0.4529], [11, 689, -0.1541], [8, 668, 0.0924], [38, 211, 0.508], [41, 98, 1.237], [27, 222, 1.5247], [1, 30, 0.4388], [4, 631, -0.0404], [15, 469, 0.0259], [20, 414, -0.1365], [29, 173, 0.3333], [22, 333, -0.1354]] },
  spelling: { n: 46, wide: 1629, zeros: 1260, sum: 62684.0, some: [[17, 1298, 0.6101], [38, 293, -0.2723], [38, 71, -1.1278], [30, 1216, 1.3827], [0, 295, -0.8226], [31, 1225, 1.6929], [10, 538, -1.2675], [37, 923, 0.8785], [42, 1531, 2.2535], [19, 1500, 0.7701], [44, 776, -0.7171], [34, 335, -1.4006], [14, 408, 1.2236], [40, 1386, 1.5687]] },
};
function formula() {
  const n = 48, N = Points.POINTS, m = new Float32Array(n * N * 3);
  for (let t = 0; t < n; t++) {
    for (let i = 0; i < N; i++) {
      const a = i * 2.4, r = 0.3 * Math.sqrt(i / N), o = (t * N + i) * 3;
      const left = i >= Points.LEFT && i < Points.LEFT + 21, right = i >= Points.RIGHT;
      if ((left && t >= 10 && t < 14) || (right && t >= 30) || t === 44 || t === 45) {
        m.fill(NaN, o, o + 3);
        continue;
      }
      m[o] = 0.5 + r * Math.cos(a) + 0.12 * Math.sin(t / 4 + i / 30);
      m[o + 1] = 0.5 + r * Math.sin(a) + 0.12 * Math.cos(t / 5 + i / 30);
      m[o + 2] = 0.1 * Math.sin(a + t / 6);
    }
  }
  return { m, n };
}
function sameNumbers(made, { n, wide, zeros, sum, some }) {
  let none = 0, all = 0, off = 0;
  for (const v of made.data) {
    if (v === 0) none++;
    all += Math.abs(v);
  }
  for (const [t, i, v] of some) off = Math.max(off, Math.abs(made.data[t * wide + i] - v));
  return { ok: made.n === n && made.data.length === n * wide && none === zeros && Math.abs(all - sum) < 1 && off < 0.0002, n: made.n, zeros: none, sum: Math.round(all), off };
}

// ---------- the live reader ----------
// Its networks stood in for: signed says what's there when, [{ sign: number } | { taught: word } | { letter }, from, to] in
// ms (a letter: from). A stretch's answer is the surer the better the stretch fits; hands: when they're in the picture; still:
// when they're at rest in it, [from, to, "down" | "up"].
async function readAs(signed, hands, { only = "", end = 0, every = 267, still = [] } = {}) {
  const N = 384, axis = (k) => { const f = new Float32Array(3 * N); for (let i = 0; i < 3; i++) f[i * N + k] = 1; return f; };
  const names = [...new Set(signed.map(([w]) => w.taught).filter(Boolean))];
  const real = { signs: Points.forSigns, spelling: Points.forSpelling };
  Points.forSigns = (d, n) => ({ ...real.signs(d, n), at: d.when });
  Points.forSpelling = (d, n) => ({ ...real.spelling(d, n), when: d.when, count: n });
  try {
    const s = new Streams.SignStream({
      signs: async (batch) => batch.map(({ at: [from, to] }) => {
        const scores = new Float32Array(250), features = axis(0).map((v) => v * 0.6);
        for (const [w, a, b] of signed) {
          if (w.letter) continue;
          const fit = Math.max(0, Math.min(b, to) - Math.max(a, from)) / (Math.max(b, to) - Math.min(a, from));
          if (w.taught) axis(1 + names.indexOf(w.taught)).forEach((v, i) => (features[i] += v * 2 * fit));
          else scores[w.sign] += (w.faint || 14) * fit;
        }
        return { scores, features };
      }),
      spelling: async ({ at, when: [, to], count }) => {
        const n = Math.floor(at.length / 2), data = new Float32Array(n * 62), step = 1000 / Points.RATE, time = (i) => to - (count - at[2 * i]) * step;
        for (let i = 0; i < n; i++) {
          const here = signed.find(([w, t]) => w.letter && t >= time(i) && t < time(i) + 2 * step);
          data[i * 62 + (here ? Streams.LETTERS.indexOf(here[0].letter) + 1 : 0)] = 10;
        }
        return { n, data };
      },
    });
    s.only = only;
    s.taught = names.map((word, i) => ({ word, examples: [Streams.unit(axis(1 + i))] }));
    const moments = s.line.moments.bind(s.line);
    s.line.moments = (from, to) => {
      const m = moments(from, to);
      m.data.when = [from, to];
      return m;
    };
    // (the hand goes to and fro by its own size; at rest, from `still`'s start to its end, it only trembles, the wrists below the elbows if it's down)
    const face = new Float32Array(468 * 3).fill(0.4), resting = (t) => still.find(([a, b]) => t >= a && t <= b);
    const hand = (t) => { const r = resting(t), x = 0.1 * Math.sin((r ? r[0] : t) / 200) + (r ? 0.004 * Math.sin(t) : 0); return Float32Array.from({ length: 63 }, (_, i) => [0.4 + 0.01 * ((i / 3) | 0) + x, 0.5 + 0.005 * ((i / 3) | 0), 0][i % 3]); };
    const body = (t) => { const b = new Float32Array(99).fill(0.6); if ((resting(t) || [])[2] === "down") b[15 * 3 + 1] = b[16 * 3 + 1] = 0.8; return b; };
    const last = end || Math.max(...hands.map((h) => h[1])) + 2200, sentences = [], late = [];
    let told = 0, readAt = 0, before = 0;
    for (let t = 1000; t <= last; t += 40) {
      s.line.hands(t, null, hands.some(([a, b]) => t >= a && t <= b) ? hand(t) : null);
      if (t % 200 === 0) s.line.face(t, face), s.line.body(t, body(t));
      const ends = end && t + 40 > last;
      if (t - readAt < every && !ends) continue;
      readAt = t;
      const now = await s.step(!!ends);
      if (!now) continue;
      if (now.maybe.length) before++;
      for (const item of now.items.slice(told)) late.push(t - item.to);
      told = now.over ? 0 : now.items.length;
      if (now.over && now.items.length) sentences.push(now.items.map((i) => (i.kind === "spelled" ? `“${i.word}”` : i.kind === "taught" ? `*${i.word}` : Words.told(i))).join(" "));
    }
    return { said: sentences.join(" / "), late: Math.max(0, ...late), before };
  } finally {
    Points.forSigns = real.signs;
    Points.forSpelling = real.spelling;
  }
}

async function checkSignSums(check) {
  const { m, n } = formula(), signs = sameNumbers(Points.forSigns(m, n), MADE.signs), spelling = sameNumbers(Points.forSpelling(m, n), MADE.spelling);
  const line = new Points.Timeline(), at = (x) => new Float32Array(63).fill(x);
  for (const [t, x] of [[1000, 0.2], [1200, 0.4], [1500, 0.7], [1533, 0.8]]) line.hands(t, at(x), null);
  const between = line.moments(1000, 1533), hand = Array.from(between.seen).join(""), half = between.data[(2 * Points.POINTS + Points.LEFT) * 3]; // (the third moment: 1000 ms and 99.7)
  check("Sign Reader's points: what its two networks take is what their own programs make of the same movement (a left-handed speller mirrored, moments with nothing seen left out); a hand seen twice within a fifth of a second is drawn in between, longer apart it isn't",
    signs.ok && spelling.ok && hand === "1111110000000011" && Math.abs(half - 0.3) < 0.005, JSON.stringify({ signs, spelling, hand, half }));

  const W = (word) => ({ sign: Words.LIST.indexOf(word) }), L = (letter) => ({ letter }), T = (taught) => ({ taught });
  const book = [W("book"), 1300, 2000], store = [W("store"), 2100, 2800];
  const out = {
    two: await readAs([book, store], [[1200, 2850]]),
    held: await readAs([book, [W("book"), 2100, 2700]], [[1200, 2750]]),
    again: await readAs([book, [W("book"), 2700, 3300]], [[1200, 2050], [2600, 3350]]),
    sentences: await readAs([book, [W("store"), 4800, 5500]], [[1200, 2050], [4700, 5550]]),
    // (a J held still looks like "jeans", which is settled before three letters are there)
    name: await readAs([[W("my/mine"), 1300, 1900], [W("jeans"), 2100, 2700], [L("j"), 2400], [L("o"), 3200], [L("n"), 3700], [W("book"), 4300, 5000]], [[1200, 5050]]),
    taught: await readAs([book, [T("Rex"), 2100, 2800]], [[1200, 2850]]),
    end: await readAs([book, store], [[1200, 2900]], { end: 2900 }),
    onlySigns: await readAs([[W("jeans"), 1300, 1900], [L("j"), 1500], [L("o"), 1800], [L("n"), 2100]], [[1200, 2200]], { only: "signs" }),
    onlySpelling: await readAs([[W("jeans"), 1300, 1900], [L("j"), 1500], [L("o"), 1800], [L("n"), 2100]], [[1200, 2200]], { only: "spelling" }),
    slow: await readAs([book, store], [[1200, 2850]], { every: 500 }),
    clear: await readAs([[W("closet"), 1300, 2300], [L("1"), 1500], [L("1"), 1800], [L("1"), 2100]], [[1200, 2350]]),
    guess: await readAs([[{ ...W("horse"), faint: 6.8 }, 1300, 2000]], [[1200, 2100]]),
    // (what the signs around a spelled word are taken for: a letter or two by themselves, marks)
    strays: await readAs([[L("1"), 1400], [L("c"), 2200], [L("r"), 2400], [L("e"), 2600], [L("w"), 2800], [L("_"), 3200], [L("k"), 3900]], [[1200, 4100]]),
    room: await readAs([[L("r"), 1400], [L("o"), 1600], [L("m"), 1800], [L(" "), 2100], [L("1"), 2700], [L("2"), 2900]], [[1200, 3000]]),
    slowly: await readAs([[L("j"), 1500], [L("o"), 2500], [L("n"), 3500]], [[1200, 3700]]),
    // (two letters and a number weren't a word after all: the sign they had taken the place of is there again)
    back: await readAs([book, [L("a"), 1900], [L("b"), 2100], [L("1"), 2300]], [[1200, 4300]]),
    ok: await readAs([[L("o"), 1500], [L("k"), 1700]], [[1200, 1900]], { only: "spelling" }),
    nothing: await readAs([], [[1200, 2100]]),
    // (still hands look like a sign as well: down, they're none; held up, they may be one)
    rest: await readAs([book, store, [W("car"), 3500, 4800], [W("mom"), 7300, 8000], [W("car"), 8600, 9900]], [[1200, 12000]], { still: [[2900, 7000, "down"], [8100, 12000, "down"]] }),
    heldUp: await readAs([book, [W("wait"), 2100, 3300]], [[1200, 9000]], { still: [[2200, 9000, "up"]] }),
  };
  const say = (k) => out[k].said;
  check("Sign Reader's live reading (its networks stood in for): two signs in a row are two words, there while they may still change and settled within a second and a half; one held is one, one made again after the hands were down is two; the hands out of sight for a while end the sentence, and so do hands at rest in the picture, in which nothing is read while they're down; a name spelled after a sign, its first letter not taken for one; a sign it was taught; a video's end reads what's left; only signs, only spelling; a clear sign isn't taken for letters; a spelled word goes without what the signs around it were taken for, a number behind a space stays, slow spelling is one word too; letters that are no word after all give the sign back; two letters are a word where only spelling is read; what's too faint to be sure of is a guess, with a question mark, and nothing is nothing",
    say("two") === "book store" && out.two.before > 1 && out.two.late < 1500 && say("held") === "book" && say("again") === "book book" && say("sentences") === "book / store" &&
      say("name") === "my/mine “jon” book" && say("taught") === "book *Rex" && say("end") === "book store" && say("onlySigns") === "jeans" && say("onlySpelling") === "“jon”" && say("slow") === "book store" &&
      say("clear") === "closet" && say("guess") === "horse?" && out.guess.before > 0 && say("nothing") === "" && !out.nothing.before && say("rest") === "book store / mom" && say("heldUp") === "book wait" &&
      say("strays") === "“crew”" && say("room") === "“rom 12”" && say("slowly") === "“jon”" && say("back") === "book" && say("ok") === "“ok”",
    JSON.stringify(out));

  const yes = [["Mom is going to the store tomorrow.", "tomorrow mom store go"], ["Yesterday I went to the store.", "yesterday i go store"], ["I'm thirsty. I want some water.", "thirsty want water"], ["They're sleeping now.", "he/she/it sleep now"],
    ["I don't like carrots.", "not like carrot"], ["The children are playing outside.", "outside child play"], ["Alex has a new car.", "alex have new car"], ["The boy hid behind the tree.", "boy hide behind tree"], ["No, it isn't hot.", "no not hot"], ["I can't find my shoes.", "can not find my shoe"], ["There's snow outside.", "snow outside"], ["I have to go to the bathroom.", "have to bathroom"], ["The kids were angry.", "child mad"]];
  const no = [["Mom drove to the store tomorrow.", "tomorrow mom store go"], ["I'm not hungry.", "hungry"], ["I like carrots.", "not like carrot"], ["The dog is sick.", "my cat sick"], ["Mom is going tomorrow.", "tomorrow mom store go"], ["The cat ate the bird.", "cat bird see"], ["Never go outside.", "go outside"], ["I'm there for you.", "for you"], ["I go to the bathroom.", "bathroom"]];
  const wrong = [...yes.filter(([s, w]) => holds(s, w)), ...no.filter(([s, w]) => !holds(s, w))].map(([s]) => s);
  const items = [{ kind: "sign", word: Words.LIST.indexOf("my/mine") }, { kind: "taught", word: "Rex" }, { kind: "spelled", word: "jon berry" }, { kind: "spelled", word: "249-603" }, { kind: "sign", word: Words.LIST.indexOf("shh") }];
  check("Sign Reader's words and sentences: 250 signs, no two alike; spelled words written as names, numbers as they are, all small for the sentences; a sentence is shown only if it says what was signed: every word read in it in some form, nothing added but small words, \"not\" only if it was signed",
    Words.LIST.length === 250 && new Set(Words.LIST).size === 250 && !wrong.length && Words.plain(items) === "my/mine Rex Jon Berry 249-603 shh" && Words.fed(items) === "my rex jon berry 249-603 quiet",
    JSON.stringify({ n: Words.LIST.length, wrong, plain: Words.plain(items), fed: Words.fed(items) }));

  // [the words as signed, the orders they're tried in besides]: where to and what may come before what's done, or first of
  // all; of two people the first does it. Nothing else where there's nothing to put elsewhere, or more than one plain sentence.
  const ways = [["mom store go tomorrow", "mom go store tomorrow"], ["tomorrow my brother store not go", "tomorrow my brother not go store"], ["milk mom drink", "mom drink milk"], ["mom ice cream want", "mom want ice cream"], ["grandma store want go", "grandma want go store"],
    ["store go", "go store"], ["milk want", "want milk"], ["have to bathroom", "have to go bathroom"], ["dirty shirt", "shirt dirty"], ["mom dad see", "mom see dad", "dad see mom"], ["car clean", "clean car"],
    ["mom go store"], ["mom drink milk"], ["boy girl dance"], ["mom go"], ["mom store go and buy milk"], ["what mom want"], ["not mad"], ["hello"]];
  const strayed = ways.filter(([w, ...rest]) => orders(w).join() !== [w, ...rest].join()).map(([w]) => `${w}: ${orders(w).slice(1).join(", ")}`);
  const named = [["Mother is going to the store.", "mom store go", "Mom is going to the store."], ["My father's car is red.", "my dad car red", "My dad's car is red."], ["The grandmother saw Grandfather.", "grandma see grandpa", "Grandma saw Grandpa."], ["Mothers are nice.", "mom nice", "Mothers are nice."], ["The father is sick.", "my uncle sick", "The father is sick."]];
  check("Sign Reader's word order: what's signed before what's done is tried after it too, whoever does it first; nothing is where it can't be; Mom, Dad, Grandma and Grandpa are called so",
    !strayed.length && named.every(([s, w, so]) => asSigned(s, w) === so), JSON.stringify({ strayed, named: named.map(([s, w]) => asSigned(s, w)) }));

  // The sentences' model stood in for: given some words it would write one of theirs, as likely as it says, but at every
  // piece it might end there instead (which mustn't end the search before a whole one is written).
  const TOMORROW = [["Mom is sick", 0.6], ["Mom is going to the store tomorrow", 0.35], ["The store is big", 0.05]];
  const SAYS = { "tomorrow mom store go": TOMORROW, "tomorrow mom go store": TOMORROW, "book store": TOMORROW, "mom milk drink": [["Mom milk drinks", 0.95]], "mom drink milk": [["Mother drinks milk", 0.9]], "car clean": [["The car is clean", 0.95]], "clean car": [["Clean the car", 0.9]] };
  const cut = (text) => text.split(" ").map((w) => "\u2581" + w);
  const pieces = [["<pad>", 0], ["</s>", 0], ["<unk>", 0], ...[...new Set([...Object.entries(SAYS).flatMap(([w, says]) => [w, ...says.map(([s]) => s)]).flatMap(cut), "\u2581to", "mor", "row"])].map((p) => [p, -5])], idOf = (p) => pieces.findIndex(([x]) => x === p);
  const idsOf = (text) => [...cut(text).map(idOf), 1], whole = new Map(Object.entries(SAYS).map(([w, says]) => [idsOf(w).join(), says.map(([s, p]) => ({ ids: idsOf(s), p }))])), given = [];
  const writer = new Writer({ pieces }, async (words, written, n) => {
    given.push(words.join());
    const k = written.length / n, out = new Float32Array(n * pieces.length).fill(-20), would = whole.get(words.join()) || [];
    for (let b = 0; b < n; b++) {
      const so = written.slice(b * k + 1, (b + 1) * k), fits = would.filter((w) => so.every((id, i) => w.ids[i] === id)), all = so.length ? fits.reduce((sum, w) => sum + w.p, 0) : 1, share = { 1: 0.04 };
      for (const w of fits) share[w.ids[k - 1]] = (share[w.ids[k - 1]] || 0) + (0.96 * w.p) / all;
      for (const id of Object.keys(share)) out[b * pieces.length + Number(id)] = Math.log(share[id]);
    }
    return out;
  });
  const wrote = { shown: await writer.write("tomorrow mom store go"), first: (await writer.tries("tomorrow mom store go"))[0].text, none: await writer.write("book store"), order: await writer.write("mom milk drink"), either: await writer.write("car clean") };
  check("Sign Reader's sentence, the model stood in for: the words given it cut into its pieces the likeliest way; of the sentences it would write, the likeliest that says what was signed is shown, though it might have ended at any piece; the one for English's word order where the words can only be meant so, or else the likelier; nothing where none holds",
    given[0] === idsOf("tomorrow mom store go").join() && wrote.first === "Mom is sick" && wrote.shown === "Mom is going to the store tomorrow" && wrote.none === null && wrote.order === "Mom drinks milk" && wrote.either === "The car is clean",
    JSON.stringify({ given: given[0], ...wrote }));
}

// ---------- its full translation: what's cut out of a picture ----------
// A picture and points made by formulas (nobody's), at two moments, cut by the translator's own code (SHuBERT's crop_face.py,
// crop_hands.py, body_features.py): some pixels [row, column, red, green, blue] of each small picture, and its mean.
const CUT = [
  {t: 0, body: [0.0, -0.3355, 0.1661, -0.1931, -0.1661, -0.2168, 0.1697, -0.3865, -0.1038, -0.1333, 0.2768, -0.0982, -0.2768, 0.1153], face: [[3, 5, 128, 128, 128], [30, 40, 120, 58, 40], [56, 56, 129, 84, 149], [70, 20, 109, 97, 210], [90, 100, 128, 128, 128], [108, 60, 128, 128, 128], 121.18], left: [[3, 5, 165, 140, 40], [30, 40, 175, 153, 142], [56, 56, 180, 167, 210], [70, 20, 169, 174, 40], [90, 100, 192, 184, 40], [108, 60, 181, 193, 210], 156.82], right: [[3, 5, 60, 187, 122], [30, 40, 72, 204, 210], [56, 56, 78, 220, 210], [70, 20, 65, 228, 40], [90, 100, 93, 241, 40], [108, 60, 79, 252, 119], 140.75]},
  {t: 3, body: [0.0, -0.3355, 0.1661, -0.1931, -0.1661, -0.2168, 0.1697, -0.3865, -0.1038, -0.1333, 0.2353, -0.0982, -0.2768, 0.1509], face: [[3, 5, 128, 128, 128], [30, 40, 120, 58, 210], [56, 56, 129, 84, 101], [70, 20, 109, 97, 40], [90, 100, 128, 128, 128], [108, 60, 128, 128, 128], 121.14], left: [[3, 5, 157, 140, 210], [30, 40, 167, 153, 40], [56, 56, 172, 167, 40], [70, 20, 162, 174, 210], [90, 100, 184, 184, 210], [108, 60, 173, 193, 40], 154.36], right: [[3, 5, 60, 187, 128], [30, 40, 72, 204, 40], [56, 56, 78, 220, 40], [70, 20, 65, 228, 210], [90, 100, 93, 241, 210], [108, 60, 79, 252, 131], 140.77]},
];
function madePicture(when, w = 640, h = 360) {
  const px = new Uint8Array(w * h * 4);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) (px[i] = Math.floor((x * 255) / w)), (px[i + 1] = Math.floor((y * 255) / h)), (px[i + 2] = (Math.floor(x / 9) + Math.floor(y / 7) + when) & 1 ? 210 : 40), (px[i + 3] = 255);
  }
  return px;
}
function madePoints(when) {
  const ring = (n, cx, cy, r) => Array.from({ length: n }, (_, i) => [cx + r * Math.sqrt(i / n) * Math.cos(i * 2.4), cy + r * 1.6 * Math.sqrt(i / n) * Math.sin(i * 2.4)]);
  const hand = (...of) => ring(21, ...of).map(([x, y]) => ({ x, y }));
  const pose = ring(33, 0.5, 0.5, 0.2);
  Object.assign(pose, { 11: [0.62, 0.62], 12: [0.38, 0.6], 15: [0.7 - 0.01 * when, 0.7], 16: [0.3, 0.88 + 0.01 * when] });
  return { pose, face: Float32Array.from(ring(468, 0.5, 0.3, 0.12).flatMap(([x, y]) => [x, y, 0])), hands: [hand(0.31, 0.93, 0.06), hand(0.71 - 0.01 * when, 0.66, 0.05)] };
}
function checkSignCrops(check) {
  const { SIZE } = Crops, cutter = new Crops.Cutter(), out = { off: 0, body: 0, mean: 0 };
  let got = null;
  for (const want of CUT) {
    got = cutter.add(madePicture(want.t), 640, 360, madePoints(want.t));
    want.body.forEach((v, i) => (out.body = Math.max(out.body, Math.abs(v - got.body[i]))));
    for (const side of ["face", "left", "right"]) {
      const mean = want[side][want[side].length - 1], px = got[side];
      for (const [y, x, ...rgb] of want[side].slice(0, -1)) rgb.forEach((v, c) => (out.off = Math.max(out.off, Math.abs(v - px[(y * SIZE + x) * 3 + c]))));
      out.mean = Math.max(out.mean, Math.abs(mean - px.reduce((a, b) => a + b, 0) / px.length));
    }
  }
  // (what isn't seen stays the very same picture; a hand that's at nobody's wrist isn't taken)
  const { pose, hands } = madePoints(3), far = hands[0].map(({ x, y }) => ({ x: x + 0.2, y: y - 0.6 }));
  const next = cutter.add(madePicture(5), 640, 360, { pose, face: null, hands: [far] }), none = cutter.add(madePicture(6), 640, 360, {});
  out.kept = next.face === got.face && next.left === got.left && next.right === got.right && next.seen && !none.seen && none.body === next.body && none.face === got.face;
  const first = new Crops.Cutter().add(madePicture(0), 640, 360, {});
  out.black = first.face === Crops.BLACK && first.left === Crops.BLACK && first.body.every((v) => v === -9999);
  check("Sign Reader's full translation looks at what its translator learnt to look at: the eyes and mouth on grey, each hand by its own wrist and the body's seven points are cut out of a picture as its own code cuts them (every pixel compared within 2 of 255); what isn't seen stays as it was last",
    CUT.length === 2 && out.off <= 2 && out.mean < 0.3 && out.body < 0.0002 && out.kept && out.black, JSON.stringify(out));

  // A video of 40 seconds: nobody signs at first, three sentences with a short calm after each, a pause with the hands out
  // of the picture, one more sentence.
  const RATE = 12, calm = [[9, 9.6], [18, 18.6]], away = [[0, 2], [27, 33], [38, 40]], within = (list, s) => list.some(([a, b]) => s >= a && s < b);
  const pictures = Array.from({ length: 40 * RATE }, (_, i) => ({ seen: !within(away, i / RATE), still: within(away, i / RATE) || within(calm, i / RATE) ? 0.004 : 0.1 + 0.05 * Math.sin(i * 1.7) }));
  const parts = Crops.sentences(pictures, RATE).map((p) => p.map((v) => v / RATE)), so = [[2, 9.3], [9.3, 18.3], [18.3, 27], [33, 38]];
  const long = Crops.sentences(Array.from({ length: 60 * RATE }, () => ({ seen: true, still: 0.1 })), RATE).map(([a, b]) => (b - a) / RATE);
  check("...and a long video is cut into sentences where the hands are calm, without the parts in which nobody signs; one without any calm into parts of 4 to 22 seconds, nothing left out; nobody signing is no sentence at all",
    parts.length === so.length && parts.every(([a, b], i) => Math.abs(a - so[i][0]) <= 0.45 && Math.abs(b - so[i][1]) <= 0.45) && long.every((s) => s >= 4 && s <= 22) && Math.abs(long.reduce((a, b) => a + b, 0) - 60) < 0.01 &&
      !Crops.sentences(pictures.map((p) => ({ ...p, seen: false })), RATE).length && !Crops.sentences([], RATE).length,
    JSON.stringify({ parts, long }));
}

// ---------- its page ----------
// Run in the page: the camera (Chromium's stand-in) opened from the start screen in its tall window, full screen and back
// (a click, ✕, Escape); two made-up movements taught as "mom" and "store", three recordings each, by the simulated hand;
// both made one after the other: read as those words, in the captions and then in the list, and written as a sentence if
// that model's there; another movement isn't taken for either; then the camera closed: let go. A video: at its own speed,
// its row, its end; a file that isn't one said. (clip: a short video without anybody, base64.)
const SIGN_PAGE = ({ clip }) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const until = async (fn, ms = 20000) => { for (const end = performance.now() + ms; performance.now() < end; await sleep(50)) { const v = fn(); if (v) return v; } return null; };
  await until(() => window.SignsPage);
  const st = () => SignsPage.state(), box = () => $("signBox").getBoundingClientRect();
  const out = { title: document.title, back: !!document.querySelector("a.back-link"), ownApp: SignsPage.ownApp, known: $("knownList").children.length, size: $("signSize").textContent,
    start: !$("signStart").hidden && $("signTools").hidden && $("signBar").hidden && $("signLogBox").hidden };
  // The simulated hand instead of the camera's picture's.
  Hands.prototype.send = async function () {};
  const T = ${TEMPLATE}, TIPS = [4, 8, 12, 16, 20], DIPS = [3, 7, 11, 15, 19];
  const hand = (cx, cy, curl) => T.map(([x, y], i) => {
    const k = TIPS.includes(i) ? curl * 1.25 : DIPS.includes(i) ? curl * 0.7 : 0;
    return { x: cx + x * (1 - k * 0.3), y: cy + y + Math.abs(y) * k * 0.85, z: -0.02 * k };
  });
  const show = (hands) => HandTracker._processResults({ image: HandTracker.getFrameImage(), multiHandLandmarks: hands, multiHandedness: hands.map(() => ({ label: "Left", score: 0.97 })) });
  const down = async (ms) => { for (let t = 0; t < ms; t += 33) { show([]); await sleep(33); } };
  const MOVES = { // where the hand is and how closed, u: 0 to 1
    round: (u) => hand(0.5 + 0.12 * Math.cos(u * 9), 0.45 + 0.12 * Math.sin(u * 9), 0),
    away: (u) => hand(0.35 + 0.35 * u, 0.75 - 0.1 * u, 1 - u),
    shake: (u) => hand(0.6 + 0.03 * Math.sin(u * 30), 0.35 + 0.3 * u, 0.5),
  };
  const move = async (name, n = 26) => { for (let f = 0; f < n; f++) { show([MOVES[name](f / (n - 1))]); await sleep(33); } };

  document.querySelector('#signStart [data-sign="camera"]').click();
  await until(() => st().mode === "camera" && $("signStage").width > 0 && !$("signStage").hidden);
  out.camera = { mode: st().mode, on: st().camera, tall: box().height / innerHeight, scrolls: document.documentElement.scrollWidth > innerWidth, tools: !$("signTools").hidden, start: $("signStart").hidden, last: localStorage.getItem("signs.last") };
  $("signStage").dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await sleep(300);
  const f = box();
  out.full = { on: st().full, fills: Math.round(f.width) === innerWidth && Math.round(f.height) === innerHeight, back: !!(history.state && history.state.signFull) };
  $("signClose").click();
  out.window = !!(await until(() => !st().full && !(history.state && history.state.signFull), 4000)) && st().mode === "camera";
  $("signFull").click();
  const again = st().full;
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  out.escape = again && !!(await until(() => !st().full && !(history.state && history.state.signFull), 4000)) && st().mode === "camera";
  await until(() => SignReader.state().state !== "loading", 90000);
  out.state = SignReader.state();
  if (out.state.state !== "ready") return out;
  if (SentryModels.MODELS.sentences) await until(() => !["off", "loading"].includes(SignReader.state().sentences), 60000);
  out.sentences = SignReader.state().sentences;
  out.read = await SignReader.check();

  const teach = async (word, name) => {
    const told = [];
    $("teachWord").value = word;
    $("teachForm").requestSubmit();
    await sleep(100);
    const over = new MutationObserver(() => { const t = $("signTell").textContent; if (t && told[told.length - 1] !== t) told.push(t); });
    over.observe($("signTell"), { childList: true, characterData: true, subtree: true });
    const stop = $("teachGo").textContent;
    for (let i = 0; i < 3; i++) { await down(500); await move(name); }
    await down(500);
    await until(() => !SignReader.teaching(), 5000);
    over.disconnect();
    return { said: $("teachSaid").textContent, stop, told, go: $("teachGo").textContent };
  };
  $("teachForm").requestSubmit();
  out.noWord = $("teachSaid").textContent;
  out.taught = [await teach("mom", "round"), await teach("store", "away")];
  out.list = [...$("teachList").children].map((li) => li.firstChild.textContent).join();
  // Both, one after the other: in the captions as they come, then in the list.
  const looks = new Set(), seen = new MutationObserver(() => looks.add([...$("signWords").querySelectorAll("span")].map((s) => (s.classList.contains("maybe") ? s.textContent + "?" : s.textContent)).join(" ")));
  seen.observe($("signCaption"), { childList: true, subtree: true });
  await down(400);
  await move("round");
  await move("away");
  await down(2200);
  await until(() => st().log.length, 4000);
  if (out.sentences === "ready") await until(() => st().log[0].sentence, 8000);
  seen.disconnect();
  out.both = { log: st().log, looks: [...looks], caption: $("signWords").textContent, sentence: $("signSentence").textContent, shown: !$("signCaption").hidden, logBox: !$("signLogBox").hidden, li: $("signLog").textContent };
  await move("shake");
  await down(2200);
  await sleep(600);
  out.other = st().log.slice(1).map((l) => l.words).join(" / ");
  // The camera stopped by itself: opened again; stopped again at once: told.
  const camera = () => { const s = $("signVideo").srcObject; return s && s.getVideoTracks ? s.getVideoTracks()[0] : null; }, was = camera();
  was.dispatchEvent(new Event("ended"));
  const next = await until(() => { const t = camera(); return t && t !== was && t.readyState === "live" && st().mode === "camera" && HandTracker.getSource() === "camera" && t; }, 10000);
  out.stopped = { again: !!next, first: was.readyState, said: st().mode === "camera" ? "" : $("signSaid").textContent };
  if (next) next.dispatchEvent(new Event("ended"));
  out.stopped.told = await until(() => st().mode === null && $("signSaid").textContent, 5000);
  // (refused with words of its own, as the neckband's camera is: shown as they are)
  navigator.mediaDevices.getUserMedia = async () => { throw Object.assign(new DOMException("in use", "NotReadableError"), { say: "Cluster Call has the camera." }); };
  document.querySelector('#signStart [data-sign="camera"]').click();
  out.stopped.refused = await until(() => st().mode === null && /has the camera/.test($("signSaid").textContent) && $("signSaid").textContent, 5000);
  delete navigator.mediaDevices.getUserMedia;
  document.querySelector('#signStart [data-sign="camera"]').click();
  await until(() => st().mode === "camera" && !$("signStage").hidden && camera() !== next);
  const track = camera();
  $("signClose").click();
  out.closed = !!(await until(() => track.readyState === "ended", 5000)) && st().mode === null && !st().camera && !$("signStart").hidden && $("signCaption").hidden && localStorage.getItem("signs.last") === null;

  // A video, at its own speed; its end reads what's left; a file that isn't one.
  const give = (file) => { const dt = new DataTransfer(); dt.items.add(file); $("signFile").files = dt.files; $("signFile").dispatchEvent(new Event("change")); };
  let ended = 0;
  HandTracker.onVideoEnded(() => ended++);
  const logged = st().log.length;
  give(new File([Uint8Array.from(atob("${clip}"), (c) => c.charCodeAt(0))], "clip.webm", { type: "video/webm" }));
  await until(() => st().mode === "video" && HandTracker.file.time() > 0.2);
  const t0 = performance.now(), from = HandTracker.file.time();
  out.video = { mode: st().mode, row: !$("signVideoRow").hidden && !$("signSeek").disabled, time: $("signTime").textContent, pause: $("signPause").textContent, copy: HandTracker.getFrameImage().width + "x" + HandTracker.getFrameImage().height };
  $("signMirrored").click();
  for (let i = 0; i < 200 && !ended; i++) { const u = i / 26; show(u <= 1 ? [MOVES.round(u)] : []); await sleep(33); }
  out.video.speed = (HandTracker.file.duration() - from) / ((performance.now() - t0) / 1000);
  out.video.ended = ended > 0 && $("signPause").textContent;
  await until(() => st().log.length > logged, 4000);
  out.video.read = st().log.slice(logged).map((l) => l.words).join(" / ");
  $("signMirrored").click();
  $("signClose").click();
  out.video.closed = !!(await until(() => st().mode === null, 3000)) && $("signVideoRow").hidden;
  give(new File(["x"], "broken.mp4", { type: "video/mp4" }));
  out.broken = await until(() => /couldn't be opened/.test($("signSaid").textContent) && $("signSaid").textContent, 8000);
  return out;
})()`;

// The page again, later: what it was taught is still there, taken out when asked (after a question), and stays out.
const SIGN_PAGE_AGAIN = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);
  const until = async (fn, ms = 20000) => { for (const end = performance.now() + ms; performance.now() < end; await sleep(50)) { const v = fn(); if (v) return v; } return null; };
  const names = () => [...$("teachList").children].map((li) => li.firstChild.textContent).join();
  await until(() => window.SignsPage && SignReader.state().state === "ready", 60000);
  const out = { log: SignsPage.state().log.length, kept: names(), asked: [] };
  window.confirm = (q) => (out.asked.push(q), out.asked.length > 1);
  const x = () => $("teachList").querySelector("button") || document.createElement("button");
  x().click();
  await sleep(300);
  out.said = names();
  x().click();
  await until(() => names() === "store", 4000);
  out.one = names();
  x().click();
  await until(() => !names(), 4000);
  out.none = names() === "";
  return out;
})()`;

// ---------- its full translation, in the page ----------
// NUMBERED: the pictures of a video that say which one they are (ffmpeg's lavfi): ten bars, white for each bit of its number.
const NUMBERED = "nullsrc=size=640x360:rate=15:duration=16,geq=lum='if(bitand(N,pow(2,floor(X/64))),235,16)':cb=128:cr=128";
// A video whose pictures carry their number (16 s, 15 a second, base64) is gone through with the finder and the networks
// stood in for: 12 pictures a second, each the right one, the body asked for in every second one; the sentences where the
// hands are calm or gone; a mirrored one the right way round; stopped on the way; a browser's own recording, which doesn't
// say how long it is; a file that isn't one. Then the networks themselves, got as the card gets them: their own check (low: as
// a phone does it, one piece at a time), a video without anybody (clip), and the same done by one of the user's computers
// (through: { rig, code }, or this one: its hidden window), added by its address and code, and gone in the middle of a video;
// and taken off again.
const FULL_PAGE = ({ numbered = "", clip = "", low = false, through = null, networks = true }) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id), shown = (id) => !!$(id).offsetParent;
  const until = async (fn, ms = 20000) => { for (const end = performance.now() + ms; performance.now() < end; await sleep(50)) { const v = fn(); if (v) return v; } return null; };
  await until(() => window.SignsFull && window.SignsPage);
  const step = (text) => console.log("SIGN-STEP " + text);
  const T = SignTranslator, out = {}, file = (b64, name, type) => new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name, { type });
  const buttons = () => ["fullGet", "fullThis", "fullOpen", "fullWhereBox", "fullStop", "fullRemove"].filter(shown).join();
  await until(() => shown("fullGet"), 3000);
  out.card = { buttons: buttons(), get: $("fullGet").textContent, size: Math.round(T.size() / 1e6), computers: shown("fullComputers"), share: shown("fullShareBox"), wide: document.documentElement.scrollWidth <= innerWidth };

  const goThrough = async (video, { mirrored = false, stopAfter = 0 } = {}) => {
    const seen = [], got = [], told = [], waited = [];
    let closed = 0, opened = 0, show = 0;
    const number = (canvas) => {
      const g = canvas.getContext("2d");
      let n = 0;
      for (let b = 0; b < 10; b++) if (g.getImageData(((b + 0.5) / 10) * canvas.width, canvas.height / 2, 1, 1).data[0] > 128) n |= 1 << b;
      return n;
    };
    // (a hand by the right wrist, moving but for 7.5 s to 8.2 s, and gone from 15.3 s on)
    const pose = Array.from({ length: 33 }, (_, i) => [0.5 + 0.1 * Math.cos(i), 0.5 + 0.1 * Math.sin(i)]);
    Object.assign(pose, { 11: [0.6, 0.6], 12: [0.4, 0.6], 15: [0.7, 0.9], 16: [0.3, 0.8] });
    const handAt = (s) => { const u = s < 7.5 ? s : s < 8.2 ? 7.5 : s - 0.7; return Array.from({ length: 21 }, (_, i) => ({ x: 0.3 + 0.03 * Math.sin(u * 9) + 0.02 * Math.cos(i), y: 0.8 + 0.03 * Math.cos(u * 7) + 0.03 * Math.sin(i) })); };
    const find = (canvas, ms, whole) => {
      seen.push([number(canvas), Math.round(ms), whole]);
      return { hands: sleep(5).then(() => (ms >= 15300 ? [] : [handAt(ms / 1000)])), body: whole ? sleep(12).then(() => ({ face: null, pose })) : null };
    };
    const engine = {
      open: async (say) => (opened++, say("Getting ready there"), sleep(50)), close: () => closed++,
      add: async (c) => got.push(c.right.length === 112 * 112 * 3 && c.body.length === 14),
      read: async (parts, onText) => { for (const [i, p] of parts.entries()) onText(i, { text: "from " + p[0] + " to " + p[1], sure: 1 }); },
    };
    if (stopAfter) setTimeout(() => T.stop(), stopAfter);
    const said = [];
    try {
      const r = await T.translate(video, { find, engine, mirrored, show: () => show++, tell: (x) => (x.waiting ? waited.push(x.waiting) : told.push(x)), onSentence: (s) => said.push(s) });
      return { pictures: r.pictures, seen, got: got.length, whole: got.every(Boolean), sentences: r.sentences.map((s) => [s.from, s.to]), told: said.length, end: told[told.length - 1], waited, opened, closed, show, seconds: r.seconds, left: document.querySelectorAll("video:not([id])").length };
    } catch (err) {
      await sleep(100);
      return { error: err.message, stopped: !!err.stopped, pictures: seen.length, closed, left: document.querySelectorAll("video:not([id])").length };
    }
  };
  if (${!!numbered}) {
  const video = file("${numbered}", "numbered.webm", "video/webm");
  step("a video");
  out.plain = await goThrough(video);
  step("a mirrored one");
  out.mirrored = await goThrough(video, { mirrored: true });
  step("one that's stopped");
  out.stop = await goThrough(video, { stopAfter: 700 });
  step("one that isn't a video");
  out.broken = await goThrough(new File(["x"], "broken.mp4", { type: "video/mp4" }));
  step("a browser's own recording");
    // (a browser's own recording, which doesn't say how long it is)
    const c = Object.assign(document.createElement("canvas"), { width: 160, height: 120 }), g = c.getContext("2d"), rec = new MediaRecorder(c.captureStream(30), { mimeType: "video/webm" }), parts = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    rec.start();
    for (const end = performance.now() + 1500; performance.now() < end; await sleep(30)) (g.fillStyle = "hsl(" + performance.now() / 5 + ",60%,50%)"), g.fillRect(0, 0, 160, 120);
    await new Promise((r) => ((rec.onstop = r), rec.stop()));
    const r = await goThrough(new File(parts, "recorded.webm", { type: "video/webm" }));
    out.recorded = { error: r.error, pictures: r.pictures };
  }
  if (!${networks}) return out;

  const marks = new Set();
  const bar = new MutationObserver(() => marks.add($("fullSaid").textContent.replace(/\\d+% of/, "% of")));
  bar.observe($("fullSaid"), { childList: true, characterData: true, subtree: true });
  step("its files");
  $("fullGet").click();
  out.getting = buttons();
  await until(() => !SignsFull.state().doing, 150000);
  bar.disconnect();
  out.got = { buttons: buttons(), said: SignsFull.state().said, marks: [...marks] };
  if (!SignsFull.state().here) return out;
  step("its networks");
  out.works = await T.check(new T.Here({ low: ${low} }));
  if (${!!clip}) {
    step("a video without anybody");
    await SignsFull.work(file("${clip}", "clip.webm", "video/webm"), false);
    out.nobody = { said: SignsFull.state().said, sentences: SignsFull.state().sentences.length, buttons: buttons() };
  }
  const way = ${JSON.stringify(through)} || (window.desktop && (await desktop.remote.start().then((s) => { const u = s.urls.find((x) => x.keyed); return u && { rig: "127.0.0.1:" + new URL(u.url).port, code: new URL(u.url).hash.slice(3) }; })));
  if (way) {
    step("another computer");
    $("fullComputers").open = true;
    $("fullName").value = way.rig;
    $("fullAdd").requestSubmit();
    out.noCode = await until(() => /its code/.test($("fullSaid").textContent) && $("fullSaid").textContent);
    $("fullName").value = way.rig;
    $("fullCode").value = way.code;
    $("fullAdd").requestSubmit();
    out.added = await until(() => /from now on/.test($("fullSaid").textContent) && $("fullSaid").textContent);
    out.where = { shown: shown("fullWhereBox"), picked: $("fullWhere").value === way.rig, options: $("fullWhere").options.length };
    out.there = await T.check(new SignRemote.There(way.rig)).catch((err) => ({ error: err.message }));
    if (${!!clip} && !${JSON.stringify(through)}) {
      // (turned off as it gets ready for a video: this device begins again by itself)
      step("a computer that goes away");
      SignRemote.patience = 1500;
      const told = [], talk = new MutationObserver(() => told.push($("fullSaid").textContent)), said = () => SignsFull.state().said;
      talk.observe($("fullSaid"), { childList: true, characterData: true, subtree: true });
      const going = SignsFull.work(file("${clip}", "clip.webm", "video/webm"), false);
      out.lost = { begun: await until(() => / is getting ready…$/.test(said()) && said()) };
      await desktop.remote.stop();
      await going;
      talk.disconnect();
      Object.assign(out.lost, { told: told.find((t) => /stopped answering/.test(t)), said: said(), doing: SignsFull.state().doing });
    }
    if (window.desktop && !${JSON.stringify(through)}) await desktop.remote.stop();
    await SignsFull.lookAround();
    out.gone = { options: $("fullWhere").options.length, buttons: buttons() };
  }
  step("taken off again");
  window.confirm = () => true;
  $("fullRemove").click();
  // (got again when wanted; where a computer's picked that does it, nothing's needed here)
  out.removed = !!(await until(() => !SignsFull.state().here && !shown("fullRemove") && shown($("fullWhere").value === "here" ? "fullGet" : "fullOpen"), 5000)) && !(await T.has());
  return out;
})()`;

// What that has to have said. where: "a computer", "a phone"; low: the way a phone does it.
function judgeFull(check, f, { where, low = false, error = "" }) {
  f = f || {};
  const turned = (n) => [...n.toString(2).padStart(10, "0")].reverse().reduce((a, b) => a * 2 + Number(b), 0);
  const right = (r, number = (n) => n) => !!r && !r.error && r.pictures === 192 && r.got === 192 && r.whole && r.seen.length === 192 && r.seen.every(([n, ms, whole], k) => Math.abs(number(n) - k * 1.25) <= 1 && ms === Math.round((k * 1000) / 12) && whole === (k % 2 === 0)) &&
    r.sentences.length === 2 && [[0, 7.85], [7.85, 15.6]].every(([a, b], i) => Math.abs(r.sentences[i][0] - a) <= 0.6 && Math.abs(r.sentences[i][1] - b) <= 0.6) && r.told === 2 && r.end.at === r.end.of && r.waited.length === 1 && r.opened === 1 && r.closed === 1 && r.show === 192 && !r.left;
  const p = f.plain, m = f.mirrored, video = !low, s = f.stop || {}, b = f.broken || {}, rec = f.recorded || {}, brief = (r) => r && { ...r, seen: r.seen && (right(r) || right(r, turned) ? r.seen.length : r.seen) };
  if (video) check(`Sign Reader's full translation goes through a video, on ${where} (its networks stood in for): 12 pictures a second, each the right one, the body looked for in every second; two sentences, each with its time; a mirrored one turned back; stopped on the way it lets go of everything; a browser's own recording; a file that isn't a video is said`,
    !error && right(p) && right(m, turned) && s.stopped && s.pictures < 192 && s.closed >= 1 && !s.left && /can't show that video/.test(b.error || "") && !b.left && !rec.error && Math.abs(rec.pictures - 18) <= 5,
    JSON.stringify(error ? { error } : { plain: brief(p), mirrored: brief(m), stop: s, broken: b, recorded: rec }));
  const c = f.card || {}, g = f.got || {}, w = f.works || {}, n = f.nobody || {};
  check(`Sign Reader's full translation is an add-on: its card on ${where} says how big it is and gets it when asked, telling how far it is; then its networks read ${low ? "(one piece in memory at a time) " : ""}a movement made by a formula as on every other device${video ? "; in a video without anybody nobody signs, and it says so" : ""}; it's taken off again when asked`,
    !error && c.buttons === "fullGet" && c.get === `Get it (${c.size} MB)` && c.wide && f.getting === "" && g.buttons === "fullOpen,fullRemove" && g.said === "It's ready: pick a video." && g.marks.includes(`Getting it: % of ${c.size} MB`) && w.right &&
      (!video || (n.said === "Nobody was seen signing in it." && n.sentences === 0)) && f.removed,
    JSON.stringify(error ? { error } : { card: c, getting: f.getting, got: g, works: w, nobody: n, removed: f.removed }));
}

module.exports = { checkSignSums, checkSignCrops, SIGN_PAGE, SIGN_PAGE_AGAIN, FULL_PAGE, NUMBERED, judgeFull };
