// OpenComs menu-bar app.
//
// Starts the local Node server (bundled in Contents/Resources/server), shows the UI in a
// native window, and owns the macOS privacy grant (Full Disk Access) so the server it
// launches can read Documents, Desktop and Downloads. Nothing here talks to the internet.

import AppKit
import ServiceManagement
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

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, WKNavigationDelegate {
    let server = ServerProcess()
    var statusItem: NSStatusItem!
    var window: NSWindow?
    var webView: WKWebView?
    var watchItem: NSMenuItem!
    var loginItem: NSMenuItem!
    var pollTimer: Timer?
    var lastWatchPending = 0
    var watching = false
    var openOnReady = true

    var signalSources: [DispatchSourceSignal] = []

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        // Quit cleanly (and stop the server) on kill/Ctrl-C too, not only from the menu.
        for sig in [SIGTERM, SIGINT, SIGHUP] {
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler { NSApp.terminate(nil) }
            src.resume()
            signalSources.append(src)
        }
        buildStatusItem()
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge]) { _, _ in }

        server.onReady = { [weak self] port in
            guard let self else { return }
            if self.openOnReady { self.openWindow(); self.openOnReady = false } else { self.webView?.reload() }
            self.poll()
        }
        server.onFailure = { [weak self] msg in self?.alert(msg) }
        server.start()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.poll() }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openWindow()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        server.stop()
    }

    // MARK: Menu bar

    func buildStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.image = NSImage(systemSymbolName: "tray.full", accessibilityDescription: "OpenComs")
        statusItem.button?.imagePosition = .imageLeading

        let menu = NSMenu()
        menu.delegate = self
        menu.addItem(withTitle: "Open OpenComs", action: #selector(openWindow), keyEquivalent: "o")
        menu.addItem(withTitle: "Tidy Desktop & Downloads…", action: #selector(openCleanup), keyEquivalent: "")
        menu.addItem(.separator())
        watchItem = menu.addItem(withTitle: "Watch for New Files", action: #selector(toggleWatch), keyEquivalent: "")
        loginItem = menu.addItem(withTitle: "Open at Login", action: #selector(toggleLogin), keyEquivalent: "")
        menu.addItem(withTitle: "Grant Full Disk Access…", action: #selector(openPrivacy), keyEquivalent: "")
        menu.addItem(withTitle: "Show Logs", action: #selector(showLogs), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit OpenComs", action: #selector(quit), keyEquivalent: "q")
        statusItem.menu = menu
    }

    func menuWillOpen(_ menu: NSMenu) {
        watchItem.state = watching ? .on : .off
        loginItem.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }

    @objc func openWindow() { show(route: "") }
    @objc func openCleanup() { show(route: "#/cleanup") }

    func show(route: String) {
        guard let port = server.port else { openOnReady = true; return }
        let url = URL(string: "http://127.0.0.1:\(port)/\(route)")!
        if window == nil {
            let config = WKWebViewConfiguration()
            let web = WKWebView(frame: .zero, configuration: config)
            web.navigationDelegate = self
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1240, height: 820),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                             backing: .buffered, defer: false)
            w.title = "OpenComs"
            w.titlebarAppearsTransparent = true
            w.contentView = web
            w.isReleasedWhenClosed = false
            w.center()
            w.setFrameAutosaveName("OpenComsMain")
            window = w
            webView = web
            web.load(URLRequest(url: url))
        } else if !route.isEmpty {
            webView?.load(URLRequest(url: url))
        }
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: window, queue: .main) { _ in
            MainActor.assumeIsolated { _ = NSApp.setActivationPolicy(.accessory) }
        }
    }

    // Open links that leave the local UI in the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        if let url = action.request.url, url.host != "127.0.0.1", url.scheme != "about" {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    @objc func toggleWatch() {
        api("/api/watch", body: ["enabled": !watching]) { [weak self] json in
            self?.watching = (json?["watching"] as? Bool) ?? false
        }
    }

    @objc func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() }
            else { try SMAppService.mainApp.register() }
        } catch {
            alert("Couldn't change the login setting: \(error.localizedDescription)")
        }
    }

    @objc func openPrivacy() { NSWorkspace.shared.open(privacyURL) }

    @objc func showLogs() {
        NSWorkspace.shared.open(dataDir.appendingPathComponent("logs/server.log"))
    }

    @objc func quit() { NSApp.terminate(nil) }

    // MARK: Status polling and notifications

    func poll() {
        api("/api/status", body: nil) { [weak self] json in
            guard let self, let json else { return }
            self.watching = (json["watching"] as? Bool) ?? false
            let pending = json["pending"] as? [String: Int] ?? [:]
            let watchPending = pending["watch"] ?? 0
            let total = (pending["cleanup"] ?? 0) + watchPending
            self.statusItem.button?.title = total > 0 ? " \(total)" : ""
            if watchPending > self.lastWatchPending { self.notify(new: watchPending - self.lastWatchPending) }
            self.lastWatchPending = watchPending
        }
    }

    func notify(new: Int) {
        let content = UNMutableNotificationContent()
        content.title = "OpenComs"
        content.body = new == 1 ? "A new file is ready to be filed." : "\(new) new files are ready to be filed."
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req)
    }

    func api(_ path: String, body: [String: Any]?, done: @escaping @MainActor ([String: Any]?) -> Void) {
        guard let port = server.port else { done(nil); return }
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)\(path)")!)
        if let body {
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        URLSession.shared.dataTask(with: req) { data, _, _ in
            let json = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
            Task { @MainActor in done(json) }
        }.resume()
    }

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
