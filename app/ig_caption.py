"""
Instagram caption and hashtag engine, the same one Instagram Studio (aduseii/crop,
src/lib/instagram-caption.ts) uses. No AI service: the caption follows the reel's
caption box until you edit it, and hashtags come from show titles, names, networks and
the kind of story. Sitcom Crave house rules: no em dashes, no emojis, ends with
punctuation, never #SitcomCrave.

Finished caption: caption, blank line, (via Source), blank line, hashtags.
Keep this file, web/js/igcaption.js and ios/ReelMaker/IGCaption.swift in step.
"""

import re
import unicodedata

DEFAULT_HASHTAGS = ["#sitcom", "#comedy", "#comedytelevision"]
MAX_HASHTAGS = 10
MIN_HASHTAGS = 5
FILLER_HASHTAGS = ["#tvshows", "#television", "#sitcoms"]
BANNED_HASHTAGS = {"#sitcomcrave", "#sitcomcraveig"}

NETWORKS = [
    (r"\bNBC\b", "#NBC"), (r"\bABC\b", "#ABC"), (r"\bCBS\b", "#CBS"), (r"\bFOX\b|\bFox\b(?! News)", "#FOX"),
    (r"(?i)\bNetflix\b", "#Netflix"), (r"(?i)\bHulu\b", "#Hulu"), (r"(?i)\bHBO Max\b", "#HBOMax"), (r"\bHBO\b(?! Max)", "#HBO"),
    (r"\bMax\b", "#Max"), (r"\bPeacock\b", "#Peacock"), (r"(?i)\bParamount\+|\bParamount Plus\b", "#ParamountPlus"),
    (r"(?i)\bApple TV\+?", "#AppleTV"), (r"(?i)\bPrime Video\b|\bAmazon\b", "#PrimeVideo"),
    (r"(?i)\bDisney\+|\bDisney Plus\b", "#DisneyPlus"),
    (r"(?i)\bComedy Central\b", "#ComedyCentral"), (r"\bFXX?\b", "#FX"), (r"(?i)\bAdult Swim\b", "#AdultSwim"),
    (r"\bBET\b", "#BET"), (r"(?i)\bNickelodeon\b|\bNick at Nite\b", "#Nickelodeon"), (r"\bTBS\b", "#TBS"),
    (r"\bThe CW\b|\bCW\b", "#TheCW"),
]

TOPICS = [
    (r"(?i)\brenew(s|ed|al)?\b", "#Renewed"),
    (r"(?i)\bcancel(s|led|ed|lation)?\b|\baxed\b", "#Cancelled"),
    (r"(?i)\btrailer\b|\bteaser\b", "#Trailer"),
    (r"(?i)\bpremiere(s|d)?\b", "#Premiere"),
    (r"(?i)\breunion\b|\breunite(s|d)?\b", "#Reunion"),
    (r"(?i)\breboot\b|\brevival\b", "#Reboot"),
    (r"(?i)\banniversary\b", "#Anniversary"),
    (r"(?i)\bbirthday\b", "#HappyBirthday"),
    (r"(?i)\bpasse[sd] away\b|\bdies\b|\bdied\b|\bdeath\b|\bremembering\b|\brest in peace\b", "#RIP"),
    (r"(?i)\bEmmys?\b", "#Emmys"), (r"(?i)\bGolden Globes?\b", "#GoldenGlobes"), (r"(?i)\bSAG Awards?\b", "#SAGAwards"),
    (r"(?i)\bcast(s|ing)?\b|\bjoins\b", "#Casting"),
    (r"(?i)\bfirst look\b", "#FirstLook"),
    (r"(?i)\bthrowback\b", "#Throwback"),
    (r"\bbehind the scenes\b|\bBTS\b", "#BehindTheScenes"),
]

# Capitalised words that start a name-like run but are not names.
NOT_NAMES = set("""A An The And Or But Of In On At To For With From By As After Before During Season Episode Series
Part Live New Old Star Stars Cast Creator Showrunner Actor Actress Comedian Exclusive Breaking Watch Video Photos Photo
January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday
Today Tonight Tomorrow Yesterday Christmas Halloween Thanksgiving Easter Award Awards Emmy Emmys Golden Globe Globes Oscar Oscars
Remembering Happy Birthday Netflix Hulu Peacock Paramount Apple Prime Video Disney Comedy Central Adult Swim Nickelodeon HBO Max
NBC ABC CBS FOX FX TBS BET CW Instagram Twitter TikTok YouTube Hollywood Reporter Variety Deadline TVLine Getty Images Studio Studios
Kids Choice Night Show Late Saturday Hall Fame Walk Theatre Theater Hotel Gala Festival""".split())

_EMOJI = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\u2300-\u23FF\u3030\u303D\u3297\u3299\u00A9\u00AE\u203C"
                    "\u2049\u2122\u2139\u2194-\u2199\u21A9\u21AA\u24C2\u25AA-\u25FE\u2934\u2935]\uFE0F?|[\uFE0F\u200D\U0001F3FB-\U0001F3FF]")


def tagify(text):
    t = unicodedata.normalize("NFKD", text)
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    t = t.replace("&", " and ")
    t = re.sub(r"['’`.]", "", t)
    words = [w for w in re.split(r"[^A-Za-z0-9]+", t) if w]
    if not words:
        return ""
    tag = "".join(w if re.fullmatch(r"[A-Z0-9]+", w) and len(w) <= 4 else w[0].upper() + w[1:] for w in words)
    return f"#{tag}" if 1 < len(tag) <= 40 and not tag.isdigit() else ""


_TITLE = re.compile(r"""(?:^|(?<=[\s(“"]))['‘]([^'’]{2,60}?)['’](?=[\s.,:;!?)”"]|'s\b|’s\b|$)|["“]([^"”]{2,60})["”]""")


def find_titles(text):
    """Show titles written in quotes: 'The Office', ‘Hacks’ or "Abbott Elementary"."""
    out = []
    for m in _TITLE.finditer(text):
        title = (m.group(1) or m.group(2) or "").strip()
        if title and re.match(r"[A-Z0-9]", title[0]):
            out.append(title)
    return out


_WORD = r"[A-Z][a-zA-Z]*(?:['’-][A-Za-z]+)*\.?"
_NAME_RUN = re.compile(rf"\b({_WORD}(?:\s+{_WORD}){{1,2}})\b")


def find_names(text):
    """Runs of two or three capitalised words outside quoted titles, e.g. "Mindy Kaling"."""
    rest = text
    for title in find_titles(text):
        rest = rest.replace(title, " | ")
    out = []
    for m in _NAME_RUN.finditer(rest):
        parts = [re.sub(r"['’]s$", "", p.rstrip(".")) for p in m.group(1).split()]
        while parts and parts[0] in NOT_NAMES:
            parts.pop(0)
        while parts and parts[-1] in NOT_NAMES:
            parts.pop()
        if len(parts) >= 2 and not any(p in NOT_NAMES for p in parts):
            out.append(" ".join(parts))
    return out


def derive_show(text):
    """The show a post is about: the first title written in quotes, or "" (then type it in Show)."""
    titles = find_titles(split_source(text or "")[0])
    return titles[0] if titles else ""


def quote_show(text, show):
    """House style puts show titles in single quotes: "The Office" -> 'The Office', wherever it is
    written without quotes, in the show's own spelling."""
    show = (show or "").strip().strip("'‘’\"“”")
    if not show:
        return text
    pattern = re.compile(rf"(?<![\w'‘\"“]){re.escape(show)}(?![\w'’\"”])", re.I)
    return pattern.sub(lambda m: f"'{show}'", text)


def caption_from_headline(headline, remembering=False, show=""):
    """House-style caption: tidy spacing, no em dashes, no emojis, the show in quotes, ends with punctuation."""
    t = re.sub(r"\s*\n+\s*", " ", headline or "")
    t = re.sub(r"\s*[—–]\s*", ", ", t)
    t = _EMOJI.sub("", t)
    t = re.sub(r"\s{2,}", " ", t)
    t = re.sub(r"\s+([,.:;!?])", r"\1", t).strip()
    if not t:
        return ""
    t = quote_show(t, show)
    if remembering and not re.match(r"(?i)remembering\b", t):
        t = f"Remembering {t}"
    # A closing quote only ends the sentence when punctuation sits inside it: ...on 'Abbott Elementary'.
    if not re.search(r"[.!?:][\"”'’)]*$", t):
        t += "."
    return t


def hashtags_for(text, remembering=False, show=""):
    """5 to 10 hashtags: the show, other titles, names, networks and story type first, then the three defaults."""
    found = []

    def add(tag):
        if not tag or tag.lower() in BANNED_HASHTAGS:
            return
        if any(e.lower() == tag.lower() for e in found):
            return
        found.append(tag)

    if (show or "").strip():
        add(tagify(show))
        text = quote_show(text, show)      # so its words aren't read as a person's name
    for title in find_titles(text):
        add(tagify(title))
    for name in find_names(text):
        add(tagify(name))
    for pattern, tag in NETWORKS:
        if re.search(pattern, text):
            add(tag)
    if remembering:
        add("#RIP")
    for pattern, tag in TOPICS:
        if re.search(pattern, text):
            add(tag)
    defaults = [d for d in DEFAULT_HASHTAGS if not any(e.lower() == d for e in found)]
    specific = [t for t in found if t.lower() not in DEFAULT_HASHTAGS][:MAX_HASHTAGS - len(defaults)]
    tags = specific + defaults
    for filler in FILLER_HASHTAGS:
        if len(tags) < MIN_HASHTAGS and filler not in tags:
            tags.insert(len(tags) - len(defaults), filler)
    return tags


def clean_hashtag(text):
    """Normalise a typed hashtag: "the office" -> "#TheOffice"."""
    raw = re.sub(r"^#+", "", (text or "").strip())
    if not raw:
        return ""
    if re.fullmatch(r"[A-Za-z0-9_]+", raw):
        return "" if f"#{raw.lower()}" in BANNED_HASHTAGS else f"#{raw}"
    tag = tagify(raw)
    return "" if tag.lower() in BANNED_HASHTAGS else tag


def source_line(source):
    """"Variety" -> "(via Variety)"; an already bracketed credit is kept as typed."""
    t = (source or "").strip()
    if not t:
        return ""
    return t if re.fullmatch(r"\(.*\)", t) else f"(via {re.sub(r'(?i)^via\s+', '', t)})"


def full_caption(caption, hashtags, source=""):
    """Caption, then the (via Source) credit, then hashtags, each separated by a blank line."""
    return "\n\n".join(p for p in [(caption or "").strip(), source_line(source), " ".join(hashtags)] if p)


# ---------------------------------------------------------------- source credit in the post text
NAMED_OUTLETS = {
    "deadline", "variety", "people", "elle", "vogue", "vulture", "e! news",
    "the hollywood reporter", "entertainment weekly", "rolling stone", "the wrap",
    "thewrap", "the new york times", "the guardian", "vanity fair", "instagram",
    "youtube", "tiktok", "netflix", "abc news", "bbc news", "access hollywood",
}
_TRAILING_LINKS = re.compile(r"(?:\s+https?://t\.co/[\w-]+\s*)+$", re.I)
_TRAILING_TAGS = re.compile(r"(?:[ \t\r\n]+#\w+)+$")
_BRACKET = re.compile(r"(?:\(([^()\n]{1,120})\)|\[([^\[\]\n]{1,120})\])\s*[.!]?\s*$")


def _source_from_bracket(value):
    credit = value.strip()
    if not credit or len(credit) > 110 or re.fullmatch(r"[.…\s]+", credit):
        return ""
    m = re.match(r"(?i)^(?:via\b\s*:?|source\s*:|per\b\s*:?|from\b\s*:?)\s*(.+)$", credit)
    if m:
        return m.group(1).strip()
    if credit.lower() in NAMED_OUTLETS or (re.fullmatch(r"[A-Z\d&.! -]{2,18}", credit) and not
                                            re.fullmatch(r"(?i)LAUGHS?|SIC|PAUSE|VIDEO|PHOTO|IMAGE|MUSIC", credit)):
        return credit
    return ""


def split_source(text):
    """A post's own credit at the end, "(via Variety)" or "[Deadline]", as the Studio reads it.
    Returns (text without the credit, outlet name or "")."""
    t = _TRAILING_LINKS.sub("", (text or "").strip()).rstrip()
    t = _TRAILING_TAGS.sub("", t).rstrip()
    m = _BRACKET.search(t)
    if m:
        outlet = _source_from_bracket(m.group(1) or m.group(2))
        if outlet:
            return t[:m.start()].rstrip(), outlet
    return (text or "").strip(), ""


class CaptionState:
    """Everything the Instagram caption panel keeps for one reel, shared by the app and headless export."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.edited = False
        self.caption = ""
        self.source = None     # None: use the post's own credit, if it has one
        self.show = None       # None: the show named in quotes in the caption box, if any
        self.removed = []      # lower-case tags left out
        self.extra = []        # tags you typed

    def show_for(self, headline):
        """What you typed (even nothing), otherwise the show found in the caption box."""
        return derive_show(headline) if self.show is None else self.show.strip()

    def auto_caption(self, headline, remembering=False):
        return caption_from_headline(split_source(headline)[0], remembering, self.show_for(headline))

    def caption_text(self, headline, remembering=False):
        return self.caption if self.edited else self.auto_caption(headline, remembering)

    def all_tags(self, headline, remembering=False):
        """Found tags, then your own, then the three defaults (they always close the list)."""
        auto = hashtags_for(f"{headline}\n{self.caption_text(headline, remembering)}", remembering,
                            self.show_for(headline))
        is_default = lambda t: t.lower() in DEFAULT_HASHTAGS  # noqa: E731
        own = [t for t in self.extra if not any(a.lower() == t.lower() for a in auto)]
        return [t for t in auto if not is_default(t)] + own + [t for t in auto if is_default(t)]

    def active_tags(self, headline, remembering=False):
        return [t for t in self.all_tags(headline, remembering) if t.lower() not in self.removed]

    def source_for(self, headline):
        """What you typed (even nothing), otherwise the post's own credit."""
        return split_source(headline)[1] if self.source is None else self.source

    def final(self, headline, remembering=False):
        return full_caption(self.caption_text(headline, remembering), self.active_tags(headline, remembering),
                            self.source_for(headline))

    def toggle(self, tag):
        k = tag.lower()
        if k in self.removed:
            self.removed.remove(k)
        else:
            self.removed.append(k)

    def add(self, typed, headline, remembering=False):
        tag = clean_hashtag(typed)
        if not tag:
            return ""
        self.removed = [r for r in self.removed if r != tag.lower()]
        if not any(e.lower() == tag.lower() for e in self.all_tags(headline, remembering)):
            self.extra.append(tag)
        return tag

    def to_dict(self):
        return {"edited": self.edited, "caption": self.caption, "source": self.source, "show": self.show,
                "removed": list(self.removed), "extra": list(self.extra)}

    def load(self, d):
        self.reset()
        if isinstance(d, dict):
            self.edited = d.get("edited") is True
            self.caption = str(d.get("caption") or "")
            self.source = None if d.get("source") is None else str(d.get("source"))
            self.show = None if d.get("show") is None else str(d.get("show"))
            self.removed = [str(x) for x in d.get("removed") or []]
            self.extra = [str(x) for x in d.get("extra") or []]
