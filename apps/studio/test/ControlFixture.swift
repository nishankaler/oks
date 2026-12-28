import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(
  contentRect: NSMakeRect(50, 50, 500, 130), styleMask: [.titled], backing: .buffered, defer: false)
window.title = "OpenKey test window"
let field = NSTextField(frame: NSMakeRect(30, 87, 240, 25))
field.stringValue = "Fixture start"
let secure = NSSecureTextField(frame: NSMakeRect(30, 53, 240, 25))
secure.stringValue = "Hidden fixture text"
class Target: NSObject {
  @objc func menuTest() { window.title = "Menu completed" }
  @objc func test() { window.title = "Action completed" }
}
let target = Target()
let button = NSButton(title: "Test button", target: target, action: #selector(Target.test))
button.frame = NSMakeRect(30, 10, 180, 35)
for view in [field, secure, button] { window.contentView?.addSubview(view) }
let scroll = NSScrollView(frame: NSMakeRect(325, 5, 170, 120))
scroll.hasVerticalScroller = true
scroll.scrollerStyle = .legacy
let editor = NSTextView(frame: NSMakeRect(0, 0, 150, 1500))
editor.string = String(repeating: "Fixture line\n", count: 100)
editor.setSelectedRange(NSRange(location: 0, length: 7))
scroll.documentView = editor
window.contentView?.addSubview(scroll)
NotificationCenter.default.addObserver(
  forName: NSView.boundsDidChangeNotification, object: scroll.contentView, queue: .main
) { _ in
  if scroll.contentView.bounds.minY > 150 { window.title = "Scrolled text" }
}
scroll.contentView.postsBoundsChangedNotifications = true
// Expose the temporary app's own window to Accessibility after AppKit has launched.
let menu = NSMenu()
let edit = NSMenu()
edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
let editItem = NSMenuItem()
menu.addItem(editItem)
editItem.submenu = edit
let toolsItem = NSMenuItem(title: "Tools", action: nil, keyEquivalent: "")
let toolsMenu = NSMenu(title: "Tools")
let run = toolsMenu.addItem(
  withTitle: "Fixture Action", action: #selector(Target.menuTest), keyEquivalent: "")
run.target = target
menu.addItem(toolsItem)
toolsItem.submenu = toolsMenu
app.mainMenu = menu
class PointerPad: NSView {
  override func mouseDown(with event: NSEvent) {}
  override func scrollWheel(with event: NSEvent) { self.window?.title = "Received scrollWheel" }
  override func mouseDragged(with event: NSEvent) {
    self.window?.title = "Received leftMouseDragged"
  }
  override func rightMouseDown(with event: NSEvent) {
    self.window?.title = "Received rightMouseDown"
  }
}
window.contentView?.addSubview(PointerPad(frame: NSMakeRect(220, 5, 95, 40)))
app.finishLaunching()
DispatchQueue.main.async {
  window.makeKeyAndOrderFront(nil)
  window.orderFrontRegardless()
  if #available(macOS 14, *) { app.activate() }
  let rect = window.convertToScreen(window.contentView!.bounds)
  let origin = ["x": Int(rect.minX), "y": Int(NSScreen.screens[0].frame.maxY - rect.maxY)]
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: origin))
}
DispatchQueue.main.asyncAfter(deadline: .now() + 85) { exit(0) }
app.run()
