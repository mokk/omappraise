import Quickshell
import Quickshell.Wayland
import QtQuick
import QtQuick.Layouts
import qs.Commons
import qs.Commons as Commons
import "lib/Appraise.js" as A

// The price check panel: a layer-shell surface on the overlay layer, so it
// draws above the game without being a window that takes focus. It takes the
// keyboard only when clicked.
//
// Until you press inside it, it closes once the pointer leaves, or after a few
// seconds when the pointer never arrives, so the game is never left covered.
// A press pins it, since refining the search can shrink it out from under the
// cursor; from then on only a press outside closes it. A layer surface never
// sees a press outside itself (and keyboard focus follows the mouse, so losing
// it means nothing), so the surface always covers the screen and its input
// mask decides what it catches: just the card at first, so the game gets every
// other click and hover, and the whole screen once pinned, so a press beside
// the card closes it. Changing the mask, unlike the surface's size, doesn't
// remap it, so pinning doesn't flicker.
PanelWindow {
  id: window

  required property var host
  required property var strings

  readonly property int panelWidth: Math.round(Style.space(460))
  readonly property int edge: Style.gapsOut + Style.spacing.lg

  visible: host.opened
  screen: host.targetScreen
  color: "transparent"
  exclusionMode: ExclusionMode.Ignore
  WlrLayershell.layer: WlrLayer.Overlay
  WlrLayershell.namespace: "omappraise"
  WlrLayershell.keyboardFocus: WlrKeyboardFocus.OnDemand
  anchors { top: true; left: true; right: true; bottom: true }
  mask: pinned ? null : cardRegion

  Region { id: cardRegion; item: card }

  // The cursor starts a little inside the card's top-left corner, kept on
  // screen. Pinned, the card stays put while it shrinks.
  readonly property int cardLeft: Math.max(edge, Math.min(host.anchorPoint.x - host.monitorRect.x - Style.space(28), host.monitorRect.width - panelWidth - edge))
  readonly property int cardTop: Math.max(edge, Math.min(host.anchorPoint.y - host.monitorRect.y - Style.space(28), host.monitorRect.height - card.implicitHeight - edge))
  property int pinnedLeft: 0
  property int pinnedTop: 0

  function pin() {
    if (pinned) return
    pinnedLeft = cardLeft
    pinnedTop = cardTop
    pinned = true
    closeTimer.stop()
  }

  readonly property color ink: Commons.Color.popups.text
  readonly property color muted: Commons.Color.muted
  readonly property color accent: Commons.Color.accent
  readonly property color raised: Util.alpha(Commons.Color.popups.text, 0.06)
  readonly property string family: Style.font.menuFamily

  function rarityColor(rarity) {
    switch (rarity) {
    case "Normal": return "#c8c8c8"
    case "Magic": return "#8888ff"
    case "Rare": return "#ffff77"
    case "Unique": return "#d2783a"
    case "Gem": return "#1ba29b"
    case "Currency": return "#c9b98f"
    case "Divination Card": return "#7fc8ff"
    default: return ink
    }
  }

  // Chaos up to one divine, divines above it, as traders quote them.
  function priceText(chaos) {
    if (chaos < 0) return ""
    if (host.divine > 0 && chaos >= host.divine)
      return strings.t("price.divine").arg(Commons.I18n.formatNumber(chaos / host.divine, 1))
    return strings.t("price.chaos").arg(Commons.I18n.formatNumber(chaos, chaos < 10 ? 1 : 0))
  }

  function amountText(row) {
    var number = Commons.I18n.formatNumber(row.amount, row.amount % 1 === 0 ? 0 : 1)
    if (row.currency === "chaos") return strings.t("price.chaos").arg(number)
    if (row.currency === "divine") return strings.t("price.divine").arg(number)
    return number + " × " + row.currencyName
  }

  function age(indexed) {
    var minutes = Math.floor((Date.now() - Date.parse(indexed)) / 60000)
    if (!isFinite(minutes)) return ""
    if (minutes < 1) return strings.t("age.now")
    if (minutes < 60) return strings.tn("age.minutes", minutes).arg(minutes)
    if (minutes < 48 * 60) return strings.tn("age.hours", Math.floor(minutes / 60)).arg(Math.floor(minutes / 60))
    return strings.tn("age.days", Math.floor(minutes / 1440)).arg(Math.floor(minutes / 1440))
  }

  function kindLabel(kind) {
    var known = ["pseudo", "implicit", "crafted", "fractured", "enchant"]
    return known.indexOf(kind) >= 0 ? strings.t("kind." + kind) : kind
  }

  onVisibleChanged: {
    hovered = false
    everHovered = false
    pinned = false
    helpVisible = false
    if (visible) closeTimer.restart()
  }

  property bool hovered: false
  property bool everHovered: false
  property bool helpVisible: false
  property bool pinned: false

  Timer {
    id: closeTimer
    interval: window.everHovered ? 450 : 5000
    onTriggered: if (!window.hovered && !window.pinned) window.host.dismiss()
  }

  // Pinned, the surface covers the screen and a press beside the card closes it.
  MouseArea {
    anchors.fill: parent
    enabled: window.pinned
    acceptedButtons: Qt.AllButtons
    onPressed: window.host.dismiss()
  }

  Rectangle {
    id: card
    x: window.pinned ? window.pinnedLeft : window.cardLeft
    y: window.pinned ? window.pinnedTop : window.cardTop
    width: window.panelWidth
    implicitHeight: content.implicitHeight + Style.spacing.panelPadding * 2
    color: Commons.Color.popups.background
    radius: Style.cornerRadius
    border.width: Math.max(1, Style.normalBorderWidth)
    border.color: Commons.Color.popups.border
    focus: true

    opacity: window.visible ? 1 : 0
    scale: window.visible ? 1 : 0.97
    transformOrigin: Item.TopLeft
    Behavior on opacity { NumberAnimation { duration: Style.duration(180); easing.type: Easing.OutCubic } }
    Behavior on scale { NumberAnimation { duration: Style.duration(180); easing.type: Easing.Bezier; easing.bezierCurve: Style.easeOut } }

    LayoutMirroring.enabled: Commons.I18n.rightToLeft
    LayoutMirroring.childrenInherit: true

    // A press on the card's own background stays on the card, rather than
    // falling through to the pinned catcher behind it and closing the panel.
    MouseArea { anchors.fill: parent; acceptedButtons: Qt.AllButtons }

    HoverHandler {
      onHoveredChanged: {
        window.hovered = hovered
        if (hovered) {
          window.everHovered = true
          closeTimer.stop()
        } else if (!window.pinned) {
          closeTimer.restart()
        }
      }
    }

    Keys.onPressed: function(event) {
      if (event.key === Qt.Key_Escape || event.key === Qt.Key_Q) window.host.dismiss()
      else if (event.key === Qt.Key_Space) window.host.search()
      else if (event.key === Qt.Key_O) window.host.openTrade()
      else if (event.text === "?") window.helpVisible = !window.helpVisible
      else return
      event.accepted = true
    }
    // Sees every press inside the card, also those a row or button takes.
    PointHandler {
      onActiveChanged: {
        if (!active) return
        window.pin()
        card.forceActiveFocus()
      }
    }

    ColumnLayout {
      id: content
      anchors { left: parent.left; right: parent.right; top: parent.top; margins: Style.spacing.panelPadding }
      spacing: Style.spacing.xl

      // The item.
      ColumnLayout {
        Layout.fillWidth: true
        spacing: Style.spacing.xxs
        visible: window.host.item !== null

        RowLayout {
          Layout.fillWidth: true
          Text {
            Layout.fillWidth: true
            textFormat: Text.PlainText
            text: window.host.item ? ((window.host.item.stackSize > 1 ? window.host.item.stackSize + " × " : "") + (window.host.item.name || window.host.item.baseType)) : ""
            color: window.rarityColor(window.host.item ? window.host.item.rarity : "")
            font.family: window.family
            font.pixelSize: Style.font.heading
            font.bold: true
            elide: Text.ElideRight
          }
          Text {
            textFormat: Text.PlainText
            text: window.host.signedIn ? window.strings.t("header.signedIn").arg(window.host.league) : window.host.league
            color: window.muted
            font.family: window.family
            font.pixelSize: Style.font.caption
          }
        }
        Text {
          Layout.fillWidth: true
          textFormat: Text.PlainText
          text: {
            var item = window.host.item
            if (!item) return ""
            var parts = []
            if (item.name) parts.push(item.baseType)
            if (item.itemLevel > 0) parts.push(window.strings.t("item.level").arg(item.itemLevel))
            if (item.corrupted) parts.push(window.strings.t("item.corrupted"))
            return parts.join("  ·  ")
          }
          visible: text !== ""
          color: window.muted
          font.family: window.family
          font.pixelSize: Style.font.bodySmall
          elide: Text.ElideRight
        }
      }

      // poe.ninja's price.
      Rectangle {
        Layout.fillWidth: true
        visible: window.host.quick.found === true
        implicitHeight: ninjaRow.implicitHeight + Style.spacing.lg * 2
        color: window.raised
        radius: Math.min(4, Style.cornerRadius)
        RowLayout {
          id: ninjaRow
          anchors { fill: parent; margins: Style.spacing.lg }
          Text {
            textFormat: Text.PlainText
            text: window.host.quick.from ? window.strings.t("ninja.from") : window.strings.t("ninja.label")
            color: window.muted
            font.family: window.family
            font.pixelSize: Style.font.bodySmall
          }
          Item { Layout.fillWidth: true }
          Text {
            textFormat: Text.PlainText
            text: window.host.quick.found ? window.priceText(window.host.quick.chaos) : ""
            color: window.ink
            font.family: window.family
            font.pixelSize: Style.font.heading
            font.bold: true
          }
          Text {
            visible: window.host.item !== null && window.host.item.stackSize > 1
            textFormat: Text.PlainText
            text: visible ? window.strings.t("ninja.stack").arg(window.priceText(window.host.quick.chaos * window.host.item.stackSize)) : ""
            color: window.muted
            font.family: window.family
            font.pixelSize: Style.font.bodySmall
          }
        }
      }

      // Stats the search can use; click one to switch it on or off.
      ColumnLayout {
        Layout.fillWidth: true
        spacing: 1
        visible: window.host.filters.length > 0

        Repeater {
          model: window.host.filters
          delegate: Rectangle {
            id: row
            required property var modelData
            required property int index
            readonly property bool matched: modelData.id !== ""
            Layout.fillWidth: true
            implicitHeight: rowLayout.implicitHeight + Style.spacing.sm * 2
            radius: Math.min(4, Style.cornerRadius)
            color: rowHover.hovered && matched ? window.raised : "transparent"

            HoverHandler { id: rowHover; cursorShape: row.matched ? Qt.PointingHandCursor : Qt.ArrowCursor }
            TapHandler { onTapped: window.host.toggleFilter(row.index) }

            RowLayout {
              id: rowLayout
              anchors { left: parent.left; right: parent.right; verticalCenter: parent.verticalCenter; leftMargin: Style.spacing.md; rightMargin: Style.spacing.md }
              spacing: Style.spacing.lg

              Rectangle {
                implicitWidth: Style.space(12)
                implicitHeight: Style.space(12)
                radius: Math.min(3, Style.cornerRadius)
                color: row.modelData.enabled ? window.accent : "transparent"
                border.width: 1.5
                border.color: row.modelData.enabled ? window.accent : window.muted
                opacity: row.matched ? 1 : 0
              }
              Text {
                Layout.fillWidth: true
                textFormat: Text.PlainText
                text: row.modelData.line
                color: !row.matched ? Util.alpha(window.muted, 0.6) : row.modelData.enabled ? window.ink : window.muted
                font.family: window.family
                font.pixelSize: Style.font.subtitle
                font.italic: row.modelData.kind === "pseudo"
                wrapMode: Text.Wrap
              }
              Text {
                visible: row.modelData.kind !== "explicit"
                textFormat: Text.PlainText
                text: window.kindLabel(row.modelData.kind)
                color: window.muted
                font.family: window.family
                font.pixelSize: Style.font.caption
              }
              Text {
                visible: row.modelData.enabled && row.modelData.hasValue && row.modelData.value > 0
                textFormat: Text.PlainText
                text: visible ? "≥ " + Commons.I18n.formatNumber(A.minimumFor(row.modelData.value), A.minimumFor(row.modelData.value) % 1 === 0 ? 0 : 1) : ""
                color: window.accent
                font.family: window.family
                font.pixelSize: Style.font.bodySmall
              }
            }
          }
        }
      }

      // A sign-in that stopped working, so searches fell back to the
      // signed-out limits.
      Text {
        Layout.fillWidth: true
        visible: window.host.signInProblem !== ""
        textFormat: Text.PlainText
        text: window.host.signInProblem
        color: Commons.Color.urgent
        font.family: window.family
        font.pixelSize: Style.font.bodySmall
        wrapMode: Text.Wrap
      }

      // Progress and problems.
      Text {
        Layout.fillWidth: true
        visible: text !== ""
        textFormat: Text.PlainText
        text: window.host.message !== "" ? window.host.message
          : window.host.status === "copying" ? window.strings.t("status.copying")
          : window.host.status === "searching" ? window.strings.t("status.searching")
          : ""
        color: window.host.status === "error" ? Commons.Color.urgent : window.muted
        font.family: window.family
        font.pixelSize: Style.font.subtitle
        wrapMode: Text.Wrap
      }

      // The cheapest listings.
      ColumnLayout {
        Layout.fillWidth: true
        spacing: 0
        visible: window.host.listings.length > 0
        Repeater {
          model: window.host.listings
          delegate: RowLayout {
            required property var modelData
            Layout.fillWidth: true
            Layout.topMargin: Style.spacing.xs
            Layout.bottomMargin: Style.spacing.xs
            spacing: Style.spacing.xl
            Text {
              Layout.preferredWidth: Style.space(150)
              textFormat: Text.PlainText
              text: window.amountText(modelData)
              color: window.ink
              font.family: window.family
              font.pixelSize: Style.font.title
              font.bold: true
              elide: Text.ElideRight
            }
            Text {
              Layout.preferredWidth: Style.space(70)
              textFormat: Text.PlainText
              text: modelData.currency !== "chaos" && modelData.chaos >= 0 ? "≈ " + window.priceText(modelData.chaos) : ""
              color: window.muted
              font.family: window.family
              font.pixelSize: Style.font.bodySmall
            }
            Text {
              Layout.fillWidth: true
              textFormat: Text.PlainText
              text: window.age(modelData.indexed)
              color: window.muted
              font.family: window.family
              font.pixelSize: Style.font.bodySmall
              horizontalAlignment: Text.AlignRight
            }
          }
        }
      }

      // How many are listed, and what you can do next.
      RowLayout {
        Layout.fillWidth: true
        visible: window.host.item !== null
        spacing: Style.spacing.lg
        Text {
          Layout.fillWidth: true
          textFormat: Text.PlainText
          text: window.host.queryId !== "" ? window.strings.tn("search.listed", window.host.total).arg(Commons.I18n.formatNumber(window.host.total, 0)) : ""
          color: window.muted
          font.family: window.family
          font.pixelSize: Style.font.bodySmall
        }
        FooterButton {
          label: window.strings.t("action.search")
          enabled: window.host.status !== "searching"
          onActivated: window.host.search()
        }
        FooterButton {
          label: window.strings.t("action.trade")
          enabled: window.host.item !== null && window.host.league !== ""
          onActivated: window.host.openTrade()
        }
      }

      // Shortcuts, behind ?.
      GridLayout {
        Layout.fillWidth: true
        visible: window.helpVisible
        columns: 2
        columnSpacing: Style.spacing.xxxl
        rowSpacing: Style.spacing.xs
        Repeater {
          model: ["Ctrl+D", "help.clickKey", "help.spaceKey", "O", "Esc", "?"]
          delegate: Text {
            required property var modelData
            required property int index
            Layout.row: index
            Layout.column: 0
            textFormat: Text.PlainText
            text: modelData.indexOf("help.") === 0 ? window.strings.t(modelData) : modelData
            color: window.accent
            font.family: window.family
            font.pixelSize: Style.font.bodySmall
          }
        }
        Repeater {
          model: ["help.check", "help.click", "help.search", "help.trade", "help.close", "help.help"]
          delegate: Text {
            required property var modelData
            required property int index
            Layout.row: index
            Layout.column: 1
            Layout.fillWidth: true
            textFormat: Text.PlainText
            text: window.strings.t(modelData)
            color: window.muted
            font.family: window.family
            font.pixelSize: Style.font.bodySmall
            wrapMode: Text.Wrap
          }
        }
      }
    }
  }
}
