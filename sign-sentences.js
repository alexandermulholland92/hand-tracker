/**
 * sign-sentences.js — Sign Reader: the words it read as an English sentence ("tomorrow mom store go" -> "Mom is going to
 * the store tomorrow."). A small language model writes it (T5, trained for this app on sentences of Tatoeba's: the
 * README says how), on the device, in sign-reader-worker.js. It only knows the words, not how they were signed, and a model
 * like it can make things up, so what it writes is checked: every word in it is one that was read, in another form
 * maybe, or a small one English needs ("the", "is", "to"), nothing that was read is left out, and it says "not" only where
 * that was signed. Of its best tries the first that holds is shown; none: the words as they were read. Signed, what's done
 * often comes last ("mom store go"): such words are tried in English's order too, and the likelier sentence counts.
 *
 *   const w = new SignSentences.Writer({ pieces: [[piece, score], ...] }, next)   // next(words, written, n): the model
 *   await w.write("tomorrow mom store go")   // -> "Mom is going to the store tomorrow." or null (nothing that holds)
 *   SignSentences.holds(sentence, words)     // -> "" or what's wrong with it
 *   SignSentences.orders("mom store go")     // -> ["mom store go", "mom go store"]
 */

(function (global) {
  const BEAMS = 4, MOST = 40, SURE = -0.1, SECOND = -0.1; // (tries carried on at once, pieces a sentence has at most, and what's taken off for its order: write())
  const END = 1, UNKNOWN = 2;

  const set = (text) => new Set(text.split(" "));

  // ---------- a word's forms ----------
  const FORMS = {}; // (a form that isn't made by the rules -> its word)
  for (const line of ("become:became|begin:began begun|bite:bit bitten|blow:blew blown|break:broke broken|bring:brought|build:built|burn:burnt|buy:bought|catch:caught|choose:chose chosen|come:came|" +
    "dig:dug|do:did done does|draw:drew drawn|dream:dreamt|drink:drank drunk|drive:drove driven|eat:ate eaten|fall:fell fallen|feed:fed|feel:felt|fight:fought|find:found|fly:flew flown|forget:forgot forgotten|" +
    "forgive:forgave forgiven|freeze:froze frozen|get:got gotten|give:gave given|go:went gone goes|grow:grew grown|hang:hung|have:had has|hear:heard|hide:hid hidden|hold:held|keep:kept|know:knew known|" +
    "lead:led|learn:learnt|leave:left|lend:lent|lie:lay lain|light:lit|lose:lost|make:made|mean:meant|meet:met|pay:paid|ride:rode ridden|ring:rang rung|rise:rose risen|run:ran|say:said|see:saw seen|sell:sold|" +
    "send:sent|shake:shook shaken|show:shown|sing:sang sung|sink:sank sunk|sit:sat|sleep:slept|smell:smelt|speak:spoke spoken|spend:spent|stand:stood|steal:stole stolen|stick:stuck|sweep:swept|swim:swam swum|" +
    "take:took taken|teach:taught|tear:tore torn|tell:told|think:thought|throw:threw thrown|understand:understood|wake:woke woken|wear:wore worn|win:won|write:wrote written|" +
    "man:men|woman:women|child:children|foot:feet|tooth:teeth|mouse:mice|goose:geese|wolf:wolves|knife:knives|wife:wives|life:lives|leaf:leaves|police:policeman policemen policewoman|fireman:firemen|person:people|" +
    "my:mine|we:us our ours|you:your yours|i:me my mine|he/she/it:he she it they him her them his hers its their theirs|that:this these those|hurt:hurts|" +
    "mom:mother mommy mum mummy mama|dad:father daddy papa|grandma:grandmother granny|grandpa:grandfather|tv:television|airplane:plane|refrigerator:fridge|hello:hi hey|bye:goodbye|fine:ok okay|bathroom:toilet restroom|" +
    "call:phone|gift:present|mad:angry|garbage:trash rubbish|child:kid|kitty:kitten cat|puppy:dog|fireman:firefighter|police:cop|pajamas:pyjamas|sick:ill|big:large|scared:afraid|car:automobile|store:shop").split("|")) {
    const [word, forms] = line.split(":");
    for (const f of forms.split(" ")) (FORMS[f] = FORMS[f] || []).push(word);
  }
  function words(form) {
    const w = form.replace(/'s$|'$/, ""), out = new Set();
    const add = (x) => x.length > 1 && [x, ...(FORMS[x] || [])].forEach((y) => out.add(y));
    [w, ...(FORMS[w] || [])].forEach((x) => out.add(x));
    if (/s$/.test(w) && w !== "his") add(w.slice(0, -1));
    if (/es$/.test(w)) add(w.slice(0, -2));
    if (/ies$/.test(w)) add(w.slice(0, -3) + "y");
    for (const end of ["ed", "ing", "er", "est"]) {
      if (!w.endsWith(end) || w.length < end.length + 2) continue;
      const root = w.slice(0, -end.length);
      add(root);
      add(root + "e");
      if (/(.)\1$/.test(root)) add(root.slice(0, -1));
      if (/i$/.test(root)) add(root.slice(0, -1) + "y");
    }
    return out;
  }

  // ---------- does what it wrote hold? ----------
  // Small words English needs and signing doesn't: they may be there though nobody signed them.
  const SMALL = new Set(("a an the i me my you your he him his she her it its we us our they them their this that these those there am is are was were be been being do does did have has had will " +
    "to of in on at for from with by about as and some going i'm i've i'll you're you've you'll he's he'll she's she'll it's it'll we're we've we'll they're they've they'll that's there's what's where's who's how's let's").split(" "));
  const NOT = /^(not|no|never|nobody|nothing|none|cannot|without|.*n't)$/;
  // Signs that say when or how rather than what, and may be in the sentence as its tense only, or as another small word.
  const MAY_GO = new Set("finish before will on for into to there that he/she/it you we my i me have can now".split(" "));
  const THERE_IS = /^(is|are|was|were|will|won't|has|have|had|(is|are|was|were|has|have|had)n't)$/; // ("there are", "is there")
  // (places somebody goes to, and things something can be in or on)
  const TO = "home store school farm bedroom bathroom backyard outside pool park hospital church library restaurant beach city office airport kitchen town zoo museum class";
  const PLACES = set(TO + " room house garage car bus bed chair table tree water boat closet stairs grass moon");
  const GO_THERE = new RegExp(` (have to|want|need) (${TO.replace(/ /g, "|")}) `);
  const split = (text) => (String(text).toLowerCase().replace(/’/g, "'").match(/[a-z0-9][a-z0-9'/]*/g) || []);

  function holds(sentence, read) {
    const got = split(sentence), had = split(read), forms = new Set();
    for (const w of had) for (const f of words(w)) forms.add(f);
    const no = had.some((w) => NOT.test(w));
    const to = GO_THERE.test(` ${had.join(" ")} `); // (somewhere they want or have to go)
    for (const [i, w] of got.entries()) {
      if (NOT.test(w)) {
        if (!no) return `"${w}" wasn't signed`;
        continue;
      }
      if (w === "there" && !had.includes("there") && !THERE_IS.test(got[i + 1]) && !THERE_IS.test(got[i - 1])) return "\"there\" wasn't signed";
      if (w === "go" && to) continue;
      if (SMALL.has(w) || [...words(w)].some((f) => forms.has(f))) continue;
      if (/^(like|would|.*'d)$/.test(w) && had.includes("want")) continue; // (I'd like)
      return `"${w}" wasn't signed`;
    }
    if (no && !got.some((w) => NOT.test(w))) return "it leaves out the not";
    const said = new Set(got.flatMap((w) => [...words(w)]));
    for (const w of had) if (!MAY_GO.has(w) && !NOT.test(w) && ![...words(w)].some((f) => said.has(f)) && !(w === "want" && said.has("like"))) return `it leaves out "${w}"`;
    return "";
  }

  // ---------- the order it was signed in ----------
  // Where to or what may come before what's done ("mom store go tomorrow"), or what it's about first of all ("milk mom
  // drink"); in the sentences the model learnt from it hardly ever does. These are such words in English's order as well
  // ("mom go store tomorrow"), after the words as they were read. Only plain sentences, with one thing done and that last.
  // (done to something; done somewhere; both a thing done and how something is)
  const DOES = set("want need like love hate have see watch read write eat drink make cook buy sell pay get take bring give send find lose open close clean wash cut fix break build know learn study teach meet visit help call hug kiss feed touch taste smell wear drop throw catch hear listen ride draw sing use keep carry hold pull push vacuum dry blow bite remember forget"),
    GOES = set("go come walk run drive fly travel move live stay sleep sit stand wait play work jump hide fall swim"),
    ALSO = set("open close clean dry cut"),
    HELPS = set("not never no will can want need have_to must should like start stop try finish please now"),
    WHEN = set("tomorrow yesterday today tonight now later soon finish please not already again morning afternoon evening night"),
    THINGS = set("tv airplane apple balloon bath book carrot cereal chocolate cloud drawer dryer flag flower food french_fries garbage gift window gum hat helicopter ice_cream jacket jeans lamp milk mitten napkin nuts pajamas pen pencil penny pizza puzzle radio rain refrigerator scissors shirt shoe shower snack snow story sun toothbrush toy underwear zipper arm cheek chin ear eye face feet finger hair head lips mouth nose tongue tooth hand " +
      "bread egg cheese coffee tea juice soup cake cookie candy meat rice bike train truck phone computer money job game ball movie music picture letter paper door key coat dress sock glasses medicine dinner lunch breakfast"),
    ALIVE = set("mom dad grandma grandpa brother sister uncle aunt boy girl man woman child baby person people friend teacher police fireman cowboy clown wife husband son daughter cousin doctor dog cat puppy kitty bird cow horse pig hen duck goose bee bug fish frog owl mouse wolf lion tiger zebra giraffe elephant alligator donkey animal rabbit bear monkey"),
    SAYS = set("i me you we us he/she/it they he she it him them yourself"),
    // (what kind, and which: before its thing or after it)
    KIND = "new old big small little long short high hot cold wet dirty good bad better best nice pretty cute happy sad mad hungry thirsty sleepy sick tired noisy loud quiet fast slow red blue green yellow black white brown orange pink purple gray yucky sticky empty favorite hard easy ready late early",
    WHICH = set("my your our his her their that this these those all any another every many some more one two three four five six seven eight nine ten " + KIND),
    // (when it is, and the small words between things)
    OTHER = set("tomorrow yesterday today tonight now later soon before after already always never sometimes often again first last next morning afternoon evening night noon day week month year summer winter monday tuesday wednesday thursday friday saturday sunday time maybe also only just very really too than with without for from in into on at under over up down to of off out by about beside where why yes no not hello bye fine please thank_you there here will can have_to must should start stop try finish"),
    // (more than one plain sentence, or a question about what it's done to)
    JOINS = set("and or but because if so then than while as when who which whose what how say think tell ask talk hope believe look pretend");
  const ONE = /\b(ice cream|french fries|thank you|have to)\b/g;

  // -> { list: [the words as they were read, ...in other orders], sure: it can only be one of the others }
  function reordered(text) {
    const w = text.replace(ONE, (x) => x.replace(" ", "_")).split(/\s+/).filter(Boolean), none = { list: [text], sure: false };
    const doing = w.map((x, i) => (DOES.has(x) || GOES.has(x) ? i : -1)).filter((i) => i >= 0), i = doing[doing.length - 1];
    let from = i; // (all of what's done: "not want go")
    while (from > 0 && (HELPS.has(w[from - 1]) || DOES.has(w[from - 1]))) from--;
    if (w.length === 2 && set(KIND).has(w[0]) && (THINGS.has(w[1]) || PLACES.has(w[1]) || ALIVE.has(w[1]))) return { list: [text, `${w[1]} ${w[0]}`], sure: false }; // ("dirty shirt": it's dirty)
    if (GO_THERE.test(` ${text} `) && !w.some((x) => GOES.has(x) || JOINS.has(x))) return { list: [text, ` ${text} `.replace(GO_THERE, " $1 go $2 ").trim()], sure: true }; // ("have to bathroom")
    if (!doing.length || doing[0] < from || w.some((x) => JOINS.has(x)) || !w.slice(i + 1).every((x) => WHEN.has(x))) return none;
    const thing = (x) => ![SAYS, WHICH, OTHER, DOES, GOES].some((kind) => kind.has(x));
    // where what's named just before `end` starts: one thing with its "my", "red"..., or who's pointed at (nothing: end)
    const named = (end) => {
      let k = end, got = false;
      while (k > 0 && (WHICH.has(w[k - 1]) || (!got && (thing(w[k - 1]) || SAYS.has(w[k - 1]))))) got = !WHICH.has(w[--k]) || got;
      return got ? k : end;
    };
    const what = named(from), who = named(what), cut = (a, b) => w.slice(a, b), is = (kind, a, b) => cut(a, b).some((x) => kind.has(x)), done = cut(from, i + 1), rest = cut(i + 1);
    // 3: who's pointed at; 2: somebody, or an animal; 1: it doesn't know (a name, mostly); 0: a thing or a place
    const kind = (a, b) => (is(SAYS, a, b) ? 3 : is(ALIVE, a, b) ? 2 : is(THINGS, a, b) || is(PLACES, a, b) ? 0 : 1), goes = GOES.has(w[i]), out = [];
    if (what === from) return none;
    if (who < what) {
      const x = kind(who, what), y = kind(what, from);
      // Can `by` do it to `to`, or go there?
      const can = (by, to, a, b) => to < 3 && (goes ? is(PLACES, a, b) || (to === 1 && by > 1) : by > to || by === to || (by === 1 && to === 2));
      if (can(x, y, what, from)) out.push([...cut(0, what), ...done, ...cut(what, from), ...rest]);
      if (can(y, x, who, what)) out.push([...cut(0, who), ...cut(what, from), ...done, ...cut(who, what), ...rest]); // (what it's about came first)
    } else if (goes ? is(PLACES, what, from) : !kind(what, from)) out.push([...cut(0, what), ...done, ...cut(what, from), ...rest]); // ("store go", "milk want": who isn't said)
    return { list: [text, ...out.map((x) => x.join(" ").replace(/_/g, " "))], sure: out.length === 1 && !ALSO.has(w[i]) };
  }
  const orders = (text) => reordered(text).list;

  // ---------- writing ----------
  // T5's own word pieces, only the ones its sentences have; each word cut the likeliest way (as it was in its training).
  class Pieces {
    constructor(list) {
      this.list = list;
      this.id = new Map(list.map(([p], i) => [p, i]));
      this.longest = list.reduce((n, [p], i) => (i > UNKNOWN ? Math.max(n, p.length) : n), 1);
    }
    word(w) {
      const x = "\u2581" + w, n = x.length, best = Array.from({ length: n + 1 }, () => ({ score: -1e9, from: 0, id: UNKNOWN }));
      best[0].score = 0;
      for (let i = 0; i < n; i++) {
        if (best[i].score <= -1e9) continue;
        for (let j = i + 1; j <= Math.min(n, i + this.longest); j++) {
          const id = this.id.get(x.slice(i, j));
          if (id !== undefined && id > UNKNOWN && best[i].score + this.list[id][1] > best[j].score) best[j] = { score: best[i].score + this.list[id][1], from: i, id };
        }
        if (best[i + 1].score <= -1e9) best[i + 1] = { score: best[i].score - 30, from: i, id: UNKNOWN };
      }
      const out = [];
      for (let j = n; j; j = best[j].from) out.unshift(best[j].id);
      return out;
    }
    ids(text) {
      return [...text.split(/\s+/).filter(Boolean).flatMap((w) => this.word(w)), END];
    }
    text(ids) {
      return ids.map((i) => (i > UNKNOWN ? this.list[i][0] : "")).join("").replace(/\u2581/g, " ").trim();
    }
  }

  class Writer {
    constructor({ pieces }, next) {
      this.pieces = new Pieces(pieces);
      this.next = next;
    }
    // Its likeliest sentences, the best first: [{ text, score }] (score: how likely its pieces were, the mean of their
    // logarithms). A try is whole where its end is among the likeliest next pieces of all; it's over once none that's
    // still being written can be better.
    async tries(words) {
      const ids = this.pieces.ids(words), size = this.pieces.list.length;
      let beams = [{ ids: [0], score: 0 }], done = [];
      for (let step = 1; step <= MOST && beams.length; step++) {
        const p = await this.next(ids, beams.flatMap((b) => b.ids), beams.length), more = [];
        beams.forEach((b, k) => {
          const top = [];
          for (let i = 0; i < size; i++) {
            const v = p[k * size + i];
            if (top.length === BEAMS && v <= top[BEAMS - 1][1]) continue;
            top.push([i, v]);
            top.sort((x, y) => y[1] - x[1]);
            if (top.length > BEAMS) top.pop();
          }
          for (const [i, v] of top) more.push({ ids: [...b.ids, i], score: b.score + v });
        });
        more.sort((x, y) => y.score - x.score);
        beams = [];
        more.slice(0, 2 * BEAMS).forEach((b, rank) => {
          if (b.ids[b.ids.length - 1] !== END) beams.push(b);
          else if (rank < BEAMS) done.push({ text: this.pieces.text(b.ids), score: b.score / step });
        });
        beams.length = Math.min(beams.length, BEAMS);
        done = done.sort((x, y) => y.score - x.score).slice(0, BEAMS);
        if (done.length === BEAMS && beams.length && done[BEAMS - 1].score >= beams[0].score / step) break;
      }
      return done;
    }
    // The likeliest of the orders it may have been meant in. As it was signed it's no order of English's where only one of
    // the others can be: that one counts then, though it's a little less likely.
    async write(words) {
      const { list, sure } = reordered(words);
      let best = null;
      for (const [k, order] of list.entries()) {
        for (const t of await this.tries(order)) {
          // ("Who's that there?": it likes to end so, whoever is there)
          const text = /\bthere\b/.test(words) ? t.text : t.text.replace(/(\S+) there([.?!])$/, (all, before, end) => (/^(be|been|being|is|are|was|were)$/i.test(before) ? all : before + end));
          if (!text || holds(text, words)) continue;
          const score = t.score + (k ? 0 : sure ? SURE : 0) + (k > 1 ? SECOND : 0);
          if (!best || score > best.score) best = { text, score };
          break;
        }
      }
      return best && asSigned(best.text, words);
    }
  }
  // Mom, Dad, Grandma and Grandpa are called what was signed ("Mum", "Father" and "the grandmother" are the sentences' it learnt from).
  const FAMILY = [["mom", "mother|mum|mummy|mommy|mama"], ["dad", "father|daddy|papa"], ["grandma", "grandmother|granny"], ["grandpa", "grandfather"]];
  function asSigned(sentence, read) {
    const had = split(read);
    for (const [name, others] of FAMILY) {
      if (!had.includes(name)) continue;
      sentence = sentence.replace(new RegExp(`(\\b(?:my|your|his|her|our|their|its|a)\\s+)?\\b(?:the\\s+)?(?:${others}|${name})\\b(?!s)`, "gi"), (_, whose) => (whose ? whose + name : name[0].toUpperCase() + name.slice(1)));
    }
    return sentence;
  }

  const api = { Pieces, Writer, holds, orders, reordered, asSigned, words };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.SignSentences = api;
})(typeof self !== "undefined" ? self : globalThis);
