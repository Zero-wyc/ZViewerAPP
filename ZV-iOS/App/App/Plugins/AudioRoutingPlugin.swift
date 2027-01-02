import Foundation
import Capacitor

@objc(AudioRoutingPlugin)
public final class AudioRoutingPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AudioRoutingPlugin"
    public let jsName = "AudioRouting"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setMediaOnly", returnType: CAPPluginReturnPromise),
    ]

    @objc public func setMediaOnly(_ call: CAPPluginCall) { call.resolve() }
}
