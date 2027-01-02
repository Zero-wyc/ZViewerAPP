import Foundation
import Darwin
import Capacitor

@objc(EasyTierPlugin)
public final class EasyTierPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "EasyTierPlugin"
    public let jsName = "EasyTier"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
    ]

    private typealias ZVMeshRunFn = @convention(c) (
        UInt32,
        UnsafePointer<UInt8>?,
        Int,
        UnsafeMutablePointer<UInt8>?,
        Int
    ) -> Int32

    private let worker = DispatchQueue(label: "com.zviewer.mobile.easytier")
    private static let outputCapacity = 65536
    private static let loadLock = NSLock()
    private static var loadedHandle: UnsafeMutableRawPointer?
    private static var loadedFn: ZVMeshRunFn?
    private static var loadErrorMessage: String?

    private static func resolveMeshFunction() -> (fn: ZVMeshRunFn?, error: String?) {
        loadLock.lock()
        defer { loadLock.unlock() }
        if let fn = loadedFn {
            return (fn, nil)
        }
        var candidates: [String] = []
        if let fwURL = Bundle.main.privateFrameworksURL {
            candidates.append(fwURL.appendingPathComponent("ZVMesh.framework/ZVMesh").path)
        }
        candidates.append("@rpath/ZVMesh.framework/ZVMesh")

        var lastErr = "未找到 ZVMesh.framework"
        for path in candidates {
            if let handle = dlopen(path, RTLD_NOW | RTLD_LOCAL) {
                if let sym = dlsym(handle, "zvmesh_run") {
                    let fn = unsafeBitCast(sym, to: ZVMeshRunFn.self)
                    loadedHandle = handle
                    loadedFn = fn
                    loadErrorMessage = nil
                    return (fn, nil)
                }
                lastErr = "ZVMesh.framework 缺少 zvmesh_run 符号"
                dlclose(handle)
            } else if let cErr = dlerror() {
                lastErr = String(cString: cErr)
            }
        }
        loadErrorMessage = lastErr
        return (nil, lastErr)
    }

    private static func invokeMesh(op: UInt32, input: String) -> (ok: Bool, available: Bool, text: String) {
        let (fn, err) = resolveMeshFunction()
        guard let fn else {
            return (false, false, err ?? "ZVMesh.framework 不可用")
        }
        let inputBytes = Array(input.utf8)
        var outBuf = [UInt8](repeating: 0, count: outputCapacity)
        let rc: Int32 = inputBytes.withUnsafeBytes { rawIn in
            let inPtr = rawIn.bindMemory(to: UInt8.self).baseAddress ?? UnsafePointer<UInt8>(bitPattern: 1)!
            return outBuf.withUnsafeMutableBufferPointer { rawOut in
                fn(op, inPtr, inputBytes.count, rawOut.baseAddress, outputCapacity)
            }
        }
        let endIdx = outBuf.firstIndex(of: 0) ?? outBuf.count
        let text = String(decoding: outBuf[..<endIdx], as: UTF8.self)
        return (rc == 1, true, text)
    }

    private static func fallbackStatus(state: String = "stopped", available: Bool = true, message: String = "") -> JSObject {
        [
            "state": state,
            "available": available,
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
            let (ok, available, text) = Self.invokeMesh(op: 2, input: "{}")
            if ok, let obj = Self.parseStatus(text) {
                call.resolve(obj)
            } else {
                call.resolve(Self.fallbackStatus(state: available ? "error" : "unavailable", available: available, message: text))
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
            let (ok, available, text) = Self.invokeMesh(op: 5, input: json)
            if ok, let obj = Self.parseStatus(text) {
                call.resolve(obj)
            } else {
                call.resolve(Self.fallbackStatus(state: available ? "error" : "unavailable", available: available, message: text.isEmpty ? "组网启动失败" : text))
            }
        }
    }

    @objc public func stop(_ call: CAPPluginCall) {
        worker.async {
            let (ok, available, text) = Self.invokeMesh(op: 4, input: "{}")
            if ok, let obj = Self.parseStatus(text) {
                call.resolve(obj)
            } else {
                call.resolve(Self.fallbackStatus(state: "stopped", available: available, message: ""))
            }
        }
    }
}
