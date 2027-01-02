import Foundation
import Capacitor

@objc(BilibiliProxyPlugin)
public final class BilibiliProxyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "BilibiliProxyPlugin"
    public let jsName = "BilibiliProxy"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createQr", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pollQr", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelQr", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveQr", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "registerHostMedia", returnType: CAPPluginReturnPromise),
    ]

    private func unsupportedStatus() -> JSObject {
        [
            "supported": false,
            "ready": false,
            "loggedIn": false,
            "proxyUrl": "",
            "sessionVersion": 0,
        ]
    }

    @objc public func start(_ call: CAPPluginCall) { call.resolve(unsupportedStatus()) }
    @objc public func status(_ call: CAPPluginCall) { call.resolve(unsupportedStatus()) }
    @objc public func createQr(_ call: CAPPluginCall) { call.reject("iOS 内置 B 站代理将在阶段 3 启用", "UNSUPPORTED") }
    @objc public func pollQr(_ call: CAPPluginCall) { call.reject("iOS 内置 B 站代理将在阶段 3 启用", "UNSUPPORTED") }
    @objc public func cancelQr(_ call: CAPPluginCall) { call.resolve() }
    @objc public func saveQr(_ call: CAPPluginCall) { call.reject("iOS 内置 B 站代理将在阶段 3 启用", "UNSUPPORTED") }
    @objc public func logout(_ call: CAPPluginCall) { call.resolve(unsupportedStatus()) }
    @objc public func registerHostMedia(_ call: CAPPluginCall) { call.reject("iOS 内置 B 站代理将在阶段 3 启用", "UNSUPPORTED") }
}
