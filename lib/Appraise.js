// The parts of a price check that need no shell, display or network: reading
// the item the game copies, matching its lines to trade stats, building the
// trade search, and reading poe.ninja and the trade site's rate limits.
// Plain functions, so tests/run.js can load this file in node as well.

// ---- Item text --------------------------------------------------------------

var FLAGS = ["Corrupted", "Mirrored", "Unidentified", "Split"]
var TAG = /\s*\((implicit|crafted|fractured|enchant|scourge|crucible)\)$/
var RANGE = /\((-?\d+(?:\.\d+)?)-(-?\d+(?:\.\d+)?)\)/g
var PROPERTY = /^[A-Z][A-Za-z' ]{1,40}: /

function leadingNumber(text) {
    var match = /(\d[\d,.\s]*)/.exec(text || "")
    return match ? parseInt(match[1].replace(/[,.\s]/g, ""), 10) || 0 : 0
}

function afterColon(line) {
    var index = line.indexOf(":")
    return index < 0 ? "" : line.slice(index + 1).trim()
}

// Parses what the game puts on the clipboard for Ctrl+C over an item, in the
// plain form or the advanced one (Ctrl+Alt+C, or advanced mod descriptions
// switched on), which adds "{ Prefix Modifier ... }" headers and roll ranges.
function parseItem(raw) {
    var item = {
        valid: false, itemClass: "", rarity: "", name: "", baseType: "",
        itemLevel: 0, quality: 0, gemLevel: 0, mapTier: 0, stackSize: 1,
        corrupted: false, mirrored: false, unidentified: false, lines: []
    }
    var sections = [[]]
    var rows = String(raw || "").replace(/\r\n/g, "\n").split("\n")
    for (var r = 0; r < rows.length; r++) {
        var row = rows[r].trim()
        if (row === "--------") sections.push([])
        else if (row !== "") sections[sections.length - 1].push(row)
    }

    // The header: item class, rarity (some items, Viscera for one, have
    // none), then the name and base type.
    var header = sections[0]
    if (header.length < 2 || header[0].indexOf("Item Class:") !== 0) return item
    item.itemClass = afterColon(header[0])
    var hasRarity = header[1].indexOf("Rarity:") === 0
    item.rarity = hasRarity ? afterColon(header[1]) : ""
    var names = header.slice(hasRarity ? 2 : 1)
    if (names.length === 0) return item
    if ((item.rarity === "Rare" || item.rarity === "Unique") && names.length >= 2) {
        item.name = names[0]
        item.baseType = names[1]
    } else {
        item.baseType = names[0]
    }
    if (item.rarity === "Normal") item.baseType = item.baseType.replace(/^(Superior|Synthesised) /, "")

    for (var s = 1; s < sections.length; s++) {
        var section = sections[s]
        if (section.length === 0) continue
        var first = section[0]
        if (/^(Requirements|Sockets|Note):/.test(first)) continue
        if (section.length === 1 && FLAGS.indexOf(first) >= 0) {
            if (first === "Corrupted") item.corrupted = true
            if (first === "Mirrored") item.mirrored = true
            if (first === "Unidentified") item.unidentified = true
            continue
        }

        var properties = false
        for (var p = 0; p < section.length; p++) {
            var line = section[p]
            if (line.indexOf("Item Level:") === 0) { item.itemLevel = leadingNumber(afterColon(line)); properties = true }
            else if (line.indexOf("Quality:") === 0) { item.quality = leadingNumber(afterColon(line)); properties = true }
            else if (line.indexOf("Stack Size:") === 0) { item.stackSize = Math.max(1, leadingNumber(afterColon(line).split("/")[0])); properties = true }
            else if (line.indexOf("Map Tier:") === 0) { item.mapTier = leadingNumber(afterColon(line)); properties = true }
            else if (line.indexOf("Level:") === 0 && item.rarity === "Gem") { item.gemLevel = leadingNumber(afterColon(line)); properties = true }
            else if (PROPERTY.test(line)) properties = true
        }
        if (properties) continue

        // In the advanced copy a header says what kind the lines under it are.
        var headerKind = "explicit"
        for (var l = 0; l < section.length; l++) {
            var text = section[l]
            if (text.charAt(0) === "{") {
                headerKind = text.indexOf("Implicit Modifier") >= 0 ? "implicit"
                    : text.indexOf("Crafted") >= 0 ? "crafted"
                    : text.indexOf("Enchant") >= 0 ? "enchant"
                    : text.indexOf("Fractured") >= 0 ? "fractured"
                    : "explicit"
                continue
            }
            // Reminder text, "(Chaos Resistance reduces Chaos Damage taken)".
            if (text.charAt(0) === "(" && text.charAt(text.length - 1) === ")") continue
            var kind = headerKind
            var tag = TAG.exec(text)
            if (tag) {
                kind = tag[1]
                text = text.slice(0, tag.index)
            }
            text = text.replace(RANGE, "").replace(" — Unscalable Value", "")
            item.lines.push({ text: text, kind: kind })
        }
    }
    item.valid = true
    return item
}

function title(item) { return item.name || item.baseType }
function isRareOrMagic(item) { return item.rarity === "Rare" || item.rarity === "Magic" }

// ---- Trade stats -------------------------------------------------------------

// The trade site's stat list (api/trade/data/stats) as { "kind\ntext": id }.
function indexStats(json) {
    var ids = {}
    var groups = (JSON.parse(json) || {}).result || []
    for (var g = 0; g < groups.length; g++) {
        var entries = groups[g].entries || []
        for (var e = 0; e < entries.length; e++) {
            var entry = entries[e]
            // Stats that pick an option ("Allocates #") need its id, not a number.
            if (entry.option) continue
            var key = entry.type + "\n" + entry.text
            if (!(key in ids)) ids[key] = entry.id
        }
    }
    return ids
}

function templateOf(line) {
    var values = []
    var text = String(line).replace(/\d+(?:\.\d+)?/g, function(number) {
        values.push(parseFloat(number))
        return "#"
    })
    return { text: text, values: values }
}

// Matches one item line to a trade stat. Weapons and armour prefer the
// "(Local)" variant, which is what the trade site files their own damage and
// defences under. Ranged stats search for the average.
function matchStat(ids, line, kind, preferLocal) {
    var template = templateOf(line)
    var value = 0
    for (var v = 0; v < template.values.length; v++) value += template.values[v]
    if (template.values.length) value /= template.values.length

    // "-10% to Chaos Resistance" is filed under "+#%", and "reduced" under
    // "increased", with the value negated.
    var candidates = [{ text: template.text, sign: 1 }]
    if (template.text.indexOf("-#") === 0) candidates.push({ text: "+" + template.text.slice(1), sign: -1 })
    var opposites = [["reduced", "increased"], ["less", "more"]]
    for (var o = 0; o < opposites.length; o++) {
        if (template.text.indexOf(" " + opposites[o][0] + " ") >= 0)
            candidates.push({ text: template.text.replace(" " + opposites[o][0] + " ", " " + opposites[o][1] + " "), sign: -1 })
    }

    for (var c = 0; c < candidates.length; c++) {
        var texts = preferLocal ? [candidates[c].text + " (Local)", candidates[c].text] : [candidates[c].text]
        for (var t = 0; t < texts.length; t++) {
            var id = ids[kind + "\n" + texts[t]]
            if (!id) continue
            return { matched: true, id: id, text: texts[t], value: value * candidates[c].sign, hasValue: template.values.length > 0 }
        }
    }
    return { matched: false, id: "", text: "", value: 0, hasValue: false }
}

// ---- Trade search ------------------------------------------------------------

var CATEGORIES = {
    "Rings": "accessory.ring", "Amulets": "accessory.amulet", "Belts": "accessory.belt",
    "Trinkets": "accessory.trinket", "Helmets": "armour.helmet", "Body Armours": "armour.chest",
    "Gloves": "armour.gloves", "Boots": "armour.boots", "Shields": "armour.shield",
    "Quivers": "armour.quiver", "Jewels": "jewel.base", "Abyss Jewels": "jewel.abyss",
    "Bows": "weapon.bow", "Claws": "weapon.claw", "Daggers": "weapon.basedagger",
    "Rune Daggers": "weapon.runedagger", "One Hand Axes": "weapon.oneaxe",
    "One Hand Swords": "weapon.basesword", "Thrusting One Hand Swords": "weapon.rapier",
    "One Hand Maces": "weapon.basemace", "Sceptres": "weapon.sceptre", "Staves": "weapon.basestaff",
    "Warstaves": "weapon.warstaff", "Two Hand Axes": "weapon.twoaxe", "Two Hand Maces": "weapon.twomace",
    "Two Hand Swords": "weapon.twosword", "Wands": "weapon.wand", "Fishing Rods": "weapon.rod",
    "Life Flasks": "flask", "Mana Flasks": "flask", "Hybrid Flasks": "flask", "Utility Flasks": "flask",
    "Tinctures": "tincture", "Maps": "map"
}

function categoryFor(item) {
    if (/Cluster Jewel$/.test(item.baseType)) return "jewel.cluster"
    return CATEGORIES[item.itemClass] || ""
}

function usesLocalStats(item) {
    var category = categoryFor(item)
    return category.indexOf("weapon.") === 0 || category.indexOf("armour.") === 0
}

// Search for at least 90% of a roll, so slightly worse copies count.
function minimumFor(value) {
    return Math.floor(value * 0.9 * 10) / 10
}

// How much each resistance line adds to the fire, cold, lightning, chaos totals.
var RESISTANCES = {
    "+#% to Fire Resistance": [1, 0, 0, 0],
    "+#% to Cold Resistance": [0, 1, 0, 0],
    "+#% to Lightning Resistance": [0, 0, 1, 0],
    "+#% to Chaos Resistance": [0, 0, 0, 1],
    "+#% to all Elemental Resistances": [1, 1, 1, 0],
    "+#% to Fire and Cold Resistances": [1, 1, 0, 0],
    "+#% to Fire and Lightning Resistances": [1, 0, 1, 0],
    "+#% to Cold and Lightning Resistances": [0, 1, 1, 0],
    "+#% to Fire and Chaos Resistances": [1, 0, 0, 1],
    "+#% to Cold and Chaos Resistances": [0, 1, 0, 1],
    "+#% to Lightning and Chaos Resistances": [0, 0, 1, 1]
}

function strengthFrom(text, value) {
    return text === "+# to Strength" || text === "+# to all Attributes" || text.indexOf("+# to Strength and ") === 0 ? value : 0
}

// Matches the item's lines to trade stats and switches on the ones worth
// searching: explicit and fractured mods, not crafted ones anyone can put back
// cheaply. Resistances search as one elemental total and life with strength
// as total life, like the trade site's own pseudo stats.
function filtersFor(item, ids) {
    var filters = []
    if (item.rarity === "Gem") return filters  // Its text is a description, not stats.
    var local = usesLocalStats(item)
    var searchStats = isRareOrMagic(item)
    var resist = [0, 0, 0, 0], resistanceLines = 0, resistanceRows = []
    var life = 0, strength = 0, lifeRow = -1, strengthRows = []

    for (var i = 0; i < item.lines.length; i++) {
        var line = item.lines[i]
        var match = matchStat(ids, line.text, line.kind, local)
        // Unmatched lines outside a rare's stats are flavour text, and
        // sentences ("Place into an allocated Jewel Socket.") are instructions.
        if (!match.matched && line.kind === "explicit" && !searchStats) continue
        if (!match.matched && /\.$/.test(line.text)) continue

        if (match.matched) {
            var share = RESISTANCES[match.text]
            if (share) {
                for (var k = 0; k < 4; k++) resist[k] += share[k] * match.value
                resistanceLines++
                resistanceRows.push(filters.length)
            }
            if (match.text === "+# to maximum Life") { life += match.value; lifeRow = filters.length }
            var str = strengthFrom(match.text, match.value)
            if (str > 0) { strength += str; strengthRows.push(filters.length) }
        }
        filters.push({
            line: line.text, kind: line.kind, id: match.id, value: match.value, hasValue: match.hasValue,
            enabled: searchStats && match.matched && (line.kind === "explicit" || line.kind === "fractured")
        })
    }
    if (!searchStats) return filters

    var totals = []
    function total(text, id, value) {
        totals.push({ line: text, kind: "pseudo", id: id, value: value, hasValue: true, enabled: true })
    }
    if (lifeRow >= 0 && strength > 0) {
        for (var f = 0; f < filters.length; f++)
            if (filters[f].id && / to maximum Life$/.test(filters[f].line)) filters[f].enabled = false
        for (var s = 0; s < strengthRows.length; s++) filters[strengthRows[s]].enabled = false
        var totalLife = life + Math.floor(strength / 2)
        total("+" + totalLife + " total maximum Life", "pseudo.pseudo_total_life", totalLife)
    }
    var elemental = resist[0] + resist[1] + resist[2]
    if (resistanceLines >= 2 && elemental > 0) {
        for (var r = 0; r < resistanceRows.length; r++) filters[resistanceRows[r]].enabled = false
        total("+" + elemental + "% total Elemental Resistance", "pseudo.pseudo_total_elemental_resistance", elemental)
        if (resist[3] > 0)
            total("+" + resist[3] + "% total to Chaos Resistance", "pseudo.pseudo_total_chaos_resistance", resist[3])
    }
    return totals.concat(filters)
}

// Which sellers count: the trade site's status options. The default takes
// instant buyouts and in-person trades with sellers who are online.
var STATUSES = ["available", "securable", "onlineleague", "online", "any"]

function statusOrDefault(status) {
    return STATUSES.indexOf(status) >= 0 ? status : "available"
}

// The body of a POST to api/trade/search/<league>.
function buildQuery(item, filters, status) {
    var query = { status: { option: statusOrDefault(status) } }
    var typeFilters = {}, miscFilters = {}, mapFilters = {}

    if (item.rarity === "Unique") {
        if (item.name) query.name = item.name
        query.type = item.baseType
    } else if (isRareOrMagic(item)) {
        var category = categoryFor(item)
        if (category) typeFilters.category = { option: category }
        else query.type = item.baseType
        if (item.unidentified) query.type = item.baseType
    } else {
        query.type = item.baseType
        if (item.rarity === "Normal" && item.itemLevel > 0) miscFilters.ilvl = { min: item.itemLevel }
    }

    if (item.rarity === "Gem") {
        if (item.gemLevel > 0) miscFilters.gem_level = { min: item.gemLevel }
        // Quality up to 20 is a cheap fix for the buyer; only more is worth paying for.
        if (item.quality > 20) miscFilters.quality = { min: item.quality }
    }
    // Corrupted uniques and gems can't be changed any more and sell for less.
    if ((item.rarity === "Unique" || item.rarity === "Gem") && !item.corrupted)
        miscFilters.corrupted = { option: "false" }
    if (item.mapTier > 0) mapFilters.map_tier = { min: item.mapTier, max: item.mapTier }

    var groups = {}
    if (Object.keys(typeFilters).length) groups.type_filters = { filters: typeFilters }
    if (Object.keys(miscFilters).length) groups.misc_filters = { filters: miscFilters }
    if (Object.keys(mapFilters).length) groups.map_filters = { filters: mapFilters }
    if (Object.keys(groups).length) query.filters = groups

    // Every stat the trade site knows goes in, the unticked ones switched
    // off, so the search opened on the trade site lists all of the item's
    // stats and ticking one there is the same as ticking it in the panel.
    var stats = []
    for (var i = 0; i < filters.length; i++) {
        var filter = filters[i]
        if (!filter.id) continue
        var stat = { id: filter.id, disabled: !filter.enabled }
        // A negative roll is a drawback, so any amount of it is comparable.
        if (filter.hasValue && filter.value > 0) stat.value = { min: minimumFor(filter.value) }
        stats.push(stat)
    }
    query.stats = [{ type: "and", filters: stats }]
    return { query: query, sort: { price: "asc" } }
}

// The trade site's search page for a query, with the query in the address so
// it shows exactly the panel's stats without spending a search.
function tradeUrl(league, body) {
    return "https://www.pathofexile.com/trade/search/" + encodeURIComponent(league)
        + "?q=" + encodeURIComponent(JSON.stringify(body))
}

// ---- Leagues, poe.ninja and rate limits --------------------------------------

// The trade site's first PC league, which is the current softcore league.
function pickLeague(json) {
    try {
        var leagues = JSON.parse(json).result || []
        for (var i = 0; i < leagues.length; i++)
            if ((leagues[i].realm || "pc") === "pc") return leagues[i].id
    } catch (e) {}
    return ""
}

// Adds a poe.ninja overview to `into` ({ name: [lines] }). Exchange
// overviews (currency, cards) list names under "items" and chaos values under
// "lines", joined by id; stash overviews (uniques, gems) are one list.
function indexNinja(json, into) {
    var root
    try { root = JSON.parse(json) } catch (e) { return into }
    var lines = root.lines || []
    if (root.items) {
        var names = {}
        for (var i = 0; i < root.items.length; i++) names[root.items[i].id] = root.items[i].name
        for (var j = 0; j < lines.length; j++) {
            var name = names[lines[j].id]
            if (!name) continue
            ;(into[name] = into[name] || []).push({ chaos: lines[j].primaryValue || 0, links: 0, gemLevel: 0, gemQuality: 0, corrupted: false, count: 0 })
        }
        return into
    }
    for (var k = 0; k < lines.length; k++) {
        var line = lines[k]
        ;(into[line.name] = into[line.name] || []).push({
            chaos: line.chaosValue || 0, links: line.links || 0, gemLevel: line.gemLevel || 0,
            gemQuality: line.gemQuality || 0, corrupted: !!line.corrupted, count: line.count || 0
        })
    }
    return into
}

function quickPrice(ninja, item, divine) {
    var price = { found: false, chaos: 0, divine: 0, from: false }
    if (isRareOrMagic(item) || item.rarity === "Normal") return price
    if (title(item) === "Chaos Orb") return { found: true, chaos: 1, divine: divine > 0 ? 1 / divine : 0, from: false }

    var lines = ninja[title(item)] || []
    var candidates = []
    if (item.rarity === "Gem") {
        // Gems are priced per level, quality and corruption; take the closest
        // listing that isn't better than this gem.
        var best = -1
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i]
            if (line.corrupted !== item.corrupted || line.gemLevel !== item.gemLevel || line.gemQuality > item.quality) continue
            if (line.gemQuality > best) { best = line.gemQuality; candidates = [line] }
        }
    } else {
        // Five- and six-linked uniques sell for their links.
        for (var j = 0; j < lines.length; j++) if (lines[j].links < 5) candidates.push(lines[j])
    }
    if (candidates.length === 0) return price
    var chaos = candidates[0].chaos
    for (var c = 1; c < candidates.length; c++) chaos = Math.min(chaos, candidates[c].chaos)
    return { found: true, chaos: chaos, divine: divine > 0 ? chaos / divine : 0, from: candidates.length > 1 }
}

// curl -i output, split into lower-cased headers and the body. Only the last
// response counts, so a redirect or "100 Continue" before it is skipped.
function splitResponse(output) {
    var text = String(output || "").replace(/\r\n/g, "\n")
    var headers = {}, status = 0, body = text
    while (/^HTTP\/[\d.]+ \d+/.test(body)) {
        var end = body.indexOf("\n\n")
        var head = end < 0 ? body : body.slice(0, end)
        body = end < 0 ? "" : body.slice(end + 2)
        var rows = head.split("\n")
        status = parseInt(rows[0].split(" ")[1], 10) || 0
        headers = {}
        for (var i = 1; i < rows.length; i++) {
            var colon = rows[i].indexOf(":")
            if (colon > 0) headers[rows[i].slice(0, colon).trim().toLowerCase()] = rows[i].slice(colon + 1).trim()
        }
    }
    return { status: status, headers: headers, body: body }
}

// How long to wait before the next request. "X-Rate-Limit-Rules: Account,Ip"
// names the rules; each has limits ("5:10:60" is five requests per ten
// seconds, else a minute's lockout) and their use ("X-Rate-Limit-Ip-State").
// Waiting out a full window is kinder than being locked out.
function secondsToWait(headers) {
    var wait = 0
    var rules = String(headers["x-rate-limit-rules"] || "").split(",")
    for (var r = 0; r < rules.length; r++) {
        var rule = rules[r].trim().toLowerCase()
        if (!rule) continue
        var limits = String(headers["x-rate-limit-" + rule] || "").split(",")
        var states = String(headers["x-rate-limit-" + rule + "-state"] || "").split(",")
        for (var i = 0; i < Math.min(limits.length, states.length); i++) {
            var limit = limits[i].split(":"), state = states[i].split(":")
            if (limit.length < 2 || state.length < 3) continue
            wait = Math.max(wait, parseInt(state[2], 10) || 0)
            if ((parseInt(state[0], 10) || 0) >= (parseInt(limit[0], 10) || 1)) wait = Math.max(wait, parseInt(limit[1], 10) || 0)
        }
    }
    return Math.max(wait, parseInt(headers["retry-after"], 10) || 0)
}

function looksLikeSession(value) {
    return /^[0-9a-fA-F]{32}$/.test(String(value || ""))
}

if (typeof module !== "undefined") {
    module.exports = {
        parseItem: parseItem, title: title, indexStats: indexStats, templateOf: templateOf, matchStat: matchStat,
        categoryFor: categoryFor, minimumFor: minimumFor, filtersFor: filtersFor, buildQuery: buildQuery, tradeUrl: tradeUrl, statusOrDefault: statusOrDefault,
        pickLeague: pickLeague, indexNinja: indexNinja, quickPrice: quickPrice, splitResponse: splitResponse,
        secondsToWait: secondsToWait, looksLikeSession: looksLikeSession
    }
}
