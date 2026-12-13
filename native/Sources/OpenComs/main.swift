// OpenComs: one window, one job.
//
// Starts the bundled engine (Node server + Ollama), shows the interface in a translucent native
// window, and provides the bits a web page can't: the folder picker, Finder, notifications and
// the macOS privacy grant. Nothing here talks to the internet.

import AppKit
import UserNotifications
import WebKit

// Same folder the server uses: ~/Library/Application Support/OpenComs (overridable for testing).
let dataDir: URL = ProcessInfo.processInfo.environment["OPENCOMS_DATA_DIR"].map { URL(fileURLWithPath: $0) }
    ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("OpenComs")
let privacyURL = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!

final class ServerProcess: @unchecked Sendable {
    private var process: Process?
    private var restarts = 0
    private(set) var port: Int?
    var onReady: ((Int) -> Void)?
    var onFailure: ((String) -> Void)?
    private var stopping = false

    /// The Node.js runtime shipped inside the app; a system copy only for development builds.
    static func findNode() -> String? {
        let bundled = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/node").path
        let candidates = [bundled, "/opt/homebrew/bin/node", "/usr/local/bin/node"]
        return candidates.first { FileManager.default.isExecutableFile(atPath: $0) }
    }

    func start() {
        guard let node = Self.findNode() else {
            onFailure?("This copy of OpenComs is incomplete (its engine is missing). Download OpenComs again.")
            return
        }
        let res = Bundle.main.resourceURL!
        let env = ProcessInfo.processInfo.environment
        let serverDir = env["OPENCOMS_SERVER_DIR"].map { URL(fileURLWithPath: $0) } ?? res.appendingPathComponent("server")
        let webDir = env["OPENCOMS_WEB_DIR"].map { URL(fileURLWithPath: $0) } ?? res.appendingPathComponent("web")
        let helper = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("opencoms-helper")

        try? FileManager.default.createDirectory(at: dataDir.appendingPathComponent("logs"), withIntermediateDirectories: true)
        let logURL = dataDir.appendingPathComponent("logs/server.log")
        if !FileManager.default.fileExists(atPath: logURL.path) { FileManager.default.createFile(atPath: logURL.path, contents: nil) }
        let logHandle = try? FileHandle(forWritingTo: logURL)
        logHandle?.seekToEndOfFile()

        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = ["--disable-warning=ExperimentalWarning", serverDir.appendingPathComponent("src/index.ts").path]
        var e = env
        e["OPENCOMS_HELPER"] = helper.path
        e["OPENCOMS_WEB_DIR"] = webDir.path
        e["OPENCOMS_DATA_DIR"] = dataDir.path
        let ollama = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/ollama/ollama")
        if FileManager.default.isExecutableFile(atPath: ollama.path) { e["OPENCOMS_OLLAMA"] = ollama.path }
        e["PATH"] = "/usr/bin:/bin:/usr/sbin:/sbin"
        // Folder reads can wait on macOS permission prompts; keep spare threads for everything else.
        e["UV_THREADPOOL_SIZE"] = "16"
        p.environment = e
        let out = Pipe()
        p.standardOutput = out
        p.standardError = out
        out.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            guard !data.isEmpty else { return }
            logHandle?.write(data)
            let text = String(decoding: data, as: UTF8.self)
            if let r = text.range(of: "OPENCOMS_READY port=") {
                let num = text[r.upperBound...].prefix { $0.isNumber }
                if let port = Int(num) {
                    DispatchQueue.main.async {
                        self?.port = port
                        self?.restarts = 0
                        self?.onReady?(port)
                    }
                }
            }
        }
        p.terminationHandler = { [weak self] proc in
            DispatchQueue.main.async {
                guard let self, !self.stopping else { return }
                self.port = nil
                if self.restarts < 3 {
                    self.restarts += 1
                    DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.start() }
                } else {
                    self.onFailure?("The OpenComs engine stopped (exit \(proc.terminationStatus)). Choose Show Logs in the menu for details.")
                }
            }
        }
        do {
            try p.run()
            process = p
        } catch {
            onFailure?("Couldn't start the OpenComs engine: \(error.localizedDescription)")
        }
    }

    func stop() {
        stopping = true
        guard let p = process, p.isRunning else { return }
        p.terminate()
        // A server stuck waiting on a macOS permission prompt can't handle SIGTERM; don't hang on it.
        let deadline = Date().addingTimeInterval(3)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning { kill(p.processIdentifier, SIGKILL) }
    }
}


/// The strip under the traffic lights: drags the window (the web view would otherwise swallow the clicks).
final class TitlebarDragView: NSView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { window?.performZoom(nil) } else { window?.performDrag(with: event) }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler, NSWindowDelegate {
    let server = ServerProcess()
    var window: NSWindow!
    var webView: WKWebView!
    var signalSources: [DispatchSourceSignal] = []
    static let titlebarHeight: CGFloat = 52

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        // Quit cleanly (and stop the engine) on kill/Ctrl-C too, not only from the menu.
        for sig in [SIGTERM, SIGINT, SIGHUP] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { NSApp.terminate(nil) }
            src.resume()
            signalSources.append(src)
        }
        buildMenu()
        buildWindow()

        server.onReady = { [weak self] port in
            self?.webView.load(URLRequest(url: URL(string: "http://127.0.0.1:\(port)/")!))
        }
        server.onFailure = { [weak self] msg in self?.alert(msg) }
        server.start()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        server.stop()
    }

    // MARK: Window

    func buildWindow() {
        let config = WKWebViewConfiguration()
        let ucc = WKUserContentController()
        ucc.add(self, name: "opencoms")
        // Lets the page know it runs inside the app (transparent background, native picker).
        ucc.addUserScript(WKUserScript(
            source: "window.__opencomsNative = true; document.documentElement.classList.add('native');",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        config.userContentController = ucc

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.setValue(false, forKey: "drawsBackground")
        web.underPageBackgroundColor = .clear
        web.allowsMagnification = false
        if #available(macOS 13.3, *) { web.isInspectable = true }
        web.loadHTMLString(Self.bootPage, baseURL: nil)
        webView = web

        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1120, height: 780),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        w.title = "OpenComs"
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        w.isMovableByWindowBackground = false
        w.minSize = NSSize(width: 860, height: 640)
        w.isReleasedWhenClosed = false
        w.delegate = self
        // An empty unified toolbar gives the traffic lights the roomier, modern inset.
        let toolbar = NSToolbar(identifier: "main")
        toolbar.showsBaselineSeparator = false
        w.toolbar = toolbar
        w.toolbarStyle = .unified

        let glass = NSVisualEffectView()
        glass.material = .underWindowBackground
        glass.blendingMode = .behindWindow
        glass.state = .followsWindowActiveState
        w.contentView = glass

        web.translatesAutoresizingMaskIntoConstraints = false
        glass.addSubview(web)
        let drag = TitlebarDragView()
        drag.translatesAutoresizingMaskIntoConstraints = false
        glass.addSubview(drag)
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: glass.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: glass.trailingAnchor),
            web.topAnchor.constraint(equalTo: glass.topAnchor),
            web.bottomAnchor.constraint(equalTo: glass.bottomAnchor),
            drag.leadingAnchor.constraint(equalTo: glass.leadingAnchor, constant: 80),
            drag.trailingAnchor.constraint(equalTo: glass.trailingAnchor),
            drag.topAnchor.constraint(equalTo: glass.topAnchor),
            drag.heightAnchor.constraint(equalToConstant: Self.titlebarHeight - 16),
        ])

        w.setFrameAutosaveName("OpenComsMain")
        if !w.setFrameUsingName("OpenComsMain") { w.center() }
        window = w
        w.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        window.makeKeyAndOrderFront(nil)
        return true
    }

    /// Shown for the second or two before the engine is up.
    static let bootPage = """
    <html><body style="margin:0;height:100vh;display:grid;place-items:center;background:transparent;
    font:500 13px -apple-system;color:rgba(128,128,128,.8);-webkit-user-select:none">
    <div style="display:flex;gap:10px;align-items:center"><div style="width:14px;height:14px;border-radius:50%;
    border:2px solid currentColor;border-right-color:transparent;animation:s 1s linear infinite"></div>Starting…</div>
    <style>@keyframes s{to{transform:rotate(360deg)}}</style></body></html>
    """

    // Open links that leave the local UI in the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        if let url = action.request.url, let host = url.host, host != "127.0.0.1", url.scheme != "about" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    // MARK: Bridge to the page

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let action = body["action"] as? String else { return }
        switch action {
        case "pickFolder": pickFolder()
        case "reveal":
            if let p = body["path"] as? String { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)]) }
        case "openPrivacy": NSWorkspace.shared.open(privacyURL)
        case "notify":
            if !NSApp.isActive, let title = body["title"] as? String { notify(title: title, body: body["body"] as? String ?? "") }
        default: break
        }
    }

    func pickFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false
        panel.prompt = "Sort This Folder"
        panel.message = "Choose a folder. OpenComs will only sort what’s inside it."
        panel.directoryURL = FileManager.default.homeDirectoryForCurrentUser
        panel.beginSheetModal(for: window) { [weak self] response in
            MainActor.assumeIsolated {
                let path = response == .OK ? panel.url?.path : nil
                self?.send(event: "opencoms:picked", detail: path.map { ["path": $0] } ?? ["cancelled": true])
            }
        }
    }

    func send(event: String, detail: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('\(event)', { detail: \(json) }))")
    }

    func notify(title: String, body: String) {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { granted, _ in
            guard granted else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
        }
    }

    // MARK: Menus

    func buildMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem()
        let app = NSMenu()
        app.addItem(withTitle: "About OpenComs", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Hide OpenComs", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let others = app.addItem(withTitle: "Hide Others", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        others.keyEquivalentModifierMask = [.command, .option]
        app.addItem(withTitle: "Show All", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        app.addItem(.separator())
        app.addItem(withTitle: "Quit OpenComs", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appItem.submenu = app
        main.addItem(appItem)

        let editItem = NSMenuItem()
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit
        main.addItem(editItem)

        let windowItem = NSMenuItem()
        let win = NSMenu(title: "Window")
        win.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        win.addItem(withTitle: "Close", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windowItem.submenu = win
        main.addItem(windowItem)
        NSApp.windowsMenu = win

        let helpItem = NSMenuItem()
        let help = NSMenu(title: "Help")
        help.addItem(withTitle: "Grant Full Disk Access…", action: #selector(openPrivacy), keyEquivalent: "")
        help.addItem(withTitle: "Show Logs", action: #selector(showLogs), keyEquivalent: "")
        helpItem.submenu = help
        main.addItem(helpItem)
        NSApp.helpMenu = help

        NSApp.mainMenu = main
    }

    @objc func openPrivacy() { NSWorkspace.shared.open(privacyURL) }
    @objc func showLogs() { NSWorkspace.shared.open(dataDir.appendingPathComponent("logs/server.log")) }

    func alert(_ message: String) {
        let a = NSAlert()
        a.messageText = "OpenComs"
        a.informativeText = message
        a.runModal()
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate()
    app.delegate = delegate
    app.run()
}
