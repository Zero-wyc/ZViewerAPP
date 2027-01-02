import Foundation
import Capacitor

@objc(ScreenSharePlugin)
public final class ScreenSharePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ScreenSharePlugin"
    public let jsName = "ScreenShare"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getCapabilities", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "resume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAudioOptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVideoOptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getConnectionStats", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "createOffer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAnswer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "addIceCandidate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removePeer", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRoomMicrophoneActive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setMicrophonePolicy", returnType: CAPPluginReturnPromise),
    ]

    @objc public func getCapabilities(_ call: CAPPluginCall) {
        call.resolve([
            "video": false,
            "microphone": false,
            "systemAudio": false,
            "background": false,
            "experimental": true,
            "reason": "当前 iOS 版本暂不支持主动共享屏幕，可正常观看他人投屏。",
        ])
    }

    private func rejectUnsupported(_ call: CAPPluginCall) {
        call.reject("当前 iOS 版本暂不支持主动共享屏幕", "unsupported")
    }

    @objc public func start(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func stop(_ call: CAPPluginCall) { call.resolve() }
    @objc public func pause(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func resume(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func setAudioOptions(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func setVideoOptions(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func getConnectionStats(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func createOffer(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func setAnswer(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func addIceCandidate(_ call: CAPPluginCall) { rejectUnsupported(call) }
    @objc public func removePeer(_ call: CAPPluginCall) { call.resolve() }
    @objc public func setRoomMicrophoneActive(_ call: CAPPluginCall) { call.resolve() }
    @objc public func setMicrophonePolicy(_ call: CAPPluginCall) { call.resolve() }
}
