// HandBrowser.swift: the iPhone and iPad app's hand mouse. iOS lets no app tap inside other
// apps, so the hand mouse works websites instead: a browser inside Hand Tracker (a WKWebView
// filling the screen, the app shrunk to a small picture-in-picture window in a corner showing
// the camera), with the hand-mouse pointer added to every page it opens (web-pc.js's page
// pointer, given by the page as `script`). The page drives it (mobile-bridge.js createHandBrowser):
//
//   open({ url, aspect, script })   shows it full screen and loads url, the app in its corner
//                                   (aspect: the camera picture's width / height, its shape)
//   show({ app })                   the app full screen over the website (true), or back (false)
//   call({ method, args })          window.__htPointer[method](...args) in the page shown
//                                   (pointer, button, wheel, swipe, key, text, where), its result back
//   back(), close(), status() -> { open, app, url, title, loading }
//   layout() -> { screen, browser, app, keyboard }   where each is on the screen (for the self-test)
//   keyboardTest({ height })         the self-test only: a keyboard that high, as iOS tells of one
//   "page" events { open, app, url, title, loading, error }
//
// While the on-screen keyboard is up, the app (and the website) end at its top, so what's being
// typed into is laid out above it rather than behind it.
//
// HandTrackerHost is the app's main screen (SceneDelegate.swift): Capacitor's own screen
// (HandTrackerViewController, with this plugin registered) and the browser behind it. Launched
// with -HTSelfTest <test page> (the build's simulator check), the page runs its self-test on
// that page (phone-link-ui.js).

import UIKit
import WebKit
import Capacitor

class HandTrackerViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(HandBrowserPlugin())
        // Remote recording on another computer (RemoteLink.swift): over the network, and over Bluetooth.
        bridge?.registerPluginInstance(RigLinkPlugin())
        bridge?.registerPluginInstance(BtLinkPlugin())
        // The Pis running Cluster's service (RemoteLink.swift), for Cluster's own app.
        bridge?.registerPluginInstance(ClusterPlugin())
        // This iPhone as a member of the cluster (ClusterMember.swift): only the Cluster app has the Python it needs.
        bridge?.registerPluginInstance(MemberPlugin())
        // ...and its FTP link to a Pi's shared folders (ClusterFtp.swift).
        bridge?.registerPluginInstance(FtpPlugin())
        // Remote recording on this device itself (RigServer.swift, RigBluetooth.swift).
        bridge?.registerPluginInstance(RigServerPlugin())
        // Cluster Call's calls, for Cluster Call's own app (RemoteLink.swift's ClusterCallPlugin: it listens once its page says hello).
        bridge?.registerPluginInstance(ClusterCallPlugin())
        // Full screen for a call or a camera (ScreenPlugin, below).
        bridge?.registerPluginInstance(ScreenPlugin())
        // 3D Models (ModelCapture.swift): a model in AR Quick Look, and Apple's Object Capture making one on this device.
        bridge?.registerPluginInstance(ModelARPlugin())
        bridge?.registerPluginInstance(ObjectCapturePlugin())
        let args = ProcessInfo.processInfo.arguments
        if let i = args.firstIndex(of: "-HTSelfTest") {
            let page = i + 1 < args.count ? args[i + 1] : ""
            let json = (try? JSONSerialization.data(withJSONObject: [page])).flatMap { String(data: $0, encoding: .utf8) } ?? "[\"\"]"
            webView?.configuration.userContentController.addUserScript(
                WKUserScript(source: "window.__htSelfTest = \(json)[0] || true;", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
    }
}

// The app's screen: the app (Capacitor's page) on top, the hand browser behind it while a
// website is open. With one open the browser fills the screen and the app is a small window in
// a corner, the camera picture's shape, which moves to the other side when the hand-mouse
// pointer comes near it (as the iPhone's own picture in picture does) and can be dragged to
// another corner.
class HandTrackerHost: UIViewController, UIGestureRecognizerDelegate {
    let app = HandTrackerViewController()
    private(set) var browser: WKWebView?
    private(set) var appFull = true // the app fills the screen (no website open, or the app shown over it)
    var aspect: CGFloat = 0.75 // the camera picture's width / height
    private var right = true, bottom = false // the small window's corner
    private var dragging = false
    private lazy var drag = UIPanGestureRecognizer(target: self, action: #selector(dragged(_:)))
    // How much of the screen's bottom the on-screen keyboard covers (0 without one): the app and
    // the website end where it starts, so a box being typed into is laid out above it rather than
    // behind it (iOS doesn't shrink a web view for its keyboard itself).
    private(set) var keyboard: CGFloat = 0

    override func loadView() {
        view = UIView()
        view.backgroundColor = .black
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        addChild(app)
        view.addSubview(app.view)
        app.didMove(toParent: self)
        drag.delegate = self
        drag.isEnabled = false
        app.view.addGestureRecognizer(drag)
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
        center.addObserver(self, selector: #selector(keyboardChanged(_:)), name: UIResponder.keyboardWillHideNotification, object: nil)
    }

    // The keyboard coming, going or changing size (its suggestions bar, another language's): the
    // part of the screen it covers, followed as it moves. A floating or undocked keyboard (iPad)
    // covers no strip of the bottom: nothing changes for it.
    @objc private func keyboardChanged(_ note: Notification) {
        let info = note.userInfo ?? [:]
        let seconds = (info[UIResponder.keyboardAnimationDurationUserInfoKey] as? NSNumber)?.doubleValue ?? 0.25
        var covered: CGFloat = 0
        if note.name != UIResponder.keyboardWillHideNotification,
           let end = (info[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue, !end.isEmpty {
            let screen = view.window?.windowScene?.screen.coordinateSpace ?? UIScreen.main.coordinateSpace
            let k = view.convert(end, from: screen)
            if k.maxY >= view.bounds.maxY - 1 { covered = max(0, min(view.bounds.height, view.bounds.maxY - k.minY)) }
        }
        setKeyboard(covered, seconds)
    }

    func setKeyboard(_ covered: CGFloat, _ seconds: TimeInterval = 0.25) {
        guard abs(covered - keyboard) > 0.5 else { return }
        keyboard = covered
        animate(seconds)
    }

    override var childForStatusBarStyle: UIViewController? { app }
    override var childForStatusBarHidden: UIViewController? { app }
    override var childForHomeIndicatorAutoHidden: UIViewController? { app }
    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { app.supportedInterfaceOrientations }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        if !dragging { place() }
    }

    // The website: below the status bar, to the bottom of the screen (or the keyboard's top).
    private func browserFrame() -> CGRect {
        let top = view.safeAreaInsets.top
        return CGRect(x: 0, y: top, width: view.bounds.width, height: max(0, view.bounds.height - top - keyboard))
    }

    // The app's small window: about a tenth of the screen, in its corner (a bottom one above the
    // keyboard while it's up).
    private func pipFrame() -> CGRect {
        let b = view.bounds, safe = view.safeAreaInsets, gap: CGFloat = 10
        let a = max(0.45, min(aspect, 2.2))
        let w = max(120, (b.width * b.height * 0.09 * a).squareRoot())
        let h = w / a
        let x = right ? b.width - safe.right - gap - w : safe.left + gap
        let y = bottom ? max(safe.top + gap, b.height - max(safe.bottom, keyboard) - gap - h) : safe.top + gap
        return CGRect(x: x, y: y, width: w, height: h)
    }

    private func place() {
        if let w = browser {
            w.frame = browserFrame()
            w.isHidden = appFull
        }
        let pip = browser != nil && !appFull
        let full = CGRect(x: 0, y: 0, width: view.bounds.width, height: max(0, view.bounds.height - keyboard))
        app.view.frame = pip ? pipFrame() : full
        app.view.layer.cornerRadius = pip ? 12 : 0
        app.view.layer.borderWidth = pip ? 1 : 0
        app.view.layer.borderColor = UIColor(white: 1, alpha: 0.6).cgColor
        app.view.clipsToBounds = pip
        drag.isEnabled = pip
    }

    private func animate(_ seconds: TimeInterval = 0.25) {
        UIView.animate(withDuration: seconds, delay: 0, options: [.beginFromCurrentState, .curveEaseInOut]) { self.place() }
    }

    // A website shown full screen, the app in its corner.
    func show(_ web: WKWebView) {
        if browser !== web {
            browser?.removeFromSuperview()
            browser = web
            view.insertSubview(web, belowSubview: app.view)
            web.frame = browserFrame()
        }
        appFull = false
        animate()
    }

    // The app full screen over the website (kept behind it), or back in its corner.
    func showApp(_ full: Bool) {
        appFull = full || browser == nil
        animate()
    }

    func closeBrowser() {
        browser?.removeFromSuperview()
        browser = nil
        appFull = true
        animate()
    }

    // The hand-mouse pointer (a share of the website's width and height): near the small
    // window, the window goes to the other side.
    func pointer(nx: CGFloat, ny: CGFloat) {
        guard let w = browser, !appFull, !dragging else { return }
        let p = CGPoint(x: w.frame.minX + nx * w.frame.width, y: w.frame.minY + ny * w.frame.height)
        if pipFrame().insetBy(dx: -24, dy: -24).contains(p) {
            right.toggle()
            animate(0.2)
        }
    }

    // Dragged with a finger: it goes to the corner nearest where it's let go.
    @objc private func dragged(_ g: UIPanGestureRecognizer) {
        let v: UIView = app.view
        switch g.state {
        case .began:
            dragging = true
        case .changed:
            let t = g.translation(in: view)
            v.center = CGPoint(x: v.center.x + t.x, y: v.center.y + t.y)
            g.setTranslation(.zero, in: view)
        default:
            dragging = false
            right = v.center.x > view.bounds.midX
            bottom = v.center.y > view.bounds.midY
            animate()
        }
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        return true
    }

    func layout() -> [String: Any] {
        let r = { (f: CGRect) -> [Double] in [f.minX, f.minY, f.width, f.height].map { Double($0) } }
        var out: [String: Any] = ["screen": [Double(view.bounds.width), Double(view.bounds.height)], "app": r(app.view.frame), "keyboard": Double(keyboard)]
        if let w = browser, !w.isHidden { out["browser"] = r(w.frame) } else { out["browser"] = NSNull() }
        return out
    }
}

@objc(HandBrowserPlugin)
public class HandBrowserPlugin: CAPPlugin, CAPBridgedPlugin, WKNavigationDelegate {
    public let identifier = "HandBrowserPlugin"
    public let jsName = "HandBrowser"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "call", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "back", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "layout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "keyboardTest", returnType: CAPPluginReturnPromise),
    ]

    private var web: WKWebView?
    private var script = ""
    private var lastError = ""

    private var host: HandTrackerHost? {
        return bridge?.viewController?.parent as? HandTrackerHost
    }

    private func state() -> [String: Any] {
        let app = host?.appFull ?? true
        guard let w = web else { return ["open": false, "app": true, "url": "", "title": "", "loading": false, "error": lastError] }
        return ["open": true, "app": app, "url": w.url?.absoluteString ?? "", "title": w.title ?? "", "loading": w.isLoading, "error": lastError]
    }

    private func tell() {
        notifyListeners("page", data: state())
    }

    @objc func open(_ call: CAPPluginCall) {
        guard let text = call.getString("url"), let url = URL(string: text),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else {
            call.reject("That isn't a web address (http:// or https://).")
            return
        }
        let aspect = call.getDouble("aspect") ?? 0
        if let s = call.getString("script"), !s.isEmpty { script = s }
        DispatchQueue.main.async {
            guard let host = self.host else {
                call.reject("The app isn't ready yet.")
                return
            }
            if self.web == nil {
                let config = WKWebViewConfiguration()
                config.allowsInlineMediaPlayback = true
                config.mediaTypesRequiringUserActionForPlayback = []
                let content = WKUserContentController()
                content.addUserScript(WKUserScript(source: self.script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
                config.userContentController = content
                let w = WKWebView(frame: .zero, configuration: config)
                w.navigationDelegate = self
                w.allowsBackForwardNavigationGestures = true
                w.backgroundColor = .white
                // A box the hand mouse clicks into brings up the keyboard, as a tap does.
                w.capacitor.setKeyboardShouldRequireUserInteraction(false)
                self.web = w
            }
            if let w = self.web {
                if aspect > 0 { host.aspect = CGFloat(aspect) }
                host.show(w)
                self.lastError = ""
                w.load(URLRequest(url: url))
            }
            call.resolve(self.state())
            self.tell()
        }
    }

    @objc func show(_ call: CAPPluginCall) {
        let app = call.getBool("app") ?? false
        DispatchQueue.main.async {
            self.host?.showApp(app)
            call.resolve(self.state())
            self.tell()
        }
    }

    // The page pointer's methods, with their arguments as JSON (so nothing is pasted into code).
    @objc func call(_ call: CAPPluginCall) {
        let method = call.getString("method") ?? ""
        let allowed: Set<String> = ["pointer", "button", "wheel", "swipe", "key", "text", "where"]
        guard allowed.contains(method) else {
            call.reject("Unknown pointer call.")
            return
        }
        var args: [Any] = []
        if let json = call.getString("args"), let data = json.data(using: .utf8),
           let list = try? JSONSerialization.jsonObject(with: data) as? [Any] {
            args = list
        }
        DispatchQueue.main.async {
            guard let w = self.web else {
                call.reject("Open a website in the hand browser first.")
                return
            }
            if method == "pointer", args.count >= 2, let nx = args[0] as? NSNumber, let ny = args[1] as? NSNumber {
                self.host?.pointer(nx: CGFloat(nx.doubleValue), ny: CGFloat(ny.doubleValue))
            }
            let js = "const p = window.__htPointer; if (!p) throw new Error('The page is still loading.'); return await p[method](...args);"
            w.callAsyncJavaScript(js, arguments: ["method": method, "args": args], in: nil, in: .page) { result in
                switch result {
                case .success(let value):
                    if value is NSNull {
                        call.resolve([:])
                    } else {
                        call.resolve(["value": value])
                    }
                case .failure(let error):
                    call.reject(error.localizedDescription)
                }
            }
        }
    }

    @objc func back(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let w = self.web, w.canGoBack { w.goBack() }
            call.resolve(self.state())
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.host?.closeBrowser()
            self.web = nil
            call.resolve(self.state())
            self.tell()
        }
    }

    @objc func status(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve(self.state())
        }
    }

    @objc func layout(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let host = self.host else {
                call.reject("The app isn't ready yet.")
                return
            }
            call.resolve(host.layout())
        }
    }

    // The build's simulator check only (launched with -HTSelfTest): a keyboard this high (0: none),
    // told the way iOS tells of its own (the simulator shows none while a computer's keyboard is
    // connected), then where everything is.
    @objc func keyboardTest(_ call: CAPPluginCall) {
        guard ProcessInfo.processInfo.arguments.contains("-HTSelfTest") else {
            call.reject("Only for the build's own check.")
            return
        }
        let height = CGFloat(call.getDouble("height") ?? 0)
        DispatchQueue.main.async {
            guard let host = self.host else {
                call.reject("The app isn't ready yet.")
                return
            }
            let screen = host.view.window?.windowScene?.screen.bounds ?? UIScreen.main.bounds
            let end = CGRect(x: 0, y: screen.height - height, width: screen.width, height: height)
            NotificationCenter.default.post(name: height > 0 ? UIResponder.keyboardWillChangeFrameNotification : UIResponder.keyboardWillHideNotification,
                                            object: nil, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: end),
                                                                    UIResponder.keyboardAnimationDurationUserInfoKey: NSNumber(value: 0)])
            host.view.layoutIfNeeded()
            call.resolve(host.layout())
        }
    }

    public func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        tell()
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        tell()
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        lastError = error.localizedDescription
        tell()
    }

    public func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        lastError = error.localizedDescription
        tell()
    }
}

// Full screen for a call or a camera (screen-modes.js, the user 2026-11-27: "make a fullscreen mode as well as picture in
// picture to use over other apps"): the status bar hidden, or back (HandTrackerHost passes it to this screen). Picture-in-
// picture is the page's own here: WebKit's, of a video, playing on over other apps (the app's background audio mode, in
// Info.plist); the iPhone stops this app's camera meanwhile (an app needs Apple's approval to keep it).
@objc(ScreenPlugin)
public class ScreenPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScreenPlugin"
    public let jsName = "Screen"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "fullScreen", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
    ]
    private var full = false

    @objc func fullScreen(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        full = on
        bridge?.statusBarVisible = !on
        call.resolve(["on": on])
    }

    @objc func state(_ call: CAPPluginCall) {
        call.resolve(["pipSupported": false, "inPip": false, "fullScreen": full])
    }
}
