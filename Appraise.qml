import Quickshell
import Quickshell.Io
import Quickshell.Wayland
import QtQuick
import qs.Commons
import qs.Commons as Commons
import "lib/Appraise.js" as A

// omappraise: Path of Exile price checks. Ctrl+D in the game summons this
// overlay with the payload "check"; it copies the hovered item, prices it on
// poe.ninja and the trade site, and shows a panel under the cursor that the
// game keeps the keyboard behind and that closes when the pointer leaves.
Item {
  id: root

  property var shell: null
  property var manifest: null
  readonly property string pluginId: (manifest && manifest.id) || "io.github.mokk.omappraise"
  readonly property string pluginDir: String(Qt.resolvedUrl(".")).replace(/^file:\/\//, "").replace(/\/+$/, "")
  readonly property string cacheDir: Quickshell.env("HOME") + "/.cache/omappraise"
  readonly property string userAgent: "omappraise/1.0 (Omarchy plugin)"
  readonly property string tradeApi: "https://www.pathofexile.com/api/trade/"
  readonly property string ninjaApi: "https://poe.ninja/poe1/api/economy/"

  property bool opened: false

  // What the panel shows.
  property string status: "idle"   // idle, copying, searching, done, error
  property string message: ""
  property var item: null
  property var quick: ({ found: false })
  property var filters: []
  property var listings: []
  property int total: 0
  property string queryId: ""

  // What prices it.
  property string league: ""
  property string tradeStatus: "available"   // From config.json; see A.buildQuery.
  property var statIds: null
  property var ninja: ({})
  property real divine: 0
  property var currencyChaos: ({})
  property var currencyNames: ({})
  property real ninjaLoaded: 0
  property string pendingText: ""
  property string sessionId: ""
  property bool signedIn: false
  property string signInProblem: ""
  property var blockedUntil: ({})   // By the trade site's rate-limit policy.

  // Where the panel goes: the cursor and its monitor, in Hyprland's layout.
  property var targetScreen: null
  property point anchorPoint: Qt.point(0, 0)
  property rect monitorRect: Qt.rect(0, 0, 0, 0)

  Commons.Translations { id: strings; directory: Qt.resolvedUrl("i18n") }

  // ---- Shell entry points ----------------------------------------------------

  function open(payload) {
    var text = String(payload || "")
    if (text === "" || text === "check") {
      check()
      return
    }
    // `omarchy-shell shell summon <id> '{"text": "..."}'` shows the price
    // check for item text, for trying it without the game.
    try {
      var request = JSON.parse(text)
      if (request && request.text) showText(String(request.text))
    } catch (e) {
      check()
    }
  }

  function close() { root.opened = false }

  function dismiss() {
    root.opened = false
    if (root.shell && typeof root.shell.hide === "function") root.shell.hide(root.pluginId)
  }

  // `omarchy-shell shell call <id> reloadSession ""`, after omappraise-login.
  function reloadSession() {
    root.sessionId = ""
    root.signedIn = false
    root.signInProblem = ""
    run(["secret-tool", "lookup", "service", "omappraise", "key", "poesessid"], "", function(output) {
      var value = String(output || "").trim()
      if (!A.looksLikeSession(value)) return
      root.sessionId = value
      verifySession()
    })
    return "ok"
  }

  // The Ctrl+D bind is never written from here: changing the user's Hyprland
  // config takes their say-so, by running bin/omappraise-binds themselves.
  Component.onCompleted: {
    reloadSession()
    loadLeague()
    loadStats()
    loadCurrencyNames()
  }

  // ---- Processes and HTTP ----------------------------------------------------

  Component {
    id: processComponent
    Process {
      id: process
      property var done: null
      property string input: ""
      stdinEnabled: true
      stdout: StdioCollector {
        onStreamFinished: {
          var callback = process.done
          var output = text
          process.done = null
          if (callback) callback(output)
          process.destroy()
        }
      }
      onStarted: {
        if (input !== "") write(input)
        stdinEnabled = false
      }
    }
  }

  // Runs a command and hands its stdout to `done`. Arguments are a list, so
  // nothing from the network or the clipboard ever passes through a shell.
  function run(command, input, done) {
    var process = processComponent.createObject(root, { command: command, input: input || "", done: done })
    process.running = true
  }

  // An HTTP request through curl, which unlike QML's XMLHttpRequest may set
  // User-Agent and Cookie. The session cookie goes to curl on stdin, so it
  // never shows in the process list, and only to the trade site itself.
  function http(method, url, body, done) {
    var command = ["curl", "-sS", "-i", "--max-time", "20", "--compressed", "-A", root.userAgent]
    var input = ""
    if (root.sessionId !== "" && url.indexOf("https://www.pathofexile.com/") === 0) {
      command.push("-K", "-")
      input = 'header = "Cookie: POESESSID=' + root.sessionId + '"\n'
    }
    if (method === "POST") command.push("-X", "POST", "-H", "Content-Type: application/json", "--data-binary", body)
    command.push(url)
    run(command, input, function(output) { done(A.splitResponse(output)) })
  }

  // A file kept in ~/.cache/omappraise for `hours`, downloaded when older.
  // A failed download falls back to the old copy.
  function cachedDownload(name, url, hours, done) {
    var script = 'mkdir -p "$1"; f="$1/$2"; '
      + 'if [ -z "$(find "$f" -mmin -"$4" 2>/dev/null)" ]; then '
      + 'curl -sS --max-time 30 --compressed -A "$5" -o "$f.part" "$3" && mv "$f.part" "$f"; rm -f "$f.part"; fi; '
      + 'cat "$f" 2>/dev/null'
    run(["sh", "-c", script, "sh", root.cacheDir, name, url, String(hours * 60), root.userAgent], "", done)
  }

  // ---- Loading prices --------------------------------------------------------

  function loadLeague() {
    run(["sh", "-c", 'cat "$1" 2>/dev/null', "sh", Quickshell.env("HOME") + "/.config/omappraise/config.json"], "", function(config) {
      var chosen = ""
      try {
        var settings = JSON.parse(config)
        chosen = String(settings.league || "")
        root.tradeStatus = A.statusOrDefault(String(settings.status || ""))
      } catch (e) {}
      if (chosen !== "") {
        root.league = chosen
        loadNinja()
        return
      }
      cachedDownload("leagues.json", root.tradeApi + "data/leagues", 6, function(json) {
        root.league = A.pickLeague(json)
        if (root.league === "") {
          root.message = strings.t("error.league")
          retryLater(loadLeague)
          return
        }
        loadNinja()
        priceWhenReady()
      })
    })
  }

  function loadStats() {
    cachedDownload("stats.json", root.tradeApi + "data/stats", 24, function(json) {
      var ids = null
      try { ids = A.indexStats(json) } catch (e) {}
      if (!ids || Object.keys(ids).length === 0) {
        retryLater(loadStats)
        return
      }
      root.statIds = ids
      priceWhenReady()
    })
  }

  function loadCurrencyNames() {
    cachedDownload("static.json", root.tradeApi + "data/static", 24, function(json) {
      var names = {}
      try {
        var groups = JSON.parse(json).result || []
        for (var g = 0; g < groups.length; g++)
          for (var e = 0; e < (groups[g].entries || []).length; e++)
            names[groups[g].entries[e].id] = groups[g].entries[e].text
      } catch (e) {}
      root.currencyNames = names
    })
  }

  // poe.ninja keeps exchange-traded items (currency, cards, essences) and
  // stash-listed ones (uniques, gems) behind two endpoints.
  readonly property var exchangeTypes: ["Currency", "Fragment", "DivinationCard", "Essence", "Fossil", "Oil", "Omen", "Tattoo", "Resonator", "DeliriumOrb", "Artifact", "Scarab"]
  readonly property var stashTypes: ["UniqueWeapon", "UniqueArmour", "UniqueAccessory", "UniqueFlask", "UniqueJewel", "UniqueMap", "UniqueTincture", "UniqueRelic", "SkillGem", "Incubator", "Invitation", "Memory", "Beast", "Vial", "Map"]

  function loadNinja() {
    if (root.league === "") return
    root.ninjaLoaded = Date.now()
    var league = encodeURIComponent(root.league)
    function fetch(path, type) {
      http("GET", root.ninjaApi + path + "?league=" + league + "&type=" + type, "", function(response) {
        if (response.status !== 200) return
        var lines = A.indexNinja(response.body, {})
        var next = {}
        for (var name in root.ninja) next[name] = root.ninja[name]
        for (var added in lines) next[added] = lines[added]
        root.ninja = next
        if (type === "Currency") {
          var chaos = {}
          for (var currency in lines) chaos[currency] = lines[currency][0].chaos
          root.currencyChaos = chaos
          root.divine = chaos["Divine Orb"] || 0
        }
      })
    }
    for (var i = 0; i < exchangeTypes.length; i++) fetch("exchange/current/overview", exchangeTypes[i])
    for (var j = 0; j < stashTypes.length; j++) fetch("stash/current/item/overview", stashTypes[j])
  }

  Timer { id: retryTimer; interval: 30000; property var action: null; onTriggered: if (action) action() }
  function retryLater(action) {
    retryTimer.action = action
    retryTimer.restart()
  }

  // A session that has expired (logging out of the website ends it) would
  // otherwise search as signed out without saying so.
  function verifySession() {
    http("GET", "https://www.pathofexile.com/api/profile", "", function(response) {
      var name = ""
      try { name = String(JSON.parse(response.body).name || "") } catch (e) {}
      if (response.status === 200 && name !== "") {
        root.signedIn = true
        root.signInProblem = ""
      } else if (response.status === 401 || response.status === 403) {
        root.sessionId = ""
        root.signedIn = false
        root.signInProblem = strings.t("signin.expired")
      }
    })
  }

  // ---- The price check -------------------------------------------------------

  function resetItem() {
    root.item = null
    root.quick = { found: false }
    root.filters = []
    root.listings = []
    root.total = 0
    root.queryId = ""
    root.message = ""
  }

  function check() {
    resetItem()
    root.status = "copying"
    placeAtCursor(function() {
      root.opened = true
      run([root.pluginDir + "/bin/omappraise-copy"], "", function(text) {
        if (String(text).indexOf("Item Class:") !== 0) {
          root.status = "error"
          root.message = strings.t("error.nothingCopied")
          return
        }
        checkText(text)
      })
    })
  }

  function showText(text) {
    placeAtCursor(function() {
      root.opened = true
      checkText(text)
    })
  }

  function checkText(text) {
    resetItem()
    var parsed = A.parseItem(text)
    if (!parsed.valid) {
      root.status = "error"
      root.message = strings.t("error.notAnItem")
      return
    }
    root.item = parsed
    if (root.statIds === null || root.league === "") {
      root.pendingText = text
      root.status = "copying"
      root.message = strings.t("status.loading")
      return
    }
    priceItem()
  }

  function priceWhenReady() {
    if (root.pendingText === "" || root.statIds === null || root.league === "") return
    var text = root.pendingText
    root.pendingText = ""
    checkText(text)
  }

  function priceItem() {
    if (Date.now() - root.ninjaLoaded > 30 * 60 * 1000) loadNinja()
    root.quick = A.quickPrice(root.ninja, root.item, root.divine)
    root.filters = A.filtersFor(root.item, root.statIds)
    // Currency and cards trade in bulk, where poe.ninja's price beats the
    // first few listings, so they don't spend a search.
    if ((root.item.rarity === "Currency" || root.item.rarity === "Divination Card") && root.quick.found) {
      root.status = "done"
      return
    }
    search()
  }

  function toggleFilter(index) {
    if (index < 0 || index >= root.filters.length || !root.filters[index].id) return
    var next = root.filters.slice()
    var changed = Object.assign({}, next[index])
    changed.enabled = !changed.enabled
    next[index] = changed
    root.filters = next
  }

  function waitMessage(policy) {
    var seconds = Math.ceil(((root.blockedUntil[policy] || 0) - Date.now()) / 1000)
    return seconds > 0 ? strings.t("error.rateLimited").arg(seconds) : ""
  }

  function noteRateLimits(response) {
    var policy = response.headers["x-rate-limit-policy"]
    var wait = A.secondsToWait(response.headers)
    if (!policy || wait <= 0) return
    var next = Object.assign({}, root.blockedUntil)
    next[policy] = Math.max(next[policy] || 0, Date.now() + wait * 1000)
    root.blockedUntil = next
  }

  function search() {
    if (!root.item || root.statIds === null || root.league === "") return
    var wait = waitMessage("trade-search-request-limit")
    if (wait !== "") {
      root.status = "error"
      root.message = wait
      return
    }
    root.listings = []
    root.queryId = ""
    root.message = ""
    root.status = "searching"
    var body = JSON.stringify(A.buildQuery(root.item, root.filters, root.tradeStatus))
    http("POST", root.tradeApi + "search/" + encodeURIComponent(root.league), body, function(response) {
      noteRateLimits(response)
      var result = null
      try { result = JSON.parse(response.body) } catch (e) {}
      if (response.status === 429) {
        root.status = "error"
        root.message = waitMessage("trade-search-request-limit") || strings.t("error.rateLimitedNow")
        return
      }
      if (response.status !== 200 || !result) {
        var detail = result && result.error ? String(result.error.message || "") : ""
        root.status = "error"
        root.message = strings.t("error.searchFailed").arg(detail || (response.status ? "HTTP " + response.status : strings.t("error.offline")))
        return
      }
      root.queryId = String(result.id || "")
      root.total = result.total || 0
      var ids = (result.result || []).slice(0, 10)
      if (ids.length === 0) {
        root.status = "done"
        root.message = strings.t("search.none")
        return
      }
      fetchListings(ids)
    })
  }

  function fetchListings(ids) {
    var wait = waitMessage("trade-fetch-request-limit")
    if (wait !== "") {
      root.status = "error"
      root.message = wait
      return
    }
    http("GET", root.tradeApi + "fetch/" + ids.join(",") + "?query=" + root.queryId, "", function(response) {
      noteRateLimits(response)
      var results = []
      try { results = JSON.parse(response.body).result || [] } catch (e) {}
      var rows = []
      for (var i = 0; i < results.length; i++) {
        var listing = results[i] && results[i].listing
        if (!listing || !listing.price) continue
        var currency = String(listing.price.currency || "")
        var amount = Number(listing.price.amount) || 0
        var each = currency === "chaos" ? 1 : (root.currencyChaos[root.currencyNames[currency]] || -1)
        rows.push({
          amount: amount,
          currency: currency,
          currencyName: String(root.currencyNames[currency] || currency),
          chaos: each < 0 ? -1 : each * amount,
          indexed: String(listing.indexed || "")
        })
      }
      root.listings = rows
      root.status = "done"
    })
  }

  // Opens the trade site on the panel's current stats, ticked and unticked
  // alike, rather than on the last search, which may predate a change.
  function openTrade() {
    if (!root.item || root.league === "") return
    Quickshell.execDetached(["xdg-open", A.tradeUrl(root.league, A.buildQuery(root.item, root.filters, root.tradeStatus))])
  }

  // ---- Placement ---------------------------------------------------------------

  // Asks Hyprland where the cursor is, then opens on that monitor with the
  // cursor just inside the panel's corner, so it's hovered from the start.
  function placeAtCursor(then) {
    run(["sh", "-c", 'printf "{\\"cursor\\":"; hyprctl -j cursorpos; printf ",\\"monitors\\":"; hyprctl -j monitors; printf "}"'], "", function(output) {
      var info = null
      try { info = JSON.parse(output) } catch (e) {}
      var monitors = (info && info.monitors) || []
      var cursor = (info && info.cursor) || null
      var chosen = null
      for (var i = 0; i < monitors.length; i++) {
        var m = monitors[i]
        var rect = logicalRect(m)
        var inside = cursor && cursor.x >= rect.x && cursor.x < rect.x + rect.width && cursor.y >= rect.y && cursor.y < rect.y + rect.height
        if (inside || (!cursor && m.focused)) { chosen = m; break }
      }
      if (!chosen && monitors.length > 0) chosen = monitors[0]
      if (chosen) {
        root.monitorRect = logicalRect(chosen)
        for (var s = 0; s < Quickshell.screens.length; s++)
          if (Quickshell.screens[s].name === chosen.name) root.targetScreen = Quickshell.screens[s]
      }
      root.anchorPoint = cursor ? Qt.point(cursor.x, cursor.y)
        : Qt.point(root.monitorRect.x + root.monitorRect.width / 2, root.monitorRect.y + root.monitorRect.height / 3)
      then()
    })
  }

  function logicalRect(monitor) {
    var scale = monitor.scale || 1
    var width = monitor.width, height = monitor.height
    if ((monitor.transform || 0) % 2 === 1) { var swap = width; width = height; height = swap }
    return Qt.rect(monitor.x, monitor.y, Math.round(width / scale), Math.round(height / scale))
  }

  // ---- The panel ---------------------------------------------------------------

  PricePanel {
    host: root
    strings: strings
  }
}
