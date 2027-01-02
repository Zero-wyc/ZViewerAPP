import Foundation
import Capacitor
import ZVMesh

@objc(EasyTierPlugin)
public final class EasyTierPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EasyTierPlugin"
    public let jsName = "EasyTier"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    private let worker = DispatchQueue(label: "com.zviewer.mobile.easytier")
    private static let outputCapacity = 65536

    private static func invokeMesh(op: UInt32, input: String) -> (ok: Bool, text: String) {
        let inputBytes = Array(input.utf8)
        var outBuf = [UInt8](repeating: 0, count: outputCapacity)
        let rc: Int32 = inputBytes.withUnsafeBytes { rawIn in
            let inPtr = rawIn.bindMemory(to: UInt8.self).baseAddress ?? UnsafePointer<UInt8>(bitPattern: 1)!
            return outBuf.withUnsafeMutableBufferPointer { rawOut in
                zvmesh_run(op, inPtr, inputBytes.count, rawOut.baseAddress, outputCapacity)
            }
        }
        let endIdx = outBuf.firstIndex(of: 0) ?? outBuf.count
        let text = String(decoding: outBuf[..<endIdx], as: UTF8.self)
        return (rc == 1, text)
    }

    private static func fallbackStatus(state: String = "stopped", message: String = "") -> JSObject {
        [
            "state": state,
            "available": true,
            "forwardPort": 0,
            "virtualIp": "",
            "message": message,
            "pid": 0,
        ]
    }

    private static func parseStatus(_ raw: String) -> JSObject? {
        guard let data = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [AnyHashable: Any] else {
            return nil
        }
        return JSTypes.coerceDictionaryToJSObject(dict)
    }

    @objc public func status(_ call: CAPPluginCall) {
        worker.async {
            let (ok, text) = Self.invokeMesh(op: 2, input: "{}")
            if ok, let obj = Self.parseStatus(text) {
                call.resolve(obj)
            } else {
                call.resolve(Self.fallbackStatus(state: "error", message: text))
            }
        }
    }

    @objc public func start(_ call: CAPPluginCall) {
        let networkName = call.getString("networkName") ?? ""
        let networkSecret = call.getString("networkSecret") ?? ""
        let peers = (call.getArray("peers") as? [String]) ?? []
        let hostVirtualIP = call.getString("hostVirtualIP") ?? ""
        let hostPort = call.getInt("hostPort") ?? 0
        let listenPort = call.getInt("listenPort")

        var payload: [String: Any] = [
            "networkName": networkName,
            "networkSecret": networkSecret,
            "peers": peers,
            "hostVirtualIP": hostVirtualIP,
            "hostPort": hostPort,
            "hostname": "zviewer-ios",
        ]
        if let listenPort, listenPort > 0 {
            payload["listenPort"] = listenPort
        }
        // Keep config serialization strictly in memory; never log or persist secrets.
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else {
            call.resolve(Self.fallbackStatus(state: "error", message: "组网参数无效"))
            return
        }

        worker.async {
            // Stop any prior stale mesh instance cleanly before starting a fresh one.
            _ = Self.invokeMesh(op: 4, input: "{}")
            let (ok, text) = Self.invokeMesh(op: 5, input: json)
            if ok, let obj = Self.parseStatus(text) {
                call.resolve(obj)
            } else {
                call.resolve(Self.fallbackStatus(state: "error", message: text.isEmpty ? "组网启动失败" : text))
            }
        }
    }

    @objc public func stop(_ call: CAPPluginCall) {
        worker.async {
            let (ok, text) = Self.invokeMesh(op: 4, input: "{}")
            if ok, let obj = Self.parseStatus(text) {
                call.resolve(obj)
            } else {
                call.resolve(Self.fallbackStatus(state: "stopped", message: ""))
            }
        }
    }
}
