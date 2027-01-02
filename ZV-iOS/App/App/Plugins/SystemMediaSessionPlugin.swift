import Foundation
import Capacitor

@objc(SystemMediaSessionPlugin)
public final class SystemMediaSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SystemMediaSessionPlugin"
    public let jsName = "SystemMediaSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
    ]

    @objc public func update(_ call: CAPPluginCall) { call.resolve() }
    @objc public func clear(_ call: CAPPluginCall) { call.resolve() }
}
