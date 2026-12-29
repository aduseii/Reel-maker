import Foundation

/// Instagram caption and hashtag engine, the same one Instagram Studio (aduseii/crop,
/// src/lib/instagram-caption.ts) uses. No AI service: the caption follows the reel's caption box
/// until you edit it, and hashtags come from show titles, names, networks and the kind of story.
/// House rules: no em dashes, no emojis, ends with punctuation, never #SitcomCrave.
/// Keep this file, app/ig_caption.py and web/js/igcaption.js in step.
enum IGCaption {
    static let defaultHashtags = ["#sitcom", "#comedy", "#comedytelevision"]
    static let maxHashtags = 10
    static let minHashtags = 5
    static let fillerHashtags = ["#tvshows", "#television", "#sitcoms"]
    static let bannedHashtags: Set<String> = ["#sitcomcrave", "#sitcomcraveig"]

    // MARK: regex helpers (NSRegularExpression uses ICU, close to the JavaScript originals)
    private static var cache: [String: NSRegularExpression] = [:]
    private static func rx(_ pattern: String, _ opts: NSRegularExpression.Options = []) -> NSRegularExpression {
        let key = "\(opts.rawValue)|\(pattern)"
        if let r = cache[key] { return r }
        // patterns are fixed, so this never fails; if one ever did, it matches nothing rather than crashing
        let r = (try? NSRegularExpression(pattern: pattern, options: opts)) ?? (try! NSRegularExpression(pattern: "(?!)"))
        cache[key] = r
        return r
    }
    private static func test(_ s: String, _ pattern: String, _ opts: NSRegularExpression.Options = []) -> Bool {
        rx(pattern, opts).firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }
    private static func replace(_ s: String, _ pattern: String, _ with: String, _ opts: NSRegularExpression.Options = []) -> String {
        rx(pattern, opts).stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: with)
    }
    private static func groups(_ s: String, _ pattern: String) -> [[String?]] {
        rx(pattern).matches(in: s, range: NSRange(s.startIndex..., in: s)).map { m in
            (0..<m.numberOfRanges).map { i in Range(m.range(at: i), in: s).map { String(s[$0]) } }
        }
    }

    static let networks: [(String, NSRegularExpression.Options, String)] = [
        (#"\bNBC\b"#, [], "#NBC"), (#"\bABC\b"#, [], "#ABC"), (#"\bCBS\b"#, [], "#CBS"), (#"\bFOX\b|\bFox\b(?! News)"#, [], "#FOX"),
        (#"\bNetflix\b"#, .caseInsensitive, "#Netflix"), (#"\bHulu\b"#, .caseInsensitive, "#Hulu"),
        (#"\bHBO Max\b"#, .caseInsensitive, "#HBOMax"), (#"\bHBO\b(?! Max)"#, [], "#HBO"),
        (#"\bMax\b"#, [], "#Max"), (#"\bPeacock\b"#, [], "#Peacock"),
        (#"\bParamount\+|\bParamount Plus\b"#, .caseInsensitive, "#ParamountPlus"),
        (#"\bApple TV\+?"#, .caseInsensitive, "#AppleTV"), (#"\bPrime Video\b|\bAmazon\b"#, .caseInsensitive, "#PrimeVideo"),
        (#"\bDisney\+|\bDisney Plus\b"#, .caseInsensitive, "#DisneyPlus"),
        (#"\bComedy Central\b"#, .caseInsensitive, "#ComedyCentral"), (#"\bFXX?\b"#, [], "#FX"),
        (#"\bAdult Swim\b"#, .caseInsensitive, "#AdultSwim"), (#"\bBET\b"#, [], "#BET"),
        (#"\bNickelodeon\b|\bNick at Nite\b"#, .caseInsensitive, "#Nickelodeon"), (#"\bTBS\b"#, [], "#TBS"),
        (#"\bThe CW\b|\bCW\b"#, [], "#TheCW"),
    ]

    static let topics: [(String, NSRegularExpression.Options, String)] = [
        (#"\brenew(s|ed|al)?\b"#, .caseInsensitive, "#Renewed"),
        (#"\bcancel(s|led|ed|lation)?\b|\baxed\b"#, .caseInsensitive, "#Cancelled"),
        (#"\btrailer\b|\bteaser\b"#, .caseInsensitive, "#Trailer"),
        (#"\bpremiere(s|d)?\b"#, .caseInsensitive, "#Premiere"),
        (#"\breunion\b|\breunite(s|d)?\b"#, .caseInsensitive, "#Reunion"),
        (#"\breboot\b|\brevival\b"#, .caseInsensitive, "#Reboot"),
        (#"\banniversary\b"#, .caseInsensitive, "#Anniversary"),
        (#"\bbirthday\b"#, .caseInsensitive, "#HappyBirthday"),
        (#"\bpasse[sd] away\b|\bdies\b|\bdied\b|\bdeath\b|\bremembering\b|\brest in peace\b"#, .caseInsensitive, "#RIP"),
        (#"\bEmmys?\b"#, .caseInsensitive, "#Emmys"), (#"\bGolden Globes?\b"#, .caseInsensitive, "#GoldenGlobes"),
        (#"\bSAG Awards?\b"#, .caseInsensitive, "#SAGAwards"),
        (#"\bcast(s|ing)?\b|\bjoins\b"#, .caseInsensitive, "#Casting"),
        (#"\bfirst look\b"#, .caseInsensitive, "#FirstLook"),
        (#"\bthrowback\b"#, .caseInsensitive, "#Throwback"),
        (#"\bbehind the scenes\b|\bBTS\b"#, [], "#BehindTheScenes"),
    ]

    /// Capitalised words that start a name-like run but are not names.
    static let notNames: Set<String> = Set("""
    A An The And Or But Of In On At To For With From By As After Before During Season Episode Series
    Part Live New Old Star Stars Cast Creator Showrunner Actor Actress Comedian Exclusive Breaking Watch Video Photos Photo
    January February March April May June July August September October November December Monday Tuesday Wednesday Thursday Friday Saturday Sunday
    Today Tonight Tomorrow Yesterday Christmas Halloween Thanksgiving Easter Award Awards Emmy Emmys Golden Globe Globes Oscar Oscars
    Remembering Happy Birthday Netflix Hulu Peacock Paramount Apple Prime Video Disney Comedy Central Adult Swim Nickelodeon HBO Max
    NBC ABC CBS FOX FX TBS BET CW Instagram Twitter TikTok YouTube Hollywood Reporter Variety Deadline TVLine Getty Images Studio Studios
    Kids Choice Night Show Late Saturday Hall Fame Walk Theatre Theater Hotel Gala Festival
    """.split(whereSeparator: { $0 == " " || $0 == "\n" }).map(String.init))

    static func tagify(_ text: String) -> String {
        var t = text.decomposedStringWithCompatibilityMapping
        t = replace(t, "[\\u0300-\\u036f]", "")
        t = t.replacingOccurrences(of: "&", with: " and ")
        t = replace(t, "['’`.]", "")
        let words = t.components(separatedBy: CharacterSet(charactersIn:
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789").inverted).filter { !$0.isEmpty }
        if words.isEmpty { return "" }
        let tag = words.map { w -> String in
            test(w, "^[A-Z0-9]+$") && w.count <= 4 ? w : w.prefix(1).uppercased() + w.dropFirst()
        }.joined()
        return tag.count > 1 && tag.count <= 40 && !test(tag, "^\\d+$") ? "#\(tag)" : ""
    }

    /// Show titles written in quotes: 'The Office', ‘Hacks’ or "Abbott Elementary".
    static func findTitles(_ text: String) -> [String] {
        let pattern = #"(?:^|[\s(“"])['‘]([^'’]{2,60}?)['’](?=[\s.,:;!?)”"]|'s\b|’s\b|$)|["“]([^"”]{2,60})["”]"#
        return groups(text, pattern).compactMap { g in
            let title = (g[1] ?? g[2] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard let first = title.first, test(String(first), "[A-Z0-9]") else { return nil }
            return title
        }
    }

    /// Runs of two or three capitalised words outside quoted titles, e.g. "Mindy Kaling".
    static func findNames(_ text: String) -> [String] {
        var rest = text
        for title in findTitles(text) { rest = rest.replacingOccurrences(of: title, with: " | ") }
        let word = #"[A-Z][a-zA-Z]*(?:['’-][A-Za-z]+)*\.?"#
        return groups(rest, "\\b(\(word)(?:\\s+\(word)){1,2})\\b").compactMap { g in
            var parts = (g[1] ?? "").split(whereSeparator: { $0.isWhitespace }).map { p -> String in
                var s = String(p)
                if s.hasSuffix(".") { s.removeLast() }
                return replace(s, "['’]s$", "")
            }
            while let f = parts.first, notNames.contains(f) { parts.removeFirst() }
            while let l = parts.last, notNames.contains(l) { parts.removeLast() }
            return parts.count >= 2 && parts.allSatisfy({ !notNames.contains($0) }) ? parts.joined(separator: " ") : nil
        }
    }

    /// The show a post is about: the first title written in quotes, or "" (then type it in Show).
    static func deriveShow(_ text: String) -> String {
        findTitles(splitSource(text).0).first ?? ""
    }

    /// House style puts show titles in single quotes, wherever it is written without quotes, in the show's own spelling.
    static func quoteShow(_ text: String, _ show: String) -> String {
        let name = show.trimmingCharacters(in: CharacterSet(charactersIn: " \t\n'‘’\"“”"))
        if name.isEmpty { return text }
        let pattern = #"(?<![\w'‘"“])"# + NSRegularExpression.escapedPattern(for: name) + #"(?![\w'’"”])"#
        let template = NSRegularExpression.escapedTemplate(for: "'\(name)'")
        return replace(text, pattern, template, .caseInsensitive)
    }

    /// House-style caption: tidy spacing, no em dashes, no emojis, the show in quotes, ends with punctuation.
    static func captionFromHeadline(_ headline: String, remembering: Bool = false, show: String = "") -> String {
        var t = replace(headline, "\\s*\\n+\\s*", " ")
        t = replace(t, "\\s*[—–]\\s*", ", ")
        t = withoutEmoji(t)
        t = replace(t, "\\s{2,}", " ")
        t = replace(t, "\\s+([,.:;!?])", "$1").trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return "" }
        t = quoteShow(t, show)
        if remembering && !test(t, "^remembering\\b", .caseInsensitive) { t = "Remembering \(t)" }
        if !test(t, "[.!?:][\"”'’)]*$") { t += "." }
        return t
    }

    /// Emoji out (the Studio's \p{Extended_Pictographic}): pictographs and the variation selector after them.
    static func withoutEmoji(_ s: String) -> String {
        var out = String.UnicodeScalarView()
        for u in s.unicodeScalars {
            if u.value > 0x7F && (u.properties.isEmoji || u.value == 0xFE0F) { continue }
            out.append(u)
        }
        return String(out)
    }

    /// 5 to 10 hashtags: show titles, names, networks and story type first, then the three defaults.
    static func hashtags(for input: String, remembering: Bool = false, show: String = "") -> [String] {
        var text = input
        var found: [String] = []
        func add(_ tag: String) {
            if tag.isEmpty || bannedHashtags.contains(tag.lowercased()) { return }
            if found.contains(where: { $0.lowercased() == tag.lowercased() }) { return }
            found.append(tag)
        }
        if !show.trimmingCharacters(in: .whitespaces).isEmpty {
            add(tagify(show))
            text = quoteShow(text, show)     // so its words aren't read as a person's name
        }
        for t in findTitles(text) { add(tagify(t)) }
        for n in findNames(text) { add(tagify(n)) }
        for (p, o, tag) in networks where test(text, p, o) { add(tag) }
        if remembering { add("#RIP") }
        for (p, o, tag) in topics where test(text, p, o) { add(tag) }
        let defaults = defaultHashtags.filter { d in !found.contains(where: { $0.lowercased() == d }) }
        let specific = Array(found.filter { !defaultHashtags.contains($0.lowercased()) }.prefix(maxHashtags - defaults.count))
        var tags = specific + defaults
        for f in fillerHashtags where tags.count < minHashtags && !tags.contains(f) { tags.insert(f, at: tags.count - defaults.count) }
        return tags
    }

    /// Normalise a typed hashtag: "the office" -> "#TheOffice".
    static func cleanHashtag(_ input: String) -> String {
        let raw = replace(input.trimmingCharacters(in: .whitespacesAndNewlines), "^#+", "")
        if raw.isEmpty { return "" }
        if test(raw, "^[A-Za-z0-9_]+$") { return bannedHashtags.contains("#\(raw.lowercased())") ? "" : "#\(raw)" }
        let tag = tagify(raw)
        return bannedHashtags.contains(tag.lowercased()) ? "" : tag
    }

    /// "Variety" -> "(via Variety)"; an already bracketed credit is kept as typed.
    static func sourceLine(_ source: String) -> String {
        let t = source.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return "" }
        return test(t, "^\\(.*\\)$") ? t : "(via \(replace(t, "^via\\s+", "", .caseInsensitive)))"
    }

    /// Caption, then the (via Source) credit, then hashtags, each separated by a blank line.
    static func fullCaption(_ caption: String, _ tags: [String], source: String = "") -> String {
        [caption.trimmingCharacters(in: .whitespacesAndNewlines), sourceLine(source), tags.joined(separator: " ")]
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    // MARK: the post's own credit at the end, "(via Variety)" or "[Deadline]", as the Studio reads it
    static let namedOutlets: Set<String> = [
        "deadline", "variety", "people", "elle", "vogue", "vulture", "e! news",
        "the hollywood reporter", "entertainment weekly", "rolling stone", "the wrap",
        "thewrap", "the new york times", "the guardian", "vanity fair", "instagram",
        "youtube", "tiktok", "netflix", "abc news", "bbc news", "access hollywood",
    ]

    private static func sourceFromBracket(_ value: String) -> String {
        let credit = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if credit.isEmpty || credit.count > 110 || test(credit, "^[.…\\s]+$") { return "" }
        if let g = groups(credit, "(?i)^(?:via\\b\\s*:?|source\\s*:|per\\b\\s*:?|from\\b\\s*:?)\\s*(.+)$").first, let o = g[1] {
            return o.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if namedOutlets.contains(credit.lowercased()) ||
            (test(credit, "^[A-Z\\d&.! -]{2,18}$") && !test(credit, "^(?:LAUGHS?|SIC|PAUSE|VIDEO|PHOTO|IMAGE|MUSIC)$", .caseInsensitive)) {
            return credit
        }
        return ""
    }

    /// (text without the credit, outlet name or "").
    static func splitSource(_ text: String) -> (String, String) {
        let whole = text.trimmingCharacters(in: .whitespacesAndNewlines)
        var t = replace(whole, "(?:\\s+https?://t\\.co/[\\w-]+\\s*)+$", "", .caseInsensitive)
        t = replace(t, "(?:[ \\t\\r\\n]+#\\w+)+$", "")
        t = t.replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression)
        let r = rx(#"(?:\(([^()\n]{1,120})\)|\[([^\[\]\n]{1,120})\])\s*[.!]?\s*$"#)
        if let m = r.firstMatch(in: t, range: NSRange(t.startIndex..., in: t)) {
            let inner = Range(m.range(at: 1), in: t) ?? Range(m.range(at: 2), in: t)
            if let inner, let start = Range(m.range, in: t)?.lowerBound {
                let outlet = sourceFromBracket(String(t[inner]))
                if !outlet.isEmpty {
                    return (String(t[..<start]).replacingOccurrences(of: "\\s+$", with: "", options: .regularExpression), outlet)
                }
            }
        }
        return (whole, "")
    }
}

/// What the Instagram caption panel keeps for one reel.
struct IGCaptionState: Equatable {
    var edited = false
    var caption = ""
    var source: String? = nil        // nil: the post's own credit, if it has one
    var show: String? = nil          // nil: the show named in quotes in the caption box, if any
    var removed: [String] = []       // lower-case tags left out
    var extra: [String] = []         // tags you typed

    struct View_ { var caption: String; var all: [String]; var active: [String]; var source: String; var show: String; var final: String }

    func view(_ headline: String, remembering: Bool = false) -> View_ {
        let split = IGCaption.splitSource(headline)
        let showName = show?.trimmingCharacters(in: .whitespacesAndNewlines) ?? IGCaption.deriveShow(headline)
        let auto = IGCaption.captionFromHeadline(split.0, remembering: remembering, show: showName)
        let cap = edited ? caption : auto
        let autoTags = IGCaption.hashtags(for: "\(headline)\n\(cap)", remembering: remembering, show: showName)
        let isDefault = { (t: String) in IGCaption.defaultHashtags.contains(t.lowercased()) }
        let own = extra.filter { t in !autoTags.contains(where: { $0.lowercased() == t.lowercased() }) }
        let all = autoTags.filter { !isDefault($0) } + own + autoTags.filter(isDefault)
        let active = all.filter { !removed.contains($0.lowercased()) }
        let src = source ?? split.1
        return View_(caption: cap, all: all, active: active, source: src, show: showName, final: IGCaption.fullCaption(cap, active, source: src))
    }

    mutating func toggle(_ tag: String) {
        let k = tag.lowercased()
        if let i = removed.firstIndex(of: k) { removed.remove(at: i) } else { removed.append(k) }
    }

    @discardableResult
    mutating func add(_ typed: String, headline: String, remembering: Bool = false) -> String {
        let tag = IGCaption.cleanHashtag(typed)
        if tag.isEmpty { return "" }
        removed.removeAll { $0 == tag.lowercased() }
        if !view(headline, remembering: remembering).all.contains(where: { $0.lowercased() == tag.lowercased() }) { extra.append(tag) }
        return tag
    }
}
