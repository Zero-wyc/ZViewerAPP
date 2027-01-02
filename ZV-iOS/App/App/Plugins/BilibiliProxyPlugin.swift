import Foundation
import UIKit
import Photos
import Security
import Capacitor
import Bilicore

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

    private static let cookieService = "com.zviewer.mobile.bilibili-cookie.v1"
    private static let cookieAccount = "default"
    private let worker = DispatchQueue(label: "com.zviewer.mobile.bilibili-proxy")
    private var qrKey = ""
    private var qrImage = ""

    private static func cookieQuery() -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cookieService,
            kSecAttrAccount as String: cookieAccount,
        ]
    }

    private static func saveCookie(_ cookie: String) throws {
        guard let data = cookie.data(using: .utf8) else {
            throw NSError(domain: "BilibiliProxy", code: 1, userInfo: [NSLocalizedDescriptionKey: "无法编码登录状态"])
        }
        let query = cookieQuery()
        SecItemDelete(query as CFDictionary)
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw NSError(domain: "BilibiliProxy", code: Int(status), userInfo: [NSLocalizedDescriptionKey: "无法保存 B 站登录状态"])
        }
    }

    private static func loadCookie() -> String {
        var query = cookieQuery()
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        guard status == errSecSuccess, let data = result as? Data, let cookie = String(data: data, encoding: .utf8) else {
            return ""
        }
        return cookie
    }

    private static func deleteCookie() {
        SecItemDelete(cookieQuery() as CFDictionary)
    }

    private static func parseJSON(_ raw: String) -> [String: Any]? {
        guard let data = raw.data(using: .utf8),
              let dict = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return dict
    }

    private static func toJSObject(_ dict: [String: Any]) -> JSObject {
        JSTypes.coerceDictionaryToJSObject(dict) ?? [:]
    }

    private static func jsonString(from array: [Any]?) -> String {
        guard let array,
              let data = try? JSONSerialization.data(withJSONObject: array),
              let text = String(data: data, encoding: .utf8) else {
            return ""
        }
        return text
    }

    @objc public func start(_ call: CAPPluginCall) {
        worker.async {
            let cookie = Self.loadCookie()
            var error: NSError?
            let raw = MobileStart(cookie, &error)
            if let error {
                call.reject(error.localizedDescription)
                return
            }
            guard let dict = Self.parseJSON(raw) else {
                call.reject("本地代理返回无效状态")
                return
            }
            call.resolve(Self.toJSObject(dict))
        }
    }

    @objc public func status(_ call: CAPPluginCall) {
        worker.async {
            let raw = MobileStatus()
            guard let dict = Self.parseJSON(raw) else {
                call.reject("本地代理返回无效状态")
                return
            }
            call.resolve(Self.toJSObject(dict))
        }
    }

    @objc public func registerHostMedia(_ call: CAPPluginCall) {
        let videoUrl = call.getString("videoUrl") ?? ""
        let audioUrl = call.getString("audioUrl") ?? ""
        let videoBackups = Self.jsonString(from: call.getArray("videoBackupUrls"))
        let audioBackups = Self.jsonString(from: call.getArray("audioBackupUrls"))
        let sessionVersion = call.getInt("sessionVersion") ?? -1
        worker.async {
            var error: NSError?
            let ok = MobileRegisterHostMediaWithBackups(videoUrl, audioUrl, videoBackups, audioBackups, sessionVersion, &error)
            if let error {
                call.reject(error.localizedDescription)
                return
            }
            if !ok {
                call.reject("房主媒体登记失败")
                return
            }
            call.resolve()
        }
    }

    @objc public func createQr(_ call: CAPPluginCall) {
        worker.async {
            var error: NSError?
            let raw = MobileQR(&error)
            if let error {
                call.reject(error.localizedDescription)
                return
            }
            guard let dict = Self.parseJSON(raw),
                  let key = dict["qrcodeKey"] as? String,
                  let image = dict["qrDataUrl"] as? String else {
                call.reject("二维码返回无效数据")
                return
            }
            self.qrKey = key
            self.qrImage = image
            call.resolve(Self.toJSObject(dict))
        }
    }

    @objc public func cancelQr(_ call: CAPPluginCall) {
        worker.async {
            self.qrKey = ""
            self.qrImage = ""
            call.resolve()
        }
    }

    @objc public func pollQr(_ call: CAPPluginCall) {
        let requestedKey = call.getString("key") ?? ""
        worker.async {
            guard !self.qrKey.isEmpty, self.qrKey == requestedKey else {
                call.reject("二维码会话已结束")
                return
            }
            var error: NSError?
            let raw = MobilePollQR(self.qrKey, &error)
            if let error {
                call.reject(error.localizedDescription)
                return
            }
            guard var dict = Self.parseJSON(raw) else {
                call.reject("二维码状态返回无效数据")
                return
            }
            // Strip cookie before returning result to WebView.
            let cookie = (dict.removeValue(forKey: "cookie") as? String) ?? ""
            let loggedIn = (dict["loggedIn"] as? Bool) ?? false
            if loggedIn && !cookie.isEmpty {
                var setErr: NSError?
                let statusRaw = MobileSetCookie(cookie, &setErr)
                if let setErr {
                    call.reject(setErr.localizedDescription)
                    return
                }
                do {
                    try Self.saveCookie(cookie)
                } catch {
                    _ = MobileLogout()
                    call.reject(error.localizedDescription)
                    return
                }
                self.qrKey = ""
                self.qrImage = ""
                if let statusDict = Self.parseJSON(statusRaw) {
                    dict["proxyStatus"] = statusDict
                }
            }
            call.resolve(Self.toJSObject(dict))
        }
    }

    @objc public func logout(_ call: CAPPluginCall) {
        worker.async {
            self.qrKey = ""
            self.qrImage = ""
            Self.deleteCookie()
            let raw = MobileLogout()
            guard let dict = Self.parseJSON(raw) else {
                call.reject("退出登录返回无效状态")
                return
            }
            call.resolve(Self.toJSObject(dict))
        }
    }

    @objc public func saveQr(_ call: CAPPluginCall) {
        worker.async {
            guard !self.qrImage.isEmpty else {
                call.reject("请先获取二维码")
                return
            }
            let base64: String
            if let comma = self.qrImage.firstIndex(of: ",") {
                base64 = String(self.qrImage[self.qrImage.index(after: comma)...])
            } else {
                base64 = self.qrImage
            }
            guard let pngData = Data(base64Encoded: base64, options: .ignoreUnknownCharacters),
                  let image = UIImage(data: pngData) else {
                call.reject("二维码图像解析失败")
                return
            }
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { authStatus in
                guard authStatus == .authorized || authStatus == .limited else {
                    call.reject("没有相册写入权限，请在系统设置中允许添加照片")
                    return
                }
                PHPhotoLibrary.shared().performChanges({
                    PHAssetChangeRequest.creationRequestForAsset(from: image)
                }) { success, error in
                    if success {
                        call.resolve(["saved": true])
                    } else {
                        call.reject(error?.localizedDescription ?? "保存二维码到相册失败")
                    }
                }
            }
        }
    }
}
