import Foundation
import UIKit
import MediaPlayer
import Capacitor

@objc(SystemMediaSessionPlugin)
public final class SystemMediaSessionPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SystemMediaSessionPlugin"
    public let jsName = "SystemMediaSession"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
    ]

    private var activeSessionId = ""
    private var commandsInstalled = false
    private var artworkUrl = ""
    private var artworkGeneration = 0
    private var cachedArtwork: MPMediaItemArtwork?
    private var artworkTask: URLSessionDataTask?

    private func installRemoteCommandsIfNeeded() {
        guard !commandsInstalled else { return }
        commandsInstalled = true
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in
            self?.emitCommand("play")
            return .success
        }
        center.pauseCommand.addTarget { [weak self] _ in
            self?.emitCommand("pause")
            return .success
        }
        center.stopCommand.addTarget { [weak self] _ in
            self?.emitCommand("stop")
            return .success
        }
        center.previousTrackCommand.addTarget { [weak self] _ in
            self?.emitCommand("previoustrack")
            return .success
        }
        center.nextTrackCommand.addTarget { [weak self] _ in
            self?.emitCommand("nexttrack")
            return .success
        }
        center.changePlaybackPositionCommand.addTarget { [weak self] event in
            guard let posEvent = event as? MPChangePlaybackPositionCommandEvent else {
                return .commandFailed
            }
            self?.emitCommand("seekto", position: posEvent.positionTime)
            return .success
        }
    }

    private func emitCommand(_ action: String, position: Double? = nil) {
        guard !activeSessionId.isEmpty else { return }
        var payload: JSObject = [
            "sessionId": activeSessionId,
            "action": action,
        ]
        if let position, position.isFinite, position >= 0 {
            payload["position"] = position
        }
        notifyListeners("mediaCommand", data: payload)
    }

    private func updateCommandAvailability(_ actions: Set<String>) {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = actions.contains("play")
        center.pauseCommand.isEnabled = actions.contains("pause")
        center.stopCommand.isEnabled = actions.contains("stop")
        center.previousTrackCommand.isEnabled = actions.contains("previoustrack")
        center.nextTrackCommand.isEnabled = actions.contains("nexttrack")
        center.changePlaybackPositionCommand.isEnabled = actions.contains("seekto")
    }

    private func loadArtworkIfNeeded(_ rawUrl: String) {
        guard rawUrl != artworkUrl else { return }
        artworkUrl = rawUrl
        artworkGeneration += 1
        let gen = artworkGeneration
        artworkTask?.cancel()
        artworkTask = nil
        cachedArtwork = nil
        guard !rawUrl.isEmpty,
              let url = URL(string: rawUrl),
              let scheme = url.scheme?.lowercased(),
              scheme == "http" || scheme == "https" else {
            return
        }
        let task = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            guard let self, let data, let image = UIImage(data: data) else { return }
            let artwork = MPMediaItemArtwork(boundsSize: image.size) { _ in image }
            DispatchQueue.main.async {
                guard self.artworkGeneration == gen, !self.activeSessionId.isEmpty else { return }
                self.cachedArtwork = artwork
                var info = MPNowPlayingInfoCenter.default().nowPlayingInfo ?? [:]
                info[MPMediaItemPropertyArtwork] = artwork
                MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            }
        }
        artworkTask = task
        task.resume()
    }

    @objc public func update(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId") ?? ""
        guard !sessionId.isEmpty else {
            call.reject("Invalid media session state")
            return
        }
        let title = call.getString("title") ?? ""
        let artist = call.getString("artist") ?? ""
        let album = call.getString("album") ?? ""
        let artwork = call.getString("artwork") ?? ""
        let playing = call.getBool("playing") ?? false
        let position = call.getDouble("position") ?? 0
        let duration = call.getDouble("duration") ?? 0
        let playbackRate = call.getDouble("playbackRate") ?? 1
        let rawActions = (call.getArray("actions") as? [String]) ?? []
        let actionSet = Set(rawActions)

        DispatchQueue.main.async {
            self.installRemoteCommandsIfNeeded()
            self.activeSessionId = sessionId
            self.updateCommandAvailability(actionSet)
            self.loadArtworkIfNeeded(artwork)

            var info: [String: Any] = [
                MPMediaItemPropertyTitle: title,
                MPMediaItemPropertyArtist: artist,
                MPMediaItemPropertyAlbumTitle: album,
                MPNowPlayingInfoPropertyElapsedPlaybackTime: max(0, position),
                MPNowPlayingInfoPropertyPlaybackRate: playing ? playbackRate : 0.0,
            ]
            if duration.isFinite && duration > 0 {
                info[MPMediaItemPropertyPlaybackDuration] = duration
            }
            if let cached = self.cachedArtwork {
                info[MPMediaItemPropertyArtwork] = cached
            }
            MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
            call.resolve()
        }
    }

    @objc public func clear(_ call: CAPPluginCall) {
        let sessionId = call.getString("sessionId") ?? ""
        DispatchQueue.main.async {
            if sessionId.isEmpty || sessionId == self.activeSessionId {
                self.activeSessionId = ""
                self.artworkUrl = ""
                self.artworkGeneration += 1
                self.artworkTask?.cancel()
                self.artworkTask = nil
                self.cachedArtwork = nil
                self.updateCommandAvailability([])
                MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
                MPNowPlayingInfoCenter.default().playbackState = .stopped
            }
            call.resolve()
        }
    }
}
