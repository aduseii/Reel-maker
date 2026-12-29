// Instagram caption and hashtag engine, the same one Instagram Studio (aduseii/crop,
// src/lib/instagram-caption.ts) uses. No AI service: the caption follows the reel's caption box
// until you edit it, and hashtags come from show titles, names, networks and the kind of story.
// House rules: no em dashes, no emojis, ends with punctuation, never #SitcomCrave.
// Keep this file, app/ig_caption.py and ios/ReelMaker/IGCaption.swift in step.

export const defaultHashtags = ["#sitcom", "#comedy", "#comedytelevision"];
export const maxHashtags = 10;
const minHashtags = 5;
const fillerHashtags = ["#tvshows", "#television", "#sitcoms"];
const bannedHashtags = new Set(["#sitcomcrave", "#sitcomcraveig"]);

const networks = [
  [/\bNBC\b/, "#NBC"], [/\bABC\b/, "#ABC"], [/\bCBS\b/, "#CBS"], [/\bFOX\b|\bFox\b(?! News)/, "#FOX"],
  [/\bNetflix\b/i, "#Netflix"], [/\bHulu\b/i, "#Hulu"], [/\bHBO Max\b/i, "#HBOMax"], [/\bHBO\b(?! Max)/, "#HBO"],
  [/\bMax\b/, "#Max"], [/\bPeacock\b/, "#Peacock"], [/\bParamount\+|\bParamount Plus\b/i, "#ParamountPlus"],
  [/\bApple TV\+?/i, "#AppleTV"], [/\bPrime Video\b|\bAmazon\b/i, "#PrimeVideo"], [/\bDisney\+|\bDisney Plus\b/i, "#DisneyPlus"],
  [/\bComedy Central\b/i, "#ComedyCentral"], [/\bFXX?\b/, "#FX"], [/\bAdult Swim\b/i, "#AdultSwim"], [/\bBET\b/, "#BET"],
  [/\bNickelodeon\b|\bNick at Nite\b/i, "#Nickelodeon"], [/\bTBS\b/, "#TBS"], [/\bThe CW\b|\bCW\b/, "#TheCW"],
];

const topics = [
  [/\brenew(s|ed|al)?\b/i, "#Renewed"],
  [/\bcancel(s|led|ed|lation)?\b|\baxed\b/i, "#Cancelled"],
  [/\btrailer\b|\bteaser\b/i, "#Trailer"],
  [/\bpremiere(s|d)?\b/i, "#Premiere"],
  [/\breunion\b|\breunite(s|d)?\b/i, "#Reunion"],
  [/\breboot\b|\brevival\b/i, "#Reboot"],
  [/\banniversary\b/i, "#Anniversary"],
  [/\bbirthday\b/i, "#HappyBirthday"],
  [/\bpasse[sd] away\b|\bdies\b|\bdied\b|\bdeath\b|\bremembering\b|\brest in peace\b/i, "#RIP"],
  [/\bEmmys?\b/i, "#Emmys"], [/\bGolden Globes?\b/i, "#GoldenGlobes"], [/\bSAG Awards?\b/i, "#SAGAwards"],
  [/\bcast(s|ing)?\b|\bjoins\b/i, "#Casting"],
  [/\bfirst look\b/i, "#FirstLook"],
  [/\bthrowback\b/i, "#Throwback"],
  [/\bbehind the scenes\b|\bBTS\b/, "#BehindTheScenes"],
];

// Capitalised words that start a name-like run but are not names.
const notNames = new Set(`A An The And Or But Of In On At To For With From By As After Before During Season Episode Series
Part Live New Old Star Stars Cast Creator Showrunner Actor Actress Comedian Exclusive Breaking Watch Video Photos Photo
January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday
Today Tonight Tomorrow Yesterday Christmas Halloween Thanksgiving Easter Award Awards Emmy Emmys Golden Globe Globes Oscar Oscars
Remembering Happy Birthday Netflix Hulu Peacock Paramount Apple Prime Video Disney Comedy Central Adult Swim Nickelodeon HBO Max
NBC ABC CBS FOX FX TBS BET CW Instagram Twitter TikTok YouTube Hollywood Reporter Variety Deadline TVLine Getty Images Studio Studios
Kids Choice Night Show Late Saturday Hall Fame Walk Theatre Theater Hotel Gala Festival`.split(/\s+/));

function tagify(text) {
  const words = text
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/['’`.]/g, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  if (!words.length) return "";
  const tag = words.map((w) => /^[A-Z0-9]+$/.test(w) && w.length <= 4 ? w : w[0].toUpperCase() + w.slice(1)).join("");
  return tag.length > 1 && tag.length <= 40 && !/^\d+$/.test(tag) ? `#${tag}` : "";
}

/** Show titles written in quotes: 'The Office', ‘Hacks’ or "Abbott Elementary". */
export function findTitles(text) {
  const titles = [];
  const pattern = /(?:^|[\s(“"])['‘]([^'’]{2,60}?)['’](?=[\s.,:;!?)”"]|'s\b|’s\b|$)|["“]([^"”]{2,60})["”]/g;
  for (const m of text.matchAll(pattern)) {
    const title = (m[1] ?? m[2] ?? "").trim();
    if (title && /[A-Z0-9]/.test(title[0])) titles.push(title);
  }
  return titles;
}

/** Runs of two or three capitalised words outside quoted titles, e.g. "Mindy Kaling". */
export function findNames(text) {
  let rest = text;
  for (const title of findTitles(text)) rest = rest.split(title).join(" | ");
  const names = [];
  const word = String.raw`[A-Z][a-zA-Z]*(?:['’-][A-Za-z]+)*\.?`;
  const pattern = new RegExp(String.raw`\b(${word}(?:\s+${word}){1,2})\b`, "g");
  for (const m of rest.matchAll(pattern)) {
    const parts = m[1].split(/\s+/).map((p) => p.replace(/\.$/, "").replace(/['’]s$/, ""));
    while (parts.length && notNames.has(parts[0])) parts.shift();
    while (parts.length && notNames.has(parts[parts.length - 1])) parts.pop();
    if (parts.length >= 2 && parts.every((p) => !notNames.has(p))) names.push(parts.join(" "));
  }
  return names;
}

/** The show a post is about: the first title written in quotes, or "" (then type it in Show). */
export function deriveShow(text) {
  return findTitles(splitSource(text || "")[0])[0] || "";
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** House style puts show titles in single quotes, wherever it is written without quotes, in the show's own spelling. */
export function quoteShow(text, show) {
  show = (show || "").trim().replace(/^['‘’"“”]+|['‘’"“”]+$/g, "");
  if (!show) return text;
  const pattern = new RegExp(`(?<![\\w'‘"“])${escapeRe(show)}(?![\\w'’"”])`, "gi");
  return text.replace(pattern, () => `'${show}'`);
}

/** House-style caption: tidy spacing, no em dashes, no emojis, the show in quotes, ends with punctuation. */
export function captionFromHeadline(headline, { remembering = false, show = "" } = {}) {
  let t = (headline || "")
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/\p{Extended_Pictographic}\uFE0F?/gu, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.:;!?])/g, "$1")
    .trim();
  if (!t) return "";
  t = quoteShow(t, show);
  if (remembering && !/^remembering\b/i.test(t)) t = `Remembering ${t}`;
  if (!/[.!?:]["”'’)]*$/.test(t)) t += ".";
  return t;
}

/** 5 to 10 hashtags: show titles, names, networks and story type first, then the three defaults. */
export function hashtagsFor(text, { remembering = false, show = "" } = {}) {
  const found = [];
  const add = (tag) => {
    if (!tag || bannedHashtags.has(tag.toLowerCase())) return;
    if (found.some((e) => e.toLowerCase() === tag.toLowerCase())) return;
    found.push(tag);
  };
  if ((show || "").trim()) {
    add(tagify(show));
    text = quoteShow(text, show);   // so its words aren't read as a person's name
  }
  for (const title of findTitles(text)) add(tagify(title));
  for (const name of findNames(text)) add(tagify(name));
  for (const [p, tag] of networks) if (p.test(text)) add(tag);
  if (remembering) add("#RIP");
  for (const [p, tag] of topics) if (p.test(text)) add(tag);
  const defaults = defaultHashtags.filter((d) => !found.some((e) => e.toLowerCase() === d));
  const specific = found.filter((t) => !defaultHashtags.includes(t.toLowerCase())).slice(0, maxHashtags - defaults.length);
  const tags = [...specific, ...defaults];
  for (const f of fillerHashtags) if (tags.length < minHashtags && !tags.includes(f)) tags.splice(tags.length - defaults.length, 0, f);
  return tags;
}

/** Normalise a typed hashtag: "the office" -> "#TheOffice". */
export function cleanHashtag(input) {
  const raw = (input || "").trim().replace(/^#+/, "");
  if (!raw) return "";
  if (/^[A-Za-z0-9_]+$/.test(raw)) return bannedHashtags.has(`#${raw.toLowerCase()}`) ? "" : `#${raw}`;
  const tag = tagify(raw);
  return bannedHashtags.has(tag.toLowerCase()) ? "" : tag;
}

/** "Variety" -> "(via Variety)"; an already bracketed credit is kept as typed. */
export function sourceLine(source) {
  const t = (source || "").trim();
  if (!t) return "";
  return /^\(.*\)$/.test(t) ? t : `(via ${t.replace(/^via\s+/i, "")})`;
}

/** Caption, then the (via Source) credit, then hashtags, each separated by a blank line. */
export function fullCaption(caption, hashtags, source = "") {
  return [(caption || "").trim(), sourceLine(source), hashtags.join(" ")].filter(Boolean).join("\n\n");
}

// ---- the post's own credit at the end, "(via Variety)" or "[Deadline]", as the Studio reads it
const namedOutlets = new Set([
  "deadline", "variety", "people", "elle", "vogue", "vulture", "e! news",
  "the hollywood reporter", "entertainment weekly", "rolling stone", "the wrap",
  "thewrap", "the new york times", "the guardian", "vanity fair", "instagram",
  "youtube", "tiktok", "netflix", "abc news", "bbc news", "access hollywood",
]);

function sourceFromBracket(value) {
  const credit = value.trim();
  if (!credit || credit.length > 110 || /^[.…\s]+$/.test(credit)) return "";
  const m = credit.match(/^(?:via\b\s*:?|source\s*:|per\b\s*:?|from\b\s*:?)\s*(.+)$/i);
  if (m) return m[1].trim();
  if (namedOutlets.has(credit.toLowerCase()) ||
      (/^[A-Z\d&.! -]{2,18}$/.test(credit) && !/^(?:LAUGHS?|SIC|PAUSE|VIDEO|PHOTO|IMAGE|MUSIC)$/i.test(credit))) return credit;
  return "";
}

/** Returns [text without the credit, outlet name or ""]. */
export function splitSource(text) {
  let t = (text || "").trim().replace(/(?:\s+https?:\/\/t\.co\/[\w-]+\s*)+$/i, "").trimEnd();
  t = t.replace(/(?:[ \t\r\n]+#\w+)+$/, "").trimEnd();
  const m = t.match(/(?:\(([^()\n]{1,120})\)|\[([^\[\]\n]{1,120})\])\s*[.!]?\s*$/);
  if (m) {
    const outlet = sourceFromBracket(m[1] ?? m[2]);
    if (outlet) return [t.slice(0, m.index).trimEnd(), outlet];
  }
  return [(text || "").trim(), ""];
}

/** What the Instagram caption panel keeps for one reel. */
export function newCaptionState() {
  return { edited: false, caption: "", source: null, show: null, removed: [], extra: [] };  // source null: the post's own credit
}

/** Everything the panel shows, worked out from the reel's caption box words. */
export function captionView(st, headline, remembering = false) {
  const show = st.show == null ? deriveShow(headline) : st.show.trim();
  const opts = { remembering, show };
  const auto = captionFromHeadline(splitSource(headline)[0], opts);
  const caption = st.edited ? st.caption : auto;
  const autoTags = hashtagsFor(`${headline}\n${caption}`, opts);
  const isDefault = (t) => defaultHashtags.includes(t.toLowerCase());
  const own = st.extra.filter((t) => !autoTags.some((a) => a.toLowerCase() === t.toLowerCase()));
  const all = [...autoTags.filter((t) => !isDefault(t)), ...own, ...autoTags.filter(isDefault)];
  const active = all.filter((t) => !st.removed.includes(t.toLowerCase()));
  const source = st.source == null ? splitSource(headline)[1] : st.source;
  return { caption, all, active, source, show, final: fullCaption(caption, active, source) };
}

export function toggleTag(st, tag) {
  const k = tag.toLowerCase();
  st.removed = st.removed.includes(k) ? st.removed.filter((r) => r !== k) : [...st.removed, k];
}

export function addTag(st, typed, headline, remembering = false) {
  const tag = cleanHashtag(typed);
  if (!tag) return "";
  st.removed = st.removed.filter((r) => r !== tag.toLowerCase());
  if (!captionView(st, headline, remembering).all.some((e) => e.toLowerCase() === tag.toLowerCase())) st.extra.push(tag);
  return tag;
}
