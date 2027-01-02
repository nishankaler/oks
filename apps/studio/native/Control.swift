import AppKit
import ApplicationServices
import Carbon.HIToolbox
import Contacts
import CoreServices.DictionaryServices
import Dispatch
import EventKit
import ScreenCaptureKit

// The helper accepts one operation on stdin, never a script or shell command.
// Window targeting and background actions adapt T3 Code and Agent Device.
// See licenses/T3-Code.txt and licenses/Agent-Device.txt.
func finish(_ value: Any) -> Never {
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: value))
  exit(0)
}
func fail(_ message: String) -> Never { finish(["error": message]) }

let input =
  (try? JSONSerialization.jsonObject(
    with: FileHandle.standardInput.readDataToEndOfFile()) as? [String: Any]) ?? [:]
guard let action = input["action"] as? String else { fail("Missing action.") }
func appleDate(_ value: Any?) -> Date? {
  let formatter = ISO8601DateFormatter()
  guard let text = value as? String,
    text.range(of: #"(?:Z|[+-]\d{2}:\d{2})$"#, options: .regularExpression) != nil
  else { return nil }
  formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  if let value = formatter.date(from: text) { return value }
  formatter.formatOptions = [.withInternetDateTime]
  return formatter.date(from: text)
}
@MainActor
@available(macOS 14.0, *)
func calendarEvents() async -> Never {
  guard let start = appleDate(input["start"]), let end = appleDate(input["end"]), start < end else {
    fail("Provide a valid ISO-8601 calendar range with offsets.")
  }
  let store = EKEventStore()
  if [.notDetermined, .writeOnly].contains(EKEventStore.authorizationStatus(for: .event)) {
    guard (try? await store.requestFullAccessToEvents()) == true else {
      fail("calendar_not_connected")
    }
  }
  guard EKEventStore.authorizationStatus(for: .event) == .fullAccess else {
    fail("calendar_not_connected")
  }
  let events = store
    .events(matching: store.predicateForEvents(withStart: start, end: end, calendars: nil))
    .sorted { $0.startDate < $1.startDate }
  finish([
    "truncated": input["operation"] as? String == "events" && events.count > 50,
    "events": events.prefix(input["operation"] as? String == "events" ? 50 : events.count).map { event -> [String: Any] in
      [
        "title": event.title ?? "",
        "start": ISO8601DateFormatter().string(from: event.startDate),
        "end": ISO8601DateFormatter().string(from: event.endDate),
        "allDay": event.isAllDay,
        "calendarName": event.calendar?.title ?? "",
        "calendarSource": event.calendar?.source.title ?? "",
        "location": event.location ?? "",
      ]
    },
    "timeZone": TimeZone.current.identifier,
    "source": "EventKit",
  ])
}
if action == "calendar" {
  Task { @MainActor in
    if #available(macOS 14.0, *) { await calendarEvents() }
    else { fail("calendar_not_connected") }
  }
  dispatchMain()
}
// Keep private reads narrow. Never return a whole address book, notes, or
// message history. These requests use the system consent dialogs on this Mac.
@MainActor
@available(macOS 14.0, *)
func personalAction(_ op: String) async throws -> Never {
  if op == "contact" {
    guard let name = input["name"] as? String, name.count >= 2,
      let field = input["field"] as? String, ["phone", "email"].contains(field)
    else { fail("Name one contact and the detail to find.") }
    let store = CNContactStore()
    if CNContactStore.authorizationStatus(for: .contacts) == .notDetermined {
      guard (try? await store.requestAccess(for: .contacts)) == true else { fail("Check Contacts access on your Mac.") }
    }
    guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else {
      fail("Check Contacts access on your Mac.")
    }
    let key = field == "email" ? CNContactEmailAddressesKey : CNContactPhoneNumbersKey
    let contacts = try store.unifiedContacts(
      matching: CNContact.predicateForContacts(matchingName: name), keysToFetch: [key as CNKeyDescriptor])
    guard contacts.count == 1, let contact = contacts.first else {
      finish(["status": contacts.isEmpty ? "No matching contact." : "More than one match. Ask for a more specific name."])
    }
    let values = field == "email"
      ? contact.emailAddresses.map { String($0.value) }
      : contact.phoneNumbers.map { $0.value.stringValue }
    guard values.count == 1 else {
      finish(["status": values.isEmpty ? "No matching detail." : "Several values. Check Contacts on your Mac."])
    }
    finish([field: values[0]])
  }

  let store = EKEventStore()
  if op == "addEvent" {
    guard let title = input["title"] as? String, let start = appleDate(input["start"]),
      let end = appleDate(input["end"]), end > start else { fail("Check the event title and dates.") }
    if EKEventStore.authorizationStatus(for: .event) == .notDetermined {
      guard (try? await store.requestWriteOnlyAccessToEvents()) == true else { fail("Check Calendar access on your Mac.") }
    }
    guard [.fullAccess, .writeOnly].contains(EKEventStore.authorizationStatus(for: .event)),
      let calendar = store.defaultCalendarForNewEvents else { fail("Check Calendar access and the default calendar on your Mac.") }
    let event = EKEvent(eventStore: store)
    event.calendar = calendar
    event.title = title
    event.startDate = start
    event.endDate = end
    try store.save(event, span: .thisEvent)
    finish(["status": "Calendar event saved."])
  }

  guard op == "reminders" || op == "addReminder" else { fail("Unknown Apple action.") }
  if EKEventStore.authorizationStatus(for: .reminder) == .notDetermined {
    guard (try? await store.requestFullAccessToReminders()) == true else { fail("Check Reminders access on your Mac.") }
  }
  guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else { fail("Check Reminders access on your Mac.") }
  if op == "addReminder" {
    guard let title = input["title"] as? String, let calendar = store.defaultCalendarForNewReminders()
    else { fail("Check the title and default Reminders list.") }
    let row = EKReminder(eventStore: store)
    row.title = title
    row.calendar = calendar
    if let due = input["due"] {
      guard let date = appleDate(due) else { fail("Check the reminder time.") }
      row.dueDateComponents = Calendar.current.dateComponents([.calendar, .timeZone, .year, .month, .day, .hour, .minute, .second], from: date)
    }
    try store.save(row, commit: true)
    finish(["status": "Reminder saved."])
  }
  guard let start = appleDate(input["start"]), let end = appleDate(input["end"]), end > start,
    end.timeIntervalSince(start) <= 15 * 86400 else { fail("Check the reminder dates.") }
  let predicate = store.predicateForIncompleteReminders(withDueDateStarting: start, ending: end, calendars: nil)
  let reminders: [EKReminder]? = await withCheckedContinuation { continuation in
    store.fetchReminders(matching: predicate) { continuation.resume(returning: $0) }
  }
  guard let reminders else { fail("Reminders could not fetch these dates.") }
  let rows = reminders.compactMap { row -> (Date, String)? in
    guard let parts = row.dueDateComponents, let due = parts.date ?? Calendar.current.date(from: parts),
      due >= start, due < end else { return nil }
    return (due, String((row.title ?? "").prefix(256)))
  }.sorted { $0.0 < $1.0 }
  let format = ISO8601DateFormatter()
  finish(["reminders": rows.prefix(25).map { ["title": $0.1, "due": format.string(from: $0.0)] },
          "truncated": rows.count > 25, "timeZone": TimeZone.current.identifier])
}

@MainActor
final class MessageSheet: NSObject, NSSharingServiceDelegate {
  // NSSharingService.delegate is weak. The one-operation helper must own
  // this delegate until the system reports cancellation or completion.
  static let shared = MessageSheet()
  let service = NSSharingService(named: .composeMessage)
  func sharingService(_ sharingService: NSSharingService, didShareItems items: [Any]) {
    finish(["status": "Messages sheet completed. Delivery is unverified."])
  }
  func sharingService(_ sharingService: NSSharingService, didFailToShareItems items: [Any], error: Error) {
    fail("Messages was cancelled or unavailable. Do not retry automatically.")
  }
  func show(_ body: String) -> Never {
    guard let service, service.canPerform(withItems: [body]) else { fail("Messages sharing is unavailable.") }
    service.delegate = self
    if let recipient = input["recipient"] as? String { service.recipients = [recipient] }
    service.perform(withItems: [body])
    NSApplication.shared.run()
    fail("Check Messages on your Mac. Do not retry automatically.")
  }
}

// Every handler is a fixed literal. Only the argument descriptor contains
// user data. Neither model nor user controls the script or application ID.
enum AppleHandler {
  case mailSubjects, noteTitles, newNote

  var source: String {
    switch self {
    case .mailSubjects:
      return """
        on openkeyaction(searchPhrase)
          set foundSubjects to {}
          with timeout of 30 seconds
            tell application id "com.apple.mail"
              set matchesFound to (get messages of inbox whose subject contains searchPhrase)
              repeat with messageRef in matchesFound
                set end of foundSubjects to (get subject of messageRef)
                if (count of foundSubjects) >= 5 then exit repeat
              end repeat
            end tell
          end timeout
          return foundSubjects
        end openkeyaction
        """
    case .noteTitles:
      return """
        on openkeyaction(searchPhrase)
          set foundTitles to {}
          with timeout of 30 seconds
            tell application id "com.apple.Notes"
              set noteAccount to default account
              set matchingNotes to (get notes of noteAccount whose name contains searchPhrase)
              repeat with noteRef in matchingNotes
                if not (password protected of noteRef) and not (shared of noteRef) then
                  set end of foundTitles to (get name of noteRef)
                  if (count of foundTitles) >= 5 then exit repeat
                end if
              end repeat
            end tell
          end timeout
          return foundTitles
        end openkeyaction
        """
    case .newNote:
      return """
        on openkeyaction(noteHTML)
          with timeout of 30 seconds
            tell application id "com.apple.Notes"
              set targetFolder to default folder of default account
              if shared of targetFolder then error "Shared folder"
              make new note at targetFolder with properties {body:noteHTML}
            end tell
          end timeout
          return true
        end openkeyaction
        """
    }
  }
}

func automate(_ handler: AppleHandler, _ value: String) -> Never {
  guard let script = NSAppleScript(source: handler.source) else { fail("Apple automation is unavailable.") }
  let event = NSAppleEventDescriptor(
    eventClass: AEEventClass(kASAppleScriptSuite), eventID: AEEventID(kASSubroutineEvent),
    targetDescriptor: nil, returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
  event.setParam(NSAppleEventDescriptor(string: "openkeyaction"), forKeyword: AEKeyword(keyASSubroutineName))
  let args = NSAppleEventDescriptor.list()
  args.insert(NSAppleEventDescriptor(string: value), at: 1)
  event.setParam(args, forKeyword: AEKeyword(keyDirectObject))
  var error: NSDictionary?
  let result = script.executeAppleEvent(event, error: &error)
  let app = handler == .mailSubjects ? "Mail" : "Notes"
  guard error == nil else {
    fail("Check \(app) and its Automation permission on your Mac. Do not retry automatically.")
  }
  if handler == .newNote {
    guard result.booleanValue else { fail("Check the default Notes folder. Do not retry automatically.") }
    finish(["status": "Created a note in the default Notes folder."])
  }
  guard result.descriptorType == typeAEList else { fail("Search results unavailable.") }
  let names = (0..<min(result.numberOfItems, 5)).compactMap { index -> String? in
    guard let text = result.atIndex(index + 1)?.stringValue, text.localizedCaseInsensitiveContains(value)
    else { return nil }
    return String(text.prefix(200))
  }
  if handler == .mailSubjects {
    finish(["source": "Apple Mail inbox", "subjects": names, "limit": 5])
  }
  finish(["source": "Default Notes account", "titles": names, "limit": 5])
}

if action == "apple" {
  guard let op = input["operation"] as? String else { fail("Choose an Apple action.") }
  if op == "mailSubjects" || op == "noteTitles" {
    guard let query = input["query"] as? String, query.count <= 96,
      query.unicodeScalars.filter({ CharacterSet.alphanumerics.contains($0) }).count >= 3
    else { fail("Choose a more specific phrase.") }
    automate(op == "mailSubjects" ? .mailSubjects : .noteTitles, query)
  }
  if op == "newNote" {
    guard let title = input["title"] as? String, !title.isEmpty, title.count <= 256,
      let body = input["body"] as? String, !body.isEmpty, body.count <= 4000
    else { fail("Choose a title and note text.") }
    // Notes consumes HTML. Escape text before adding the two layout blocks.
    func escape(_ text: String) -> String {
      text.replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;")
        .replacingOccurrences(of: ">", with: "&gt;")
        .replacingOccurrences(of: "\n", with: "<br>")
    }
    automate(.newNote, "<div><b>\(escape(title))</b></div><div>\(escape(body))</div>")
  }
  if op == "dictionary" {
    guard let term = input["query"] as? String, !term.isEmpty, term.count <= 96
    else { fail("Choose a word to look up.") }
    let range = CFRange(location: 0, length: term.utf16.count)
    guard let value = DCSCopyTextDefinition(nil, term as CFString, range)?.takeRetainedValue()
    else { finish(["status": "No definition in this Mac’s active dictionaries."]) }
    finish(["definition": String((value as String).prefix(1600))])
  }
  if op == "reveal" {
    let folders: [String: FileManager.SearchPathDirectory] = [
      "Documents": .documentDirectory, "Downloads": .downloadsDirectory, "Desktop": .desktopDirectory,
      "Movies": .moviesDirectory, "Pictures": .picturesDirectory, "Music": .musicDirectory,
    ]
    guard let name = input["folder"] as? String, let kind = folders[name],
      let folder = FileManager.default.urls(for: kind, in: .userDomainMask).first,
      folder.standardizedFileURL.path == FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent(name).standardizedFileURL.path,
      folder.resolvingSymlinksInPath().path == folder.standardizedFileURL.path
    else { fail("Choose a standard local folder in Finder.") }
    NSWorkspace.shared.activateFileViewerSelecting([folder])
    finish(["status": "Requested folder selection in Finder. Contents were not read."])
  }
  if op == "messageDraft" {
    guard let body = input["body"] as? String else { fail("Enter a message.") }
    MainActor.assumeIsolated {
      _ = NSApplication.shared
      MessageSheet.shared.show(body)
    }
  }
  Task { @MainActor in
    do {
      if op == "open" || op == "maps" || op == "mailDraft" {
        let app = op == "maps" ? "Maps" : op == "mailDraft" ? "Mail" : input["app"] as? String ?? ""
        guard app.range(of: #"^[A-Za-z]{2,32}$"#, options: .regularExpression) != nil
        else { fail("Choose a system app.") }
        let target = URL(fileURLWithPath: "/System/Applications/").appendingPathComponent(app + ".app")
        let config = NSWorkspace.OpenConfiguration()
        if op == "open" {
          _ = try await NSWorkspace.shared.openApplication(at: target, configuration: config)
          finish(["status": "Opened " + app + " on the Mac. No other action was performed."])
        }
        var link = URLComponents()
        if op == "maps" {
          guard let query = input["query"] as? String else { fail("Choose a location.") }
          link.scheme = "https"
          link.host = "maps.apple.com"
          link.path = "/"
          link.queryItems = [URLQueryItem(name: "q", value: query)]
        } else {
          guard let body = input["body"] as? String else { fail("Enter the email text.") }
          link.scheme = "mailto"
          link.path = input["recipient"] as? String ?? ""
          link.queryItems = [URLQueryItem(name: "subject", value: input["subject"] as? String ?? ""),
                             URLQueryItem(name: "body", value: body)]
        }
        link.percentEncodedQuery = link.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let url = link.url else { fail("Could not prepare the app request.") }
        _ = try await NSWorkspace.shared.open([url], withApplicationAt: target, configuration: config)
        finish(["status": op == "maps" ? "Requested a Maps search on the Mac." : "Opened a draft in Mail on the Mac. User must send manually."])
      }
      if #available(macOS 14.0, *) { try await personalAction(op) }
      else { fail("This action needs macOS 14 or later.") }
    } catch { fail("Check the app and its access in System Settings on your Mac.") }
  }
  dispatchMain()
}

if action == "lockStatus" {
  let session = CGSessionCopyCurrentDictionary() as? [String: Any]
  finish(["locked": session?["CGSSessionScreenIsLocked"] as? Bool ?? false])
}
if ["status", "authorize", "authorizeScreen"].contains(action) {
  if action == "authorize" {
    let options =
      [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    _ = AXIsProcessTrustedWithOptions(options)
  }
  if action == "authorizeScreen" { _ = CGRequestScreenCaptureAccess() }
  finish(["trusted": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess()])
}

// Accept the name people see as well as a bundle ID.
if action == "resolve" {
  guard let name = input["name"] as? String, !name.isEmpty else { fail("Choose an app by name.") }
  func found(_ url: URL) -> Never {
    guard let id = Bundle(url: url)?.bundleIdentifier else { fail("That app has no bundle ID.") }
    let title = FileManager.default.displayName(atPath: url.path)
    finish([
      "app": id, "path": url.path,
      "name": title.hasSuffix(".app") ? String(title.dropLast(4)) : title,
    ])
  }
  func matches(_ value: String?) -> Bool { value?.caseInsensitiveCompare(name) == .orderedSame }
  if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) { found(url) }
  if let url = NSWorkspace.shared.runningApplications.first(where: {
    $0.activationPolicy == .regular && matches($0.localizedName)
  })?.bundleURL {
    found(url)
  }
  let files = FileManager.default
  let folders = [
    "/Applications", "/Applications/Utilities", "/System/Applications",
    "/System/Applications/Utilities", NSHomeDirectory() + "/Applications",
  ]
  for folder in folders {
    for entry in (try? files.contentsOfDirectory(atPath: folder)) ?? [] where entry.hasSuffix(".app") {
      let path = folder + "/" + entry
      let shown = files.displayName(atPath: path)
      if matches(String(entry.dropLast(4))) || matches(shown)
        || (shown.hasSuffix(".app") && matches(String(shown.dropLast(4))))
      {
        found(URL(fileURLWithPath: path))
      }
    }
  }
  fail("No installed app is named “\(name)”. Use apps to list open apps.")
}

// Display-local macOS points, from the top left, even for Retina and displays
// to the left of or above the main one. Never silently switch a missing screen.
struct Display {
  let id: CGDirectDisplayID
  let bounds: CGRect
  init(_ id: CGDirectDisplayID) {
    self.id = id
    bounds = CGDisplayBounds(id)
    guard CGDisplayIsActive(id) != 0, !bounds.isEmpty else {
      fail("Display changed. List displays again.")
    }
  }
  var info: [String: Any] {
    [
      "display": id, "main": id == CGMainDisplayID(), "left": Int(bounds.minX),
      "top": Int(bounds.minY), "width": Int(bounds.width), "height": Int(bounds.height),
    ]
  }
  func point(_ x: String, _ y: String) -> CGPoint {
    guard let dx = input[x] as? Int, let dy = input[y] as? Int else { fail("Provide x and y.") }
    let p = CGPoint(x: bounds.minX + CGFloat(dx), y: bounds.minY + CGFloat(dy))
    guard bounds.contains(p) else { fail("Point outside display. List displays again.") }
    return p
  }
}
if action == "displays" {
  var ids = [CGDirectDisplayID](repeating: 0, count: 64)
  var count: UInt32 = 0
  guard CGGetActiveDisplayList(UInt32(ids.count), &ids, &count) == .success else {
    fail("Cannot list displays.")
  }
  let cursor = CGEvent(source: nil)?.location
  finish(
    ids.prefix(Int(count)).map { id -> [String: Any] in
      let d = Display(id)
      var row = d.info
      if let p = cursor, d.bounds.contains(p) {
        row["cursor"] = ["x": Int(p.x - d.bounds.minX), "y": Int(p.y - d.bounds.minY)]
      }
      return row
    })
}

// Both window and display captures stay in memory. An app capture never
// falls back to display capture, even if the window closes during review.
@available(macOS 14.0, *)
func sendImage(_ filter: SCContentFilter, _ rect: CGRect, _ info: [String: Any], window: Bool) {
  let config = SCStreamConfiguration()
  let scale = min(1, 2048 / max(rect.width, rect.height))
  if !window { config.sourceRect = rect }
  config.width = max(1, Int((rect.width * scale).rounded()))
  config.height = max(1, Int((rect.height * scale).rounded()))
  config.showsCursor = !window
  config.ignoreShadowsSingleWindow = true
  SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, _ in
    guard let image,
      let data = NSBitmapImageRep(cgImage: image).representation(
        using: .jpeg, properties: [.compressionFactor: 0.85])
    else { fail("Screen capture failed.") }
    var response = info
    response["imageWidth"] = image.width
    response["imageHeight"] = image.height
    response["jpeg"] = data.base64EncodedString()
    finish(response)
  }
}

@available(macOS 14.0, *)
func capture(_ display: Display) -> Never {
  let size = display.bounds.size
  var rect = CGRect(origin: .zero, size: size)
  if let crop = input["region"] as? [String: Int], let x = crop["x"], let y = crop["y"],
    let width = crop["width"], let height = crop["height"]
  {
    let region = CGRect(x: x, y: y, width: width, height: height)
    guard width > 0, height > 0, rect.contains(region) else { fail("Region outside display.") }
    rect = region
  } else if input["region"] != nil {
    fail("Invalid screen region.")
  }
  let source = rect
  let foreground = NSWorkspace.shared.frontmostApplication?.bundleIdentifier
  SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, _ in
    guard let screen = content?.displays.first(where: { $0.displayID == display.id }) else {
      fail("Cannot access this display. Check Screen Recording and list displays again.")
    }
    var response = display.info
    response["frontmostApp"] = foreground
    response["region"] = [
      "x": Int(source.minX), "y": Int(source.minY), "width": Int(source.width),
      "height": Int(source.height),
    ]
    // Studio's own pointer overlay is not part of the user's screen.
    let own = content?.windows.filter { $0.owningApplication?.processID == getppid() } ?? []
    sendImage(
      SCContentFilter(display: screen, excludingWindows: own), source, response, window: false)
  }
  dispatchMain()
}

func isStudio(_ bundle: String?) -> Bool {
  bundle == "site.openkey.studio" || bundle == "site.openkey.studio.desktop"
}

let apps = NSWorkspace.shared.runningApplications.filter {
  ($0.activationPolicy == .regular
    || ($0.activationPolicy == .accessory
      && ($0.isActive || $0.bundleIdentifier == input["app"] as? String)))
    && !isStudio($0.bundleIdentifier)
    && $0.processIdentifier != getppid() && $0.bundleIdentifier != nil
}
if action == "apps" {
  finish(apps.map { ["app": $0.bundleIdentifier!, "name": $0.localizedName ?? "App"] })
}
// A Studio window can be covered by OKS or on another Space. Only return
// geometry and WindowServer IDs owned by Roblox, never a display source.
if action == "robloxWindows" {
  guard #available(macOS 14.0, *) else { fail("Live video requires macOS 14 or newer.") }
  guard CGPreflightScreenCaptureAccess() else {
    fail("Allow Screen Recording for OpenKey Studio to stream Roblox.")
  }
  _ = CGMainDisplayID()
  SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, _ in
    guard let content else { fail("Cannot read Roblox Studio windows.") }
    let windows = content.windows.filter {
      $0.owningApplication?.bundleIdentifier == "com.Roblox.RobloxStudio"
        && $0.windowLayer == 0 && $0.frame.width > 120 && $0.frame.height > 120
    }
    finish(windows.map { window -> [String: Any] in
      let rect = window.frame
      var panels = [[String: Int]]()
      if AXIsProcessTrusted(), let pid = window.owningApplication?.processID {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 0.3)
        var hit: AXUIElement?
        AXUIElementCopyElementAtPosition(app, Float(rect.midX), Float(rect.midY), &hit)
        for _ in 0..<15 {
          guard let node = hit else { break }
          if var box = frame(node) {
            box["x"]! -= Int(rect.minX)
            box["y"]! -= Int(rect.minY)
            if !panels.contains(box) { panels.append(box) }
          }
          hit = axElement(node, "AXParent")
        }
      }
      return ["id": window.windowID, "title": window.title ?? "", "panels": panels,
       "width": rect.width, "height": rect.height]
    })
  }
  dispatchMain()
}
// T3's window-specific capture and Agent Device's app-bound target model.
// Resolve an actual on-screen window, never the first match by title.
@available(macOS 14.0, *)
func windowOperation(_ app: NSRunningApplication) -> Never {
  // Establish the WindowServer connection on the main thread before the callback.
  _ = CGMainDisplayID()
  let pid = app.processIdentifier
  SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: true) { content, _ in
    guard let content else { fail("Cannot read windows. Check Screen Recording access.") }
    let matches = content.windows.filter {
      $0.owningApplication?.processID == pid && $0.windowLayer == 0 && $0.isOnScreen
        && $0.frame.width > 1 && $0.frame.height > 1
    }
    func describe(_ w: SCWindow) -> [String: Any] {
      let r = w.frame
      return [
        "window": w.windowID, "title": w.title ?? "",
        "bounds": [
          "x": Int(r.minX.rounded()), "y": Int(r.minY.rounded()), "width": Int(r.width.rounded()),
          "height": Int(r.height.rounded()),
        ],
      ]
    }
    if action == "windows" { finish(["pid": pid, "windows": matches.map(describe)]) }
    guard input["pid"] as? Int32 == pid, let id = input["window"] as? UInt32,
      let w = matches.first(where: { $0.windowID == id }),
      let title = input["title"] as? String, title == (w.title ?? ""),
      let bounds = input["bounds"] as? [String: Int],
      bounds == describe(w)["bounds"] as? [String: Int]
    else { fail("Window changed. List windows again.") }
    if action == "windowClick" {
      guard AXIsProcessTrusted() else { fail("Allow Accessibility for Studio in System Settings.") }
      backgroundPress(pid, bounds)
    }
    sendImage(SCContentFilter(desktopIndependentWindow: w), w.frame, describe(w), window: true)
  }
  dispatchMain()
}
if ["windows", "windowClick", "screenshot"].contains(action) {
  guard CGPreflightScreenCaptureAccess() else {
    fail("Allow Screen Recording for Studio in System Settings, then reopen Studio.")
  }
  guard #available(macOS 14.0, *) else { fail("Screen capture requires macOS 14 or newer.") }
  if action == "screenshot" && input["app"] == nil && input["window"] == nil {
    capture(Display(input["display"] as? UInt32 ?? CGMainDisplayID()))
  }
  guard let id = input["app"] as? String, let app = apps.first(where: { $0.bundleIdentifier == id })
  else { fail("Choose an open app from apps.") }
  windowOperation(app)
}

guard AXIsProcessTrusted() else {
  fail("Allow Accessibility for Studio in System Settings, then try again.")
}
@Sendable func attr(_ el: AXUIElement, _ key: String) -> AnyObject? {
  var value: CFTypeRef?
  AXUIElementCopyAttributeValue(el, key as CFString, &value)
  return value
}
// Accessibility coordinates are global. Include the bounds for apps that
// expose geometry even when an element has no supported AXPress action.
@Sendable func frame(_ el: AXUIElement) -> [String: Int]? {
  guard let origin = attr(el, "AXPosition"), CFGetTypeID(origin) == AXValueGetTypeID(),
    let size = attr(el, "AXSize"), CFGetTypeID(size) == AXValueGetTypeID()
  else { return nil }
  var point = CGPoint.zero
  var extent = CGSize.zero
  guard AXValueGetValue(origin as! AXValue, .cgPoint, &point),
    AXValueGetValue(size as! AXValue, .cgSize, &extent),
    extent.width > 0, extent.height > 0,
    let x = Int(exactly: point.x.rounded()), let y = Int(exactly: point.y.rounded()),
    let width = Int(exactly: extent.width.rounded()),
    let height = Int(exactly: extent.height.rounded())
  else { return nil }
  return ["x": x, "y": y, "width": width, "height": height]
}
func label(_ el: AXUIElement) -> String {
  let parts = ["AXRole", "AXTitle", "AXDescription", "AXIdentifier"].compactMap {
    attr(el, $0) as? String
  }
  return String(parts.filter { !$0.isEmpty }.joined(separator: " • ").prefix(160))
}
@Sendable func secure(_ el: AXUIElement) -> Bool {
  (attr(el, "AXSubrole") as? String) == "AXSecureTextField"
    || (attr(el, "AXRole") as? String) == "AXSecureTextField"
    || (attr(el, "AXProtectedContent") as? Bool) == true
}
@Sendable func axElement(_ element: AXUIElement, _ key: String) -> AXUIElement? {
  guard let value = attr(element, key), CFGetTypeID(value) == AXUIElementGetTypeID() else {
    return nil
  }
  return (value as! AXUIElement)
}

@Sendable func supportedActions(_ element: AXUIElement) -> [String] {
  var names: CFArray?
  AXUIElementCopyActionNames(element, &names)
  return (names as? [String]) ?? []
}

// An app-local press walks up from the hit element to a pressable parent.
// A covered window can be manipulated without sending any physical click.
func backgroundPress(_ pid: pid_t, _ bounds: [String: Int]) -> Never {
  guard let x = input["x"] as? Int, let y = input["y"] as? Int,
    let left = bounds["x"], let top = bounds["y"], x >= 0, y >= 0,
    x < bounds["width"] ?? 0, y < bounds["height"] ?? 0
  else { fail("Point outside window.") }
  let root = AXUIElementCreateApplication(pid)
  AXUIElementSetMessagingTimeout(root, 1)
  var hit: AXUIElement?
  guard AXUIElementCopyElementAtPosition(root, Float(left + x), Float(top + y), &hit) == .success,
    let node = hit, let owner = axElement(node, "AXWindow"), frame(owner) == bounds,
    let candidates = attr(root, "AXWindows") as? [AXUIElement],
    candidates.filter({ frame($0) == bounds }).count == 1
  else { fail("Cannot identify the window at this point. Inspect the app instead.") }
  var current: AXUIElement? = node
  for _ in 0..<12 {
    guard let element = current, !CFEqual(element, owner) else { break }
    guard !secure(element), (attr(element, "AXEnabled") as? Bool) != false else {
      fail("Protected or disabled control.")
    }
    if supportedActions(element).contains("AXPress") {
      guard AXUIElementPerformAction(element, "AXPress" as CFString) == .success else {
        fail("The app refused the background press.")
      }
      finish(["completed": true, "method": "AXPress"])
    }
    current = axElement(element, "AXParent")
  }
  fail("No pressable control here. Inspect the app instead.")
}

if action == "launch" {
  guard let id = input["app"] as? String, !isStudio(id),
    let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id)
  else { fail("Choose an installed app by bundle ID.") }
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.activates = false
  NSWorkspace.shared.openApplication(at: url, configuration: configuration) { opened, _ in
    guard opened != nil else { fail("Could not launch the app.") }
    finish(["launched": id])
  }
  dispatchMain()
}

func flags() -> CGEventFlags {
  var result: CGEventFlags = []
  for modifier in input["modifiers"] as? [String] ?? [] {
    switch modifier {
    case "command": result.insert(.maskCommand)
    case "option": result.insert(.maskAlternate)
    case "shift": result.insert(.maskShift)
    case "control": result.insert(.maskControl)
    default: fail("Unknown modifier.")
    }
  }
  return result
}

// Cancellation can arrive between down and up. Never strand a held button.
var cancelled: sig_atomic_t = 0
func handleCancellation() {
  signal(SIGTERM) { _ in cancelled = 1 }
}
func checkPointerTarget(_ p: CGPoint) {
  let system = AXUIElementCreateSystemWide()
  AXUIElementSetMessagingTimeout(system, 0.5)
  var hit: AXUIElement?
  var pid: pid_t = 0
  if AXUIElementCopyElementAtPosition(system, Float(p.x), Float(p.y), &hit) == .success,
    let element = hit, AXUIElementGetPid(element, &pid) == .success
  {
    if pid == getppid()
      || isStudio(NSRunningApplication(processIdentifier: pid)?.bundleIdentifier)
    {
      fail("Cannot direct input at Studio.")
    }
    if secure(element) { fail("Protected fields are unavailable.") }
  }
  if let id = input["app"] as? String,
    !apps.contains(where: { $0.bundleIdentifier == id && $0.processIdentifier == pid })
  {
    fail("Pointer target changed. Check the display and app again.")
  }
}

if ["move", "click", "drag", "scroll"].contains(action) {
  let display = Display(input["display"] as? UInt32 ?? CGMainDisplayID())
  let start = display.point("x", "y")
  let button: CGMouseButton
  let events: (down: CGEventType, drag: CGEventType, up: CGEventType)
  switch input["button"] as? String ?? "left" {
  case "left":
    button = .left
    events = (.leftMouseDown, .leftMouseDragged, .leftMouseUp)
  case "right":
    button = .right
    events = (.rightMouseDown, .rightMouseDragged, .rightMouseUp)
  case "middle":
    button = .center
    events = (.otherMouseDown, .otherMouseDragged, .otherMouseUp)
  default: fail("Choose left, right or middle.")
  }
  let modifiers = flags()
  func mouse(_ event: CGEventType, _ point: CGPoint, _ count: Int64 = 0) {
    guard
      let e = CGEvent(
        mouseEventSource: nil, mouseType: event, mouseCursorPosition: point,
        mouseButton: button)
    else { fail("Cannot create pointer event.") }
    e.flags = modifiers
    e.setIntegerValueField(.mouseEventClickState, value: count)
    e.post(tap: .cghidEventTap)
  }
  var end = start
  if action == "drag" {
    let target = Display(input["toDisplay"] as? UInt32 ?? display.id)
    end = target.point("toX", "toY")
  }
  checkPointerTarget(start)
  handleCancellation()
  mouse(.mouseMoved, start)
  usleep(45000)
  if action != "move" { checkPointerTarget(start) }
  if cancelled != 0 { exit(1) }
  if action == "scroll" {
    let dx = input["deltaX"] as? Int32 ?? 0
    let dy = input["deltaY"] as? Int32 ?? 0
    guard (-5000...5000).contains(dx), (-5000...5000).contains(dy), dx != 0 || dy != 0,
      let e = CGEvent(
        scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
        wheel1: -dy, wheel2: -dx, wheel3: 0)
    else { fail("Invalid scroll delta.") }
    e.flags = modifiers
    e.location = start
    e.post(tap: .cghidEventTap)
  } else if action == "click" {
    let count = input["count"] as? Int64 ?? 1
    guard (1...3).contains(count) else { fail("Choose one to three clicks.") }
    for i in 1...count {
      if cancelled != 0 { break }
      mouse(events.down, start, i)
      usleep(30000)
      mouse(events.up, start, i)
      usleep(40000)
    }
  } else if action == "drag" {
    var p = start
    mouse(events.down, p, 1)
    usleep(100000)
    for step in 1...30 {
      if cancelled != 0 { break }
      let t = CGFloat(step) / 30
      p = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
      mouse(events.drag, p, 1)
      usleep(12000)
    }
    mouse(events.up, p, 1)
  }
  usleep(70000)
  finish(["completed": true])
}

guard let id = input["app"] as? String,
  let app = apps.first(where: { $0.bundleIdentifier == id })
else { fail("That app isn’t open. Use launch to open it, or apps to list open apps.") }

if action == "focus" {
  guard app.activate(options: []) else { fail("Could not activate that app.") }
  finish(["activated": true])
}
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root, 1.0)
if action == "type" || action == "key" {
  let pid = app.processIdentifier
  func checkFocus() {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else {
      fail("App lost focus. Focus it and try again.")
    }
    if IsSecureEventInputEnabled() { fail("Secure keyboard input is active.") }
    if let focused = attr(root, "AXFocusedUIElement"),
      CFGetTypeID(focused) == AXUIElementGetTypeID(),
      secure(focused as! AXUIElement)
    {
      fail("Protected fields are unavailable.")
    }
  }
  if !app.isActive {
    guard app.activate(options: []) else { fail("Could not focus the selected app.") }
    for _ in 0..<30 {
      if NSWorkspace.shared.frontmostApplication?.processIdentifier == pid { break }
      RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.03))
    }
  }
  let modifiers = flags()
  handleCancellation()
  func stroke(_ code: CGKeyCode, _ chars: [UniChar] = []) {
    checkFocus()
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    else { fail("Cannot create keyboard event.") }
    for event in [down, up] {
      event.flags = modifiers
      if !chars.isEmpty {
        event.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars)
      }
    }
    if cancelled != 0 { exit(1) }
    // Pin both halves of the keystroke to the reviewed application.
    down.postToPid(pid)
    up.postToPid(pid)
    usleep(12000)
  }
  if action == "type" {
    guard let text = input["text"] as? String, !text.isEmpty, text.utf16.count <= 4096 else {
      fail("Enter 1–4096 characters.")
    }
    // Keep UTF-16 surrogate pairs intact without replacing the clipboard.
    var chunk = [UInt16]()
    for scalar in text.unicodeScalars {
      if chunk.count + scalar.utf16.count > 20 {
        stroke(0, chunk)
        chunk.removeAll()
      }
      chunk.append(contentsOf: scalar.utf16)
    }
    if !chunk.isEmpty { stroke(0, chunk) }
  } else {
    let codes: [String: CGKeyCode] = [
      "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
      "q": 12, "w": 13,
      "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
      "=": 24, "9": 25,
      "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
      "return": 36,
      "enter": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44, "n": 45,
      "m": 46,
      ".": 47, "tab": 48, "space": 49, "`": 50, "delete": 51, "backspace": 51, "escape": 53,
      "f5": 96, "f6": 97, "f7": 98, "f3": 99, "f8": 100, "f9": 101, "f11": 103, "f10": 109,
      "f12": 111,
      "home": 115, "pageup": 116, "forwarddelete": 117, "f4": 118, "end": 119, "f2": 120,
      "pagedown": 121,
      "f1": 122, "left": 123, "right": 124, "down": 125, "up": 126,
    ]
    guard let key = input["key"] as? String, let code = codes[key.lowercased()] else {
      fail("Unknown key.")
    }
    stroke(code)
  }
  usleep(60000)
  finish(["completed": true])
}
let windows: [AXUIElement]
if action == "menus" || input["menu"] != nil {
  guard let bar = axElement(root, "AXMenuBar"),
    let items = attr(bar, "AXChildren") as? [AXUIElement]
  else { fail("No accessible menu bar for this app.") }
  guard let title = input["menu"] as? String else {
    finish(items.compactMap { attr($0, "AXTitle") as? String }.filter { !$0.isEmpty })
  }
  windows = items.filter { attr($0, "AXTitle") as? String == title }
  guard windows.count == 1 else { fail("List menus and choose a unique menu title.") }
} else {
  // Electron apps only build their accessibility tree when a client asks.
  if attr(root, "AXManualAccessibility") as? Bool == false,
    AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
      == .success
  {
    usleep(700_000)
  }
  // A launched app can be running before its first window exists.
  var open = attr(root, "AXWindows") as? [AXUIElement] ?? []
  for _ in 0..<30 where open.isEmpty && action == "inspect" {
    usleep(100_000)
    open = attr(root, "AXWindows") as? [AXUIElement] ?? []
  }
  windows = open
  guard !windows.isEmpty else { fail("No accessible windows. Open a window in the app first.") }
}
if action == "inspect" || action == "menus" {
  var rows = [[String: Any]]()
  let deadline = Date(timeIntervalSinceNow: 4)
  let full = { rows.count >= 900 || Date() > deadline }
  func visit(_ el: AXUIElement, _ path: String, _ depth: Int) {
    if depth >= 40 || full() || secure(el) { return }
    var row: [String: Any] = ["path": path, "label": label(el)]
    row["frame"] = frame(el)
    var operations = supportedActions(el).compactMap {
      ["AXPress": "press", "AXRaise": "raise", "AXShowMenu": "showMenu"][$0]
    }
    let role = attr(el, "AXRole") as? String ?? ""
    for (key, op) in [("AXValue", "setText"), ("AXSelectedText", "insertText")] {
      var writable: DarwinBoolean = false
      if ["AXTextField", "AXTextArea", "AXComboBox"].contains(role),
        AXUIElementIsAttributeSettable(el, key as CFString, &writable) == .success,
        writable.boolValue
      {
        operations.append(op)
      }
    }
    if role == "AXScrollArea" { operations.append("scrollTo") }
    if !operations.isEmpty { row["actions"] = operations }
    if let value = attr(el, "AXValue") as? String, !value.isEmpty {
      row["value"] = String(value.prefix(250))
    }
    rows.append(row)
    if let children = attr(el, "AXChildren") as? [AXUIElement] {
      for (i, child) in children.enumerated() {
        if full() { break }
        visit(child, path + "." + String(i), depth + 1)
      }
    }
  }
  for (i, window) in windows.enumerated() { visit(window, String(i), 0) }
  // Match each window to its WindowServer ID by owner and exact frame. This
  // needs no Screen Recording access and leaves ambiguous windows out.
  let listed =
    CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  let own = listed.filter { $0[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier }
  var ids = [String: UInt32]()
  if action == "inspect" {
    for (i, window) in windows.enumerated() {
      guard let bounds = frame(window) else { continue }
      let same = own.filter {
        guard let value = $0[kCGWindowBounds as String] as? NSDictionary,
          let r = CGRect(dictionaryRepresentation: value)
        else { return false }
        return Int(r.minX.rounded()) == bounds["x"] && Int(r.minY.rounded()) == bounds["y"]
          && Int(r.width.rounded()) == bounds["width"]
          && Int(r.height.rounded()) == bounds["height"]
      }
      if same.count == 1 { ids[String(i)] = same[0][kCGWindowNumber as String] as? UInt32 }
    }
  }
  finish([
    "pid": app.processIdentifier, "name": app.localizedName ?? "App", "controls": rows,
    "windows": ids,
  ])
}

// Recheck the process and entire path after the user reviews the request.
// A new window or a reordered group can otherwise redirect a generic button.
let stale = "Control changed. Inspect the app again."
guard input["pid"] as? Int32 == app.processIdentifier,
  let path = input["path"] as? String,
  let expected = input["lineage"] as? [String],
  let target = input["label"] as? String, !target.isEmpty, expected.last == target
else { fail(stale) }
let indices = path.components(separatedBy: ".")
guard indices.count == expected.count, indices.count <= 40 else { fail(stale) }
var children = windows
var element = root
for (index, name) in zip(indices, expected) {
  guard let i = Int(index), children.indices.contains(i) else { fail(stale) }
  element = children[i]
  guard !secure(element) else { fail("Protected fields are unavailable.") }
  guard label(element) == name else { fail(stale) }
  children = attr(element, "AXChildren") as? [AXUIElement] ?? []
}
guard (attr(element, "AXEnabled") as? Bool) != false else { fail("That control is disabled.") }
let result: AXError
switch action {
case "press": result = AXUIElementPerformAction(element, "AXPress" as CFString)
case "showMenu": result = AXUIElementPerformAction(element, "AXShowMenu" as CFString)
case "scrollTo":
  let key =
    input["axis"] as? String == "horizontal" ? "AXHorizontalScrollBar" : "AXVerticalScrollBar"
  guard let percent = input["percent"] as? Int, (0...100).contains(percent),
    let bar = axElement(element, key), !secure(bar)
  else { fail("No accessible scroll bar on this axis.") }
  result = AXUIElementSetAttributeValue(
    bar, "AXValue" as CFString, NSNumber(value: Double(percent) / 100))
case "setText", "insertText":
  guard let text = input["text"] as? String,
    ["AXTextField", "AXTextArea", "AXComboBox"].contains(attr(element, "AXRole") as? String ?? "")
  else { fail("Choose an editable field.") }
  let key = action == "insertText" ? "AXSelectedText" : "AXValue"
  result = AXUIElementSetAttributeValue(element, key as CFString, text as CFString)
case "raise": result = AXUIElementPerformAction(element, "AXRaise" as CFString)
default: fail("Unsupported computer action.")
}
// Opening a dialog can block the app past the timeout after the press worked.
if result == .cannotComplete, action == "press" || action == "showMenu" {
  finish(["completed": true, "unconfirmed": true])
}
guard result == .success else { fail("The app refused this action. Inspect its controls again.") }
finish(["completed": true])
