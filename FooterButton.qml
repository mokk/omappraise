import QtQuick
import qs.Commons
import qs.Commons as Commons

// A flat text button for the panel's footer.
Rectangle {
  id: button

  property string label: ""
  signal activated()

  implicitWidth: text.implicitWidth + Style.spacing.controlPaddingX * 2
  implicitHeight: Style.spacing.controlHeight
  radius: Math.min(4, Style.cornerRadius)
  color: !enabled ? "transparent" : tap.pressed ? Style.pressedFill : hover.hovered ? Style.hoverFill : "transparent"
  opacity: enabled ? 1 : 0.4

  Text {
    id: text
    anchors.centerIn: parent
    textFormat: Text.PlainText
    text: button.label
    color: Commons.Color.popups.text
    font.family: Style.font.menuFamily
    font.pixelSize: Style.font.body
    font.bold: true
  }
  HoverHandler { id: hover; cursorShape: Qt.PointingHandCursor }
  TapHandler { id: tap; enabled: button.enabled; onTapped: button.activated() }
}
