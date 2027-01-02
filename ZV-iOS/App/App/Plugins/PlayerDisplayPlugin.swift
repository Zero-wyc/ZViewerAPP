import UIKit
import Capacitor

@objc(PlayerDisplayPlugin)
public final class PlayerDisplayPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "PlayerDisplayPlugin"
    public let jsName = "PlayerDisplay"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getBrightness", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBrightness", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPictureInPictureSupport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "enterPictureInPicture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exitPictureInPicture", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "toggleOrientation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setImmersive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unlockOrientation", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSystemBarStyle", returnType: CAPPluginReturnPromise),
    ]

    private var savedBrightness: CGFloat?
    private var overrideBrightness: CGFloat = -1

    private var bridgeController: ZViewerBridgeViewController? {
        bridge?.viewController as? ZViewerBridgeViewController
    }

    private func currentScreen() -> UIScreen? {
        bridge?.viewController?.view.window?.windowScene?.screen
    }

    @objc public func getBrightness(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let current = Double(self.currentScreen()?.brightness ?? 0.5)
            let clamped = max(0.05, min(1.0, current))
            call.resolve([
                "brightness": clamped,
                "override": Double(self.overrideBrightness),
            ])
        }
    }

    @objc public func setBrightness(_ call: CAPPluginCall) {
        guard let value = call.getDouble("brightness"),
              value.isFinite,
              value == -1 || (value >= 0 && value <= 1) else {
            call.reject("Invalid window brightness")
            return
        }
        DispatchQueue.main.async {
            guard let screen = self.currentScreen() else {
                call.resolve()
                return
            }
            if value == -1 {
                if let saved = self.savedBrightness {
                    screen.brightness = saved
                    self.savedBrightness = nil
                }
                self.overrideBrightness = -1
            } else {
                if self.savedBrightness == nil {
                    self.savedBrightness = screen.brightness
                }
                screen.brightness = CGFloat(value)
                self.overrideBrightness = CGFloat(value)
            }
            call.resolve()
        }
    }

    @objc public func getPictureInPictureSupport(_ call: CAPPluginCall) {
        // iOS prefers WebKit's built-in Picture-in-Picture rather than Activity-level PiP.
        call.resolve(["supported": false])
    }

    @objc public func enterPictureInPicture(_ call: CAPPluginCall) {
        call.reject("iOS 使用系统网页画中画，不走原生 Activity 画中画", "UNSUPPORTED")
    }

    @objc public func exitPictureInPicture(_ call: CAPPluginCall) {
        call.resolve()
    }

    @objc public func toggleOrientation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let currentLandscape = self.bridge?.viewController?.view.bounds.width ?? 0 > self.bridge?.viewController?.view.bounds.height ?? 0
            let targetLandscape = call.getBool("isLandscape") ?? !currentLandscape
            let mask: UIInterfaceOrientationMask = targetLandscape ? .landscape : .portrait
            self.bridgeController?.updateOrientationMask(mask)
            call.resolve()
        }
    }

    @objc public func unlockOrientation(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.bridgeController?.updateOrientationMask(.all)
            call.resolve()
        }
    }

    @objc public func setImmersive(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            self.bridgeController?.updateImmersive(enabled)
            call.resolve()
        }
    }

    @objc public func setSystemBarStyle(_ call: CAPPluginCall) {
        let dark = call.getBool("dark") ?? true
        DispatchQueue.main.async {
            self.bridgeController?.updateSystemBarStyle(dark: dark)
            call.resolve()
        }
    }
}
