import Foundation
import Capacitor
import Bilicore

@objc(ServerConnectionPlugin)
public final class ServerConnectionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ServerConnectionPlugin"
    public let jsName = "ServerConnection"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "probe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "requestOriginalServer", returnType: CAPPluginReturnPromise),
    ]

    // Keep configure/probe serialized and isolated from concurrent auth requests.
    private let controlQueue = DispatchQueue(label: "com.zviewer.mobile.server-connection.control")
    private let originalServerQueue = DispatchQueue(label: "com.zviewer.mobile.server-connection.original", attributes: .concurrent)

    private static func parseJSONObject(_ raw: String) -> JSObject? {
        guard let data = raw.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [AnyHashable: Any] else {
            return nil
        }
        return JSTypes.coerceDictionaryToJSObject(object)
    }

    @objc public func configure(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let allow = call.getBool("allowUntrustedCertificate") ?? false
        controlQueue.async {
            var error: NSError?
            let raw = MobileConfigureServer(url, allow, &error)
            if let error {
                call.reject("服务器连接策略应用失败", nil, error)
                return
            }
            guard let json = Self.parseJSONObject(raw) else {
                call.reject("服务器连接策略返回无效数据")
                return
            }
            call.resolve(json)
        }
    }

    @objc public func probe(_ call: CAPPluginCall) {
        let url = call.getString("url") ?? ""
        let allow = call.getBool("allowUntrustedCertificate") ?? false
        controlQueue.async {
            var error: NSError?
            let raw = MobileProbeServerWithPolicy(url, allow, &error)
            if let error {
                call.reject("服务器探测失败", nil, error)
                return
            }
            guard let json = Self.parseJSONObject(raw) else {
                call.reject("服务器探测返回无效数据")
                return
            }
            call.resolve(json)
        }
    }

    @objc public func requestOriginalServer(_ call: CAPPluginCall) {
        let baseUrl = call.getString("baseUrl") ?? ""
        let path = call.getString("path") ?? "/"
        let allow = call.getBool("allowUntrustedCertificate") ?? false
        let method = call.getString("method") ?? "GET"
        let body = call.getString("body") ?? ""
        let headersObj = call.getObject("headers")
        var headersJSON = ""
        if let headersObj,
           let data = try? JSONSerialization.data(withJSONObject: headersObj),
           let encoded = String(data: data, encoding: .utf8) {
            headersJSON = encoded
        }
        originalServerQueue.async {
            var error: NSError?
            let raw = MobileRequestServer(baseUrl, path, allow, method, headersJSON, body, &error)
            if let error {
                call.reject("原地址认证请求失败", nil, error)
                return
            }
            guard let json = Self.parseJSONObject(raw) else {
                call.reject("原地址认证请求返回无效数据")
                return
            }
            call.resolve(json)
        }
    }
}
