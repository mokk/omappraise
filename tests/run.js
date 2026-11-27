// node tests/run.js — checks lib/Appraise.js against copied items and a small
// slice of the trade site's stat list.
"use strict"
const assert = require("assert/strict")
const fs = require("fs")
const path = require("path")
const A = require("../lib/Appraise.js")

const item = name => fs.readFileSync(path.join(__dirname, "items", name), "utf8")

const stats = JSON.stringify({ result: [
    { id: "explicit", entries: [
        { id: "explicit.life", text: "+# to maximum Life", type: "explicit" },
        { id: "explicit.fire", text: "+#% to Fire Resistance", type: "explicit" },
        { id: "explicit.cold", text: "+#% to Cold Resistance", type: "explicit" },
        { id: "explicit.lightning", text: "+#% to Lightning Resistance", type: "explicit" },
        { id: "explicit.chaos", text: "+#% to Chaos Resistance", type: "explicit" },
        { id: "explicit.str", text: "+# to Strength", type: "explicit" },
        { id: "explicit.mana_regen", text: "#% increased Mana Regeneration Rate", type: "explicit" },
        { id: "explicit.local_phys", text: "Adds # to # Physical Damage (Local)", type: "explicit" },
        { id: "explicit.phys", text: "Adds # to # Physical Damage", type: "explicit" },
        { id: "explicit.cost", text: "#% increased Mana Cost of Skills", type: "explicit" },
        { id: "explicit.flask", text: "#% increased Flask Effect Duration", type: "explicit" },
        { id: "explicit.dot", text: "+#% to Damage over Time Multiplier", type: "explicit" },
        { id: "explicit.allocates", text: "Allocates #", type: "explicit", option: { options: [] } }
    ]},
    { id: "implicit", entries: [{ id: "implicit.fire", text: "+#% to Fire Resistance", type: "implicit" }] },
    { id: "crafted", entries: [{ id: "crafted.mana_regen", text: "#% increased Mana Regeneration Rate", type: "crafted" }] }
]})
const ids = A.indexStats(stats)

const tests = {
    "parses a rare ring"() {
        const ring = A.parseItem(item("rare-ring.txt"))
        assert.ok(ring.valid)
        assert.equal(ring.itemClass, "Rings")
        assert.equal(ring.name, "Dusk Loop")
        assert.equal(ring.baseType, "Ruby Ring")
        assert.equal(ring.itemLevel, 80)
        assert.ok(ring.corrupted)
        assert.equal(ring.lines.length, 6)
        assert.deepEqual(ring.lines[0], { text: "+29% to Fire Resistance", kind: "implicit" })
    },

    "parses the advanced copy like the plain one"() {
        const plain = A.parseItem(item("rare-ring.txt"))
        const advanced = A.parseItem(item("rare-ring-advanced.txt"))
        assert.equal(advanced.lines.length, 7)
        for (let i = 0; i < 5; i++) assert.deepEqual(advanced.lines[i], plain.lines[i])
        assert.deepEqual(advanced.lines[5], { text: "12% increased Mana Regeneration Rate", kind: "crafted" })
        assert.equal(advanced.lines[6].text, "-12% to Chaos Resistance")

        const jewel = A.parseItem(item("magic-jewel-advanced.txt"))
        assert.equal(jewel.rarity, "Magic")
        assert.equal(jewel.itemLevel, 55)
        assert.equal(jewel.lines[0].text, "6% increased Flask Effect Duration")
        assert.equal(jewel.lines[1].text, "+6% to Damage over Time Multiplier")
    },

    "parses currency stacks, gems and items without a rarity"() {
        const divine = A.parseItem(item("divine.txt"))
        assert.equal(divine.baseType, "Divine Orb")
        assert.equal(divine.stackSize, 3)

        const gem = A.parseItem(item("gem.txt"))
        assert.equal(gem.baseType, "Vaal Grace")
        assert.equal(gem.gemLevel, 20)
        assert.equal(gem.quality, 20)
        assert.ok(gem.corrupted)

        const viscera = A.parseItem("Item Class: Viscera\nLesser Noble's Head\n--------\nHead\n")
        assert.ok(viscera.valid)
        assert.equal(viscera.baseType, "Lesser Noble's Head")

        const base = A.parseItem("Item Class: Rings\nRarity: Normal\nSuperior Ruby Ring\n--------\nItem Level: 84\n")
        assert.equal(base.baseType, "Ruby Ring")
    },

    "rejects text that isn't an item"() {
        assert.ok(!A.parseItem("hello").valid)
        assert.ok(!A.parseItem("").valid)
        assert.ok(!A.parseItem(null).valid)
    },

    "matches stats by template"() {
        assert.equal(A.templateOf("Adds 10 to 20 Physical Damage").text, "Adds # to # Physical Damage")
        const life = A.matchStat(ids, "+52 to maximum Life", "explicit", false)
        assert.equal(life.id, "explicit.life")
        assert.equal(life.value, 52)
        const local = A.matchStat(ids, "Adds 10 to 20 Physical Damage", "explicit", true)
        assert.equal(local.id, "explicit.local_phys")
        assert.equal(local.value, 15)
        assert.equal(A.matchStat(ids, "Adds 10 to 20 Physical Damage", "explicit", false).id, "explicit.phys")
        const chaos = A.matchStat(ids, "-12% to Chaos Resistance", "explicit", false)
        assert.equal(chaos.id, "explicit.chaos")
        assert.equal(chaos.value, -12)
        assert.equal(A.matchStat(ids, "8% reduced Mana Cost of Skills", "explicit", false).value, -8)
        assert.ok(!A.matchStat(ids, "Something no trade stat says", "explicit", false).matched)
        assert.ok(!("explicit\nAllocates #" in ids))
    },

    "totals resistances and life on rares"() {
        const filters = A.filtersFor(A.parseItem(item("rare-ring-advanced.txt")), ids)
        assert.equal(filters[0].id, "pseudo.pseudo_total_life")
        assert.equal(filters[0].value, 64)  // 52 life + 24 strength / 2
        assert.equal(filters[1].id, "pseudo.pseudo_total_elemental_resistance")
        assert.equal(filters[1].value, 98)  // 29 + 38 + 31, implicit included
        for (const f of filters) {
            if (["explicit.life", "explicit.str", "explicit.cold"].includes(f.id) || f.kind === "implicit" || f.kind === "crafted")
                assert.ok(!f.enabled, f.line + " should start off")
        }
        // The chaos drawback is listed but not searched for.
        assert.ok(filters.some(f => f.line === "-12% to Chaos Resistance" && !f.enabled))
    },

    "leaves instructions and gem text out of the stats"() {
        const jewel = A.filtersFor(A.parseItem(item("magic-jewel-advanced.txt")), ids)
        assert.ok(jewel.every(f => !/\.$/.test(f.line)))
        assert.ok(jewel.every(f => f.enabled))
        assert.deepEqual(A.filtersFor(A.parseItem(item("gem.txt")), ids), [])
    },

    "builds a rare search by category"() {
        const ring = A.parseItem(item("rare-ring.txt"))
        const query = A.buildQuery(ring, A.filtersFor(ring, ids)).query
        assert.equal(query.filters.type_filters.filters.category.option, "accessory.ring")
        assert.ok(!("type" in query))
        // All matched stats are listed; only the ticked ones are active.
        const stats = query.stats[0].filters
        assert.equal(stats.length, 8)
        assert.equal(stats.filter(s => !s.disabled).length, 3)
        assert.deepEqual(stats[0], { id: "pseudo.pseudo_total_life", disabled: false, value: { min: 57.6 } })
        assert.ok(stats.some(s => s.id === "explicit.str" && s.disabled))
    },

    "takes instant buyouts and in-person trades unless told otherwise"() {
        const ring = A.parseItem(item("rare-ring.txt"))
        assert.equal(A.buildQuery(ring, []).query.status.option, "available")
        assert.equal(A.buildQuery(ring, [], "securable").query.status.option, "securable")
        assert.equal(A.buildQuery(ring, [], "nonsense").query.status.option, "available")
    },

    "links the trade site to the panel's stats"() {
        const ring = A.parseItem(item("rare-ring.txt"))
        const filters = A.filtersFor(ring, ids)
        const before = A.tradeUrl("Hardcore Covens", A.buildQuery(ring, filters))
        assert.ok(before.startsWith("https://www.pathofexile.com/trade/search/Hardcore%20Covens?q="))
        const parsed = JSON.parse(decodeURIComponent(before.split("?q=")[1]))
        assert.deepEqual(parsed, A.buildQuery(ring, filters))

        // Ticking a stat in the panel ticks it in the link.
        const strength = filters.findIndex(f => f.id === "explicit.str")
        filters[strength] = Object.assign({}, filters[strength], { enabled: true })
        const after = JSON.parse(decodeURIComponent(A.tradeUrl("Covens", A.buildQuery(ring, filters)).split("?q=")[1]))
        assert.equal(after.query.stats[0].filters.find(s => s.id === "explicit.str").disabled, false)
    },

    "builds unique and gem searches"() {
        const belt = A.buildQuery(A.parseItem(item("unique-belt.txt")), []).query
        assert.equal(belt.name, "Headhunter")
        assert.equal(belt.type, "Leather Belt")
        assert.equal(belt.filters.misc_filters.filters.corrupted.option, "false")

        const gem = A.buildQuery(A.parseItem(item("gem.txt")), []).query
        assert.equal(gem.type, "Vaal Grace")
        assert.deepEqual(gem.filters.misc_filters.filters, { gem_level: { min: 20 } })
    },

    "picks the league"() {
        assert.equal(A.pickLeague('{"result":[{"id":"Covens","realm":"xbox"},{"id":"Covens","realm":"pc"}]}'), "Covens")
        assert.equal(A.pickLeague("{}"), "")
        assert.equal(A.pickLeague("not json"), "")
    },

    "reads both poe.ninja formats"() {
        const ninja = {}
        A.indexNinja('{"items":[{"id":"divine","name":"Divine Orb"}],"lines":[{"id":"divine","primaryValue":143.7}]}', ninja)
        A.indexNinja(JSON.stringify({ lines: [
            { name: "Headhunter", chaosValue: 31614 },
            { name: "Tabula Rasa", chaosValue: 40, links: 6 },
            { name: "Tabula Rasa", chaosValue: 8 },
            { name: "Vaal Grace", chaosValue: 99, gemLevel: 20, gemQuality: 20, corrupted: true },
            { name: "Vaal Grace", chaosValue: 5, gemLevel: 1, corrupted: true }
        ]}), ninja)
        assert.equal(ninja["Divine Orb"][0].chaos, 143.7)
        const belt = A.quickPrice(ninja, A.parseItem(item("unique-belt.txt")), 143.7)
        assert.equal(belt.chaos, 31614)
        assert.ok(Math.abs(belt.divine - 220) < 0.1)
        assert.equal(A.quickPrice(ninja, A.parseItem(item("gem.txt")), 143.7).chaos, 99)
        assert.ok(!A.quickPrice(ninja, A.parseItem(item("rare-ring.txt")), 143.7).found)
        assert.deepEqual(A.indexNinja("not json", {}), {})
    },

    "splits curl output and waits out the tightest rate limit"() {
        const response = A.splitResponse("HTTP/2 200\r\nX-Rate-Limit-Rules: Ip\r\nX-Rate-Limit-Ip: 5:10:60\r\nX-Rate-Limit-Ip-State: 1:10:0\r\n\r\n{\"id\":\"x\"}")
        assert.equal(response.status, 200)
        assert.equal(response.body, '{"id":"x"}')
        assert.equal(A.secondsToWait(response.headers), 0)

        assert.equal(A.secondsToWait({
            "x-rate-limit-rules": "Account,Ip",
            "x-rate-limit-account": "3:5:60", "x-rate-limit-account-state": "3:5:0",
            "x-rate-limit-ip": "8:10:60,15:60:120", "x-rate-limit-ip-state": "3:10:0,3:60:0"
        }), 5)
        assert.equal(A.secondsToWait({
            "x-rate-limit-rules": "Ip", "x-rate-limit-ip": "5:10:60", "x-rate-limit-ip-state": "6:10:57", "retry-after": "60"
        }), 60)
    },

    "checks the session cookie's shape"() {
        assert.ok(A.looksLikeSession("0123456789abcdef0123456789ABCDEF"))
        assert.ok(!A.looksLikeSession("POESESSID=0123456789abcdef0123456789abcdef"))
        assert.ok(!A.looksLikeSession(""))
    },

    "keeps every translation complete and well-formed"() {
        const dir = path.join(__dirname, "..", "i18n")
        const english = JSON.parse(fs.readFileSync(path.join(dir, "en.json"), "utf8"))
        for (const file of fs.readdirSync(dir)) {
            const strings = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"))
            for (const key of Object.keys(strings)) assert.ok(key in english, `${file}: ${key} isn't in en.json`)
        }
    }
}

let failed = 0
for (const [name, test] of Object.entries(tests)) {
    try {
        test()
        console.log("ok   " + name)
    } catch (error) {
        failed++
        console.log("FAIL " + name + "\n     " + error.message)
    }
}
console.log(failed ? `${failed} failed` : `${Object.keys(tests).length} passed`)
process.exit(failed ? 1 : 0)
