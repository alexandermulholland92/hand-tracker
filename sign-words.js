/**
 * sign-words.js — Sign Reader's words: the 250 signs its network knows, by number, as they're shown and as the
 * sentence model reads them, and what's said on the page from a list of read signs.
 *
 * The signs are PopSign's (Georgia Tech and the Deaf Professional Arts Network, for deaf children's parents to learn
 * with): a child's first words, so there's "potty" and "owie", but no "I", "you" or "want".
 *
 *   SignWords.LIST                 // 250 words as shown, by the network's own numbers
 *   SignWords.shown(item)          // a read item's word as shown (sign-stream.js's items)
 *   SignWords.told(item)           // the same, a guess with its question mark: "horse?"
 *   SignWords.fed(items)           // a sentence's items as the sentence model reads them: "tomorrow mom store go"
 *   SignWords.plain(items)         // the same as a line to show without it: "tomorrow mom store go"
 */

(function (global) {
  // (by number: the order the network was taught them in)
  const LIST = (
    "TV|after|airplane|all|alligator|animal|another|any|apple|arm|aunt|awake|backyard|bad|balloon|bath|because|bed|bedroom|bee|" +
    "before|beside|better|bird|black|blow|blue|boat|book|boy|brother|brown|bug|bye|call|can|car|carrot|cat|cereal|" +
    "chair|cheek|child|chin|chocolate|clean|close|closet|cloud|clown|cow|cowboy|cry|cut|cute|dad|dance|dirty|dog|doll|" +
    "donkey|down|drawer|drink|drop|dry|dryer|duck|ear|elephant|empty|every|eye|face|fall|farm|fast|feet|find|fine|" +
    "finger|finish|fireman|first|fish|flag|flower|food|for|french fries|frog|garbage|gift|giraffe|girl|give|window|go|goose|grandma|" +
    "grandpa|grass|green|gum|hair|happy|hat|hate|have|have to|head|hear|helicopter|hello|hen|he/she/it|hide|high|home|horse|" +
    "hot|hungry|ice cream|if|into|jacket|jeans|jump|kiss|kitty|lamp|later|like|lion|lips|listen|look|loud|mad|make|" +
    "man|many|milk|my/mine|mitten|mom|moon|morning|mouse|mouth|nap|napkin|night|no|noisy|nose|not|now|nuts|old|" +
    "on|open|orange|outside|owie|owl|pajamas|pen|pencil|penny|person|pig|pizza|please|police|pool|potty|pretend|pretty|puppy|" +
    "puzzle|quiet|radio|rain|read|red|refrigerator|ride|room|sad|same|say|scissors|see|shh|shirt|shoe|shower|sick|sleep|" +
    "sleepy|smile|snack|snow|stairs|stay|sticky|store|story|stuck|sun|table|talk|taste|thank you|that|there|think|thirsty|tiger|" +
    "time|tomorrow|tongue|tooth|toothbrush|touch|toy|tree|uncle|underwear|up|vacuum|wait|wake|water|wet|we/us|where|white|who|" +
    "why|will|wolf|yellow|yes|yesterday|yourself|yucky|zebra|zipper"
  ).split("|");
  // The sentence model reads them small, and these as the words its sentences have.
  const FED = { "my/mine": "my", "we/us": "we", owie: "hurt", potty: "bathroom", shh: "quiet" };

  const shown = (item) => (item.kind === "sign" ? LIST[item.word] || "?" : item.kind === "spelled" ? spelledWord(item.word) : String(item.word));
  // Letters as a word: a name or a word as it's written, a web address or a number as it is.
  function spelledWord(text) {
    const t = String(text).trim();
    return /^[a-z]+(?: [a-z]+)*$/.test(t) ? t.replace(/\b[a-z]/g, (c) => c.toUpperCase()) : t;
  }
  const fed = (items) => items.map((i) => { const w = shown(i); return (FED[w] || w).toLowerCase(); }).join(" ");
  const told = (item) => shown(item) + (item.guess ? "?" : "");
  const plain = (items) => items.map(told).join(" ");

  const api = { LIST, FED, shown, told, fed, plain, spelledWord };
  if (typeof module === "object" && module.exports) module.exports = api;
  global.SignWords = api;
})(typeof self !== "undefined" ? self : globalThis);
