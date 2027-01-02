import UIKit
import Capacitor

final class ZViewerBridgeViewController: CAPBridgeViewController {
    private var darkSystemBars = true
    private var playerImmersive = false
    private var orientationMask: UIInterfaceOrientationMask = .all

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 17.0 / 255.0, green: 20.0 / 255.0, blue: 23.0 / 255.0, alpha: 1.0)
        webView?.isOpaque = false
        webView?.backgroundColor = .clear
        webView?.scrollView.backgroundColor = .clear
    }

    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(CredentialVaultPlugin())
        bridge?.registerPluginInstance(ServerConnectionPlugin())
        bridge?.registerPluginInstance(ExternalLinksPlugin())
        bridge?.registerPluginInstance(PlayerDisplayPlugin())
        bridge?.registerPluginInstance(BilibiliProxyPlugin())
        bridge?.registerPluginInstance(SystemMediaSessionPlugin())
        bridge?.registerPluginInstance(AudioRoutingPlugin())
        bridge?.registerPluginInstance(ScreenSharePlugin())
    }

    override var prefersStatusBarHidden: Bool {
        playerImmersive
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        (darkSystemBars || playerImmersive) ? .lightContent : .darkContent
    }

    override var prefersHomeIndicatorAutoHidden: Bool {
        playerImmersive
    }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        orientationMask
    }

    func updateImmersive(_ enabled: Bool) {
        playerImmersive = enabled
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
    }

    func updateSystemBarStyle(dark: Bool) {
        darkSystemBars = dark
        setNeedsStatusBarAppearanceUpdate()
    }

    func updateOrientationMask(_ mask: UIInterfaceOrientationMask) {
        orientationMask = mask
        setNeedsUpdateOfSupportedInterfaceOrientations()
        if let windowScene = view.window?.windowScene {
            windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
        }
    }
}
