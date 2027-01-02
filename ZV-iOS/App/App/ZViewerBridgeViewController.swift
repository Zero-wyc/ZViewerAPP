import UIKit
import WebKit
import Capacitor

final class ZViewerBridgeViewController: CAPBridgeViewController {
    private var darkSystemBars = true
    private var playerImmersive = false
    private var orientationMask: UIInterfaceOrientationMask = .all

    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.allowsInlineMediaPlayback = true
        config.allowsPictureInPictureMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        return config
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 17.0 / 255.0, green: 20.0 / 255.0, blue: 23.0 / 255.0, alpha: 1.0)
        webView?.isOpaque = false
        webView?.backgroundColor = .clear
        webView?.scrollView.backgroundColor = .clear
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
