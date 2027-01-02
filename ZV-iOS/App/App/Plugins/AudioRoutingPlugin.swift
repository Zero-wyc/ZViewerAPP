import Foundation
import UIKit
import AVFoundation
import Capacitor

@objc(AudioRoutingPlugin)
public final class AudioRoutingPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AudioRoutingPlugin"
    public let jsName = "AudioRouting"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setMediaOnly", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTrackChanging", returnType: CAPPluginReturnPromise),
    ]

    private var mediaOnly = false
    private var interruptionObserver: NSObjectProtocol?
    private var trackChangeTask = UIBackgroundTaskIdentifier.invalid
    private var trackChangeTimeout: DispatchWorkItem?

    public override func load() {
        interruptionObserver = NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] notification in
            guard let self, self.mediaOnly else { return }
            guard let typeVal = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: typeVal),
                  type == .ended else {
                return
            }
            self.applyMediaPlaybackCategoryIfSafe()
        }
    }

    deinit {
        if let observer = interruptionObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    private func applyMediaPlaybackCategoryIfSafe() {
        let session = AVAudioSession.sharedInstance()
        // Never override WebKit's voice capture session when room voice is active.
        if session.category == .playAndRecord {
            return
        }
        do {
            try session.setCategory(.playback, mode: .default, options: [.allowAirPlay, .allowBluetoothA2DP])
            try session.setActive(true)
        } catch {
            // Keep playback running even if AVAudioSession rejects transient state changes.
        }
    }

    @objc public func setMediaOnly(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            self.mediaOnly = enabled
            if enabled {
                self.applyMediaPlaybackCategoryIfSafe()
            }
            call.resolve()
        }
    }

    /// Between two tracks nothing plays, so iOS may suspend the app, and with it the loopback
    /// server that streams the next song. A short background task covers that gap.
    @objc public func setTrackChanging(_ call: CAPPluginCall) {
        let changing = call.getBool("changing") ?? false
        DispatchQueue.main.async {
            self.endTrackChange()
            if changing { self.beginTrackChange() }
            call.resolve()
        }
    }

    private func beginTrackChange() {
        trackChangeTask = UIApplication.shared.beginBackgroundTask(withName: "zviewer.track-change") { [weak self] in
            self?.endTrackChange()
        }
        // iOS allows about 30 seconds and terminates apps that overrun.
        let timeout = DispatchWorkItem { [weak self] in self?.endTrackChange() }
        trackChangeTimeout = timeout
        DispatchQueue.main.asyncAfter(deadline: .now() + 25, execute: timeout)
    }

    private func endTrackChange() {
        trackChangeTimeout?.cancel()
        trackChangeTimeout = nil
        guard trackChangeTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(trackChangeTask)
        trackChangeTask = .invalid
    }
}
