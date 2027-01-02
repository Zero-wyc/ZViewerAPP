import Foundation
import Security
import Capacitor

@objc(CredentialVaultPlugin)
public final class CredentialVaultPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CredentialVaultPlugin"
    public let jsName = "CredentialVault"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "save", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
    ]

    private static let service = "com.zviewer.mobile.server-credentials.v1"
    private static let idRegex = try! NSRegularExpression(pattern: "^[A-Za-z0-9-]{8,64}$")
    private let worker = DispatchQueue(label: "com.zviewer.mobile.credential-vault")

    private func validId(from call: CAPPluginCall) -> String? {
        guard let id = call.getString("id") else { return nil }
        let range = NSRange(location: 0, length: id.utf16.count)
        guard Self.idRegex.firstMatch(in: id, options: [], range: range) != nil else { return nil }
        return id
    }

    // Never specify kSecAttrAccessGroup so sideloaded re-signing uses the default app group.
    private func baseQuery(for id: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: id,
        ]
    }

    @objc public func save(_ call: CAPPluginCall) {
        guard let id = validId(from: call),
              let secret = call.getString("secret"),
              secret.count <= 1024,
              let data = secret.data(using: .utf8) else {
            call.reject("凭据参数无效")
            return
        }
        worker.async {
            let query = self.baseQuery(for: id)
            SecItemDelete(query as CFDictionary)
            var item = query
            item[kSecValueData as String] = data
            item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            let status = SecItemAdd(item as CFDictionary, nil)
            if status == errSecSuccess {
                call.resolve()
            } else {
                call.reject("凭据保存失败 (OSStatus \(status))")
            }
        }
    }

    @objc public func read(_ call: CAPPluginCall) {
        guard let id = validId(from: call) else {
            call.reject("凭据参数无效")
            return
        }
        worker.async {
            var query = self.baseQuery(for: id)
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: AnyObject?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound {
                call.resolve(["secret": ""])
            } else if status == errSecSuccess, let data = result as? Data, let secret = String(data: data, encoding: .utf8) {
                call.resolve(["secret": secret])
            } else {
                call.reject("凭据读取失败 (OSStatus \(status))")
            }
        }
    }

    @objc public func remove(_ call: CAPPluginCall) {
        guard let id = validId(from: call) else {
            call.reject("凭据参数无效")
            return
        }
        worker.async {
            let status = SecItemDelete(self.baseQuery(for: id) as CFDictionary)
            if status == errSecSuccess || status == errSecItemNotFound {
                call.resolve()
            } else {
                call.reject("凭据删除失败 (OSStatus \(status))")
            }
        }
    }
}
