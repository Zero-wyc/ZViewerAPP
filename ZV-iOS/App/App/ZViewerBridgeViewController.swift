import UIKit
import WebKit
import Capacitor

/// Maps web requests to bundled files without touching the process working directory.
///
/// Capacitor's own router tests `URL(fileURLWithPath: path).pathExtension`. The start page has an
/// empty path, which Foundation resolves against the working directory. On ios/arm64 the Go runtime
/// (Bilicore) moves that directory from "/" to ".../App.app", so the start page looks like a file with
/// extension "app" and the handler tries to read the `public` directory: nothing loads on real devices.
/// The x86_64 simulator never shows this because Go only does it on arm64.
struct ZViewerRouter: Router {
    var basePath = ""

    func route(for path: String) -> String {
        (path as NSString).pathExtension.isEmpty ? basePath + "/index.html" : basePath + path
    }
}

final class ZViewerBridgeViewController: CAPBridgeViewController {
    private static let darkBackground = UIColor(red: 17.0 / 255.0, green: 20.0 / 255.0, blue: 23.0 / 255.0, alpha: 1.0)
    private var darkSystemBars = true
    private var playerImmersive = false
    private var orientationMask: UIInterfaceOrientationMask = .all
    private var startupWatchdogScheduled = false
    private var startupReloadAttempted = false
    private var fallbackOverlay: UIView?

    override func router() -> Router {
        ZViewerRouter()
    }

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        return config
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Self.darkBackground
        webView?.backgroundColor = Self.darkBackground
        webView?.scrollView.backgroundColor = Self.darkBackground
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        scheduleStartupWatchdogIfNeeded()
    }

    private func scheduleStartupWatchdogIfNeeded() {
        guard !startupWatchdogScheduled else { return }
        startupWatchdogScheduled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 6.0) { [weak self] in
            self?.verifyWebViewMounted()
        }
    }

    private func verifyWebViewMounted() {
        guard let webView else {
            showFallback(detail: "WKWebView 未初始化")
            return
        }
        let currentURL = webView.url?.absoluteString ?? "(nil)"
        webView.evaluateJavaScript("Boolean(document.getElementById('root') && document.getElementById('root').childElementCount > 0)") { [weak self] value, error in
            guard let self else { return }
            let mounted = (value as? Bool) == true && error == nil
            if mounted {
                self.fallbackOverlay?.removeFromSuperview()
                self.fallbackOverlay = nil
                return
            }
            if !self.startupReloadAttempted {
                self.startupReloadAttempted = true
                self.loadWebView()
                DispatchQueue.main.asyncAfter(deadline: .now() + 6.0) { [weak self] in
                    self?.verifyWebViewMounted()
                }
                return
            }
            let detail = error?.localizedDescription ?? "页面未完成渲染（url=\(currentURL)）"
            self.showFallback(detail: detail)
        }
    }

    private func showFallback(detail: String) {
        fallbackOverlay?.removeFromSuperview()
        let overlay = UIView(frame: view.bounds)
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        overlay.backgroundColor = Self.darkBackground

        let stack = UIStackView()
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false

        let titleLabel = UILabel()
        titleLabel.text = "ZViewer 页面加载失败"
        titleLabel.font = .systemFont(ofSize: 20, weight: .semibold)
        titleLabel.textColor = .white

        let detailLabel = UILabel()
        detailLabel.text = detail
        detailLabel.font = .systemFont(ofSize: 13)
        detailLabel.textColor = UIColor(white: 0.75, alpha: 1.0)
        detailLabel.numberOfLines = 0
        detailLabel.textAlignment = .center

        var buttonConfig = UIButton.Configuration.plain()
        buttonConfig.title = "重新加载"
        buttonConfig.baseForegroundColor = UIColor(red: 117.0 / 255.0, green: 213.0 / 255.0, blue: 181.0 / 255.0, alpha: 1.0)
        buttonConfig.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 24, bottom: 10, trailing: 24)
        buttonConfig.background.strokeColor = UIColor(red: 117.0 / 255.0, green: 213.0 / 255.0, blue: 181.0 / 255.0, alpha: 1.0)
        buttonConfig.background.strokeWidth = 1
        buttonConfig.background.cornerRadius = 8
        let retryButton = UIButton(configuration: buttonConfig)
        retryButton.addTarget(self, action: #selector(handleFallbackReload), for: .touchUpInside)

        stack.addArrangedSubview(titleLabel)
        stack.addArrangedSubview(detailLabel)
        stack.addArrangedSubview(retryButton)
        overlay.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: overlay.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: overlay.centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: overlay.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: overlay.trailingAnchor, constant: -24),
        ])
        view.addSubview(overlay)
        fallbackOverlay = overlay
    }

    @objc private func handleFallbackReload() {
        fallbackOverlay?.removeFromSuperview()
        fallbackOverlay = nil
        startupReloadAttempted = false
        loadWebView()
        DispatchQueue.main.asyncAfter(deadline: .now() + 6.0) { [weak self] in
            self?.verifyWebViewMounted()
        }
    }

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(CredentialVaultPlugin())
        bridge?.registerPluginInstance(ServerConnectionPlugin())
        bridge?.registerPluginInstance(ExternalLinksPlugin())
        bridge?.registerPluginInstance(PlayerDisplayPlugin())
        bridge?.registerPluginInstance(BilibiliProxyPlugin())
        bridge?.registerPluginInstance(SystemMediaSessionPlugin())
        bridge?.registerPluginInstance(AudioRoutingPlugin())
        bridge?.registerPluginInstance(ScreenSharePlugin())
        bridge?.registerPluginInstance(EasyTierPlugin())
    }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        orientationMask
    }

    func updateImmersive(_ enabled: Bool) {
        playerImmersive = enabled
        setStatusBarVisible(!enabled)
        setStatusBarStyle((darkSystemBars || playerImmersive) ? .lightContent : .darkContent)
        setNeedsUpdateOfHomeIndicatorAutoHidden()
    }

    func updateSystemBarStyle(dark: Bool) {
        darkSystemBars = dark
        setStatusBarStyle((darkSystemBars || playerImmersive) ? .lightContent : .darkContent)
    }

    func updateOrientationMask(_ mask: UIInterfaceOrientationMask) {
        orientationMask = mask
        setNeedsUpdateOfSupportedInterfaceOrientations()
        if let windowScene = view.window?.windowScene {
            windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
        }
    }
}
