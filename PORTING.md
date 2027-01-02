# ZViewer mobile porting guide

The repository root contains the React/Vite client used by the Capacitor Android
host and the HarmonyOS ArkWeb host. The planned iOS host will load the same bundle.

## Shared and native ownership

Shared by the existing Vite client and its native hosts:

- `src/`: login, rooms, Socket.IO, playback, chat, danmaku, subtitles, music, voice
- `public/`: bundled web assets and workers
- `vendor/`: patched media dependencies
- `docs/`: platform maintenance manuals and the iOS rebuild plan
- Vite and TypeScript configuration

Owned by each native host:

- Android: `ZV-Android/` and its Java plugins
- HarmonyOS: `ZV-HarmonyOS/`, an ArkTS/ArkWeb shell that packages `dist/`

Native access from the Vite client goes through `src/platform/`.
Keep direct Capacitor imports within `src/platform/`; verify this boundary
when reviewing shared code and before building both native packages.

## Planned iOS host

Use the root Vite project for UI preview. The macOS implementation sequence and
Swift plugin contracts are in the [iOS rebuild plan](docs/ios-rebuild-plan.md).

## HarmonyOS host contract

Package the same `dist/` in an ArkWeb component. Expose a JavaScriptProxy named
`zviewerNative` with `platform: 'harmony'`. Its optional methods are documented by
`HarmonyNativeBridge` in `src/platform/contracts.ts`:

- `toggleOrientation()`
- `setImmersive(enabled)`
- `unlockOrientation()`
- `setMediaPlaybackPreferred(enabled)`
- `minimizeApp()`
- `requestMicrophonePermission()`

When the system back action should be offered to the page, evaluate:

```js
window.dispatchEvent(new Event('zviewer:native-back'))
```

Keep server protocol and UI behavior in React. Add ArkTS code only for platform
permissions, lifecycle, display, audio session behavior, and capabilities ArkWeb
cannot provide.

## Client interface (Miuix)

`src/mobile/miuix/` holds the client interface: design tokens, glass levels, base
components, layers, the lobby and the appearance page. New interface code goes
there, not into `src/upstream/`. `bridge.css` maps the upstream theme variables to
the new tokens so pages that are not redesigned yet stay readable.

The Miuix interface is the default. Build with `VITE_ZVIEWER_UI=classic` to get the
previous lobby (`src/mobile/ClassicHome.tsx`, `AboutApp.tsx`); remove the switch and
those files once every page is redesigned. The switch only covers the lobby:
watch-together rooms, their settings and the shared controls below no longer have an old look.

`scripts/login-session.test.mjs` runs `App.tsx`, `useConnectionFlow.ts` and
`src/mobile/miuix/` for real and expands those components when it looks for elements.
State the tests rely on belongs in `App.tsx` or the connection hook, because expanded
child components always render with their initial state.

Client-only edits inside `src/upstream/` must be kept when syncing upstream:

| File | Client change |
|---|---|
| `store/themeStore.ts` | `glassEffect` and `backgroundMode` fields, their setters and `partialize` entries; `setBackgroundImage` also returns to image mode; first-run defaults `glassStrength` 0.75 and `glassBlur` 20 |
| `store/danmakuStore.ts` | Default font HarmonyOS Sans; storage version 3 moves only the old default font |
| `modules/room/watch-together/danmakuEngine.ts` | Same default font |
| `components/ui/Button.tsx` | Inline colours read `--zv-btn-*` first; `data-zv-btn`, `data-size` hooks; `md`/`lg` use a minimum height |
| `components/ui/Input.tsx`, `InputNumber.tsx`, `InputPassword.tsx` | `data-zv-input` hook, `aria-invalid`, `zv-label` |
| `components/ui/Switch.tsx`, `Slider.tsx`, `SegmentedToggle.tsx`, `Spinner.tsx` | Drawn with the Miuix markup (`mx-switch`, `mx-slider`, `Seg`, `mx-spin`) |
| `components/ui/Select.tsx`, `Dropdown.tsx` | Menu is the shared `Popup`; `Dropdown` wraps `Select` |
| `components/ui/Modal.tsx` | Back, Escape, scroll lock, focus and the solid style come from `miuix/layers.tsx`; `ConfirmModal` takes an optional `danger`; header, scrim and padding hooks; closing keeps the last content |
| `components/ui/Tag.tsx` | `data-zv-tag` hook, `--zv-tag-bg` |
| `components/ui/message.ts` | Uses the client snackbar when its container is mounted, otherwise the original toast |
| `components/CommentPanel.tsx` | Logic moved into `useRoomComments`, shared with the client chat page; re-pins to the last message when the list is resized |
| `components/ui/RequestNotification.tsx` | Renders into the room notice area when there is one, otherwise the original cards |
| `components/ui/FontPicker.tsx`, `components/VideoPlayer/SettingsPanel.tsx`, `SettingsDialog.tsx`, `MobileDanmakuSettings.tsx`, `SubtitleBrowser.tsx`, `components/VideoStatsMenu.tsx` | JSX rebuilt on the shared rows and sheets; handlers unchanged. The desktop-only side panels are gone |
| `modules/room/watch-together/PlayerControlBar.tsx` | Portrait bar rebuilt; landscape keeps the upstream layout |
| `modules/room/watch-together/WatchTogetherCore.tsx` | Only the settings tab state, two props and one overlay class changed; playback, sync and danmaku are untouched |
| `modules/room/watch-together/DanmakuTrackCard.tsx`, `RealtimeDanmakuCard.tsx`, `modules/room/components/MovieListPanel.tsx`, `RoomInfoPanel.tsx`, `MovieRuntimeSettings.tsx`, `TwitchRouteSettings.tsx`, `BilibiliParseSettings.tsx`, `BilibiliLiveSettings.tsx` | JSX rebuilt; `RoomInfoPanel` saves the password and the viewer limit separately |
| `modules/room/components/MoviePushPanel.tsx` | Renders its own sheet (`open`, `onClose`); the source list, link box, mount pages and account row are new JSX. Resolve, quality, part and submit handlers are unchanged. The source is derived from the open page instead of a dropdown |
| `modules/room/components/BiliSearchModal.tsx`, `TwitchSearchModal.tsx`, `CrawlerSearchModal.tsx`, `modules/room/watch-together/DanmakuSearchModal.tsx` | JSX rebuilt; failures are shown in the page with a retry instead of a toast only |
| `modules/anich/*` | Uses the client `AnimeSourceBrowser`; relative proxy URLs; a version hint for older servers; danmaku is attached by `useAutoAnichDanmaku.ts` when playback starts, not when the episode is added |
| `modules/room/components/AnimeSourceBrowser.tsx`, `modules/emby/EmbyBrowser.tsx`, `modules/jellyfin/JellyfinBrowser.tsx` | One column, no parent pane and no separate multi-select mode; `status`, `sourceError` and `onRetrySource` props |
| `modules/mounts/*`, `modules/server-files/ServerFilesBrowser.tsx`, `modules/webdav/WebDAVBrowser.tsx`, `modules/openlist/OpenListBrowser.tsx`, `modules/ftp/FTPBrowser.tsx` | Shared `FileSheet`; `MountManager` is a sheet opened from the add-movie panel; Jellyfin gets the API key and direct-play fields; a blank password on edit keeps the saved one |
| `components/EpisodeCard.css` | Client colours and sizes |

Not ported because the client no longer uses them: `VideoPlayer/AnimatedSidePanel.tsx`,
`room/components/AutoContinueToggle.tsx`, `AnimeEpisodePicker.tsx`, `PlaybackOptionToggle.tsx`,
`PlaybackOptionButton.tsx` and its CSS, `components/EpisodeViewToggle.tsx`, `FullMediaNameToggle.tsx`,
`components/ui/FullscreenOverlay.tsx`.

Props of these components are unchanged; `scripts/miuix-foundation.test.mjs` checks
the contract. Their look lives in the last section of `miuix/bridge.css`. `Card.tsx`
is untouched and styled there through `.glass-card`. When upstream changes one of
these files, take its new props or behaviour and keep the hooks above.

HarmonyOS Sans must stay unmodified. Both packages ship it through
`public/fonts/harmonyos-sans.css`; the HarmonyOS system face is not used because it
follows the font the user picked in system settings. `pack-web.mjs` leaves the TTF
uncompressed and `Index.ets` serves it straight from rawfile.

`lucide-react` is an alias (vite.config.ts, tsconfig.app.json) for
`src/mobile/miuix/lucide.tsx`, which draws the same names with Material Symbols.
When upstream imports a new icon name, add one line there.

Upstream `modules/anime-browser`, `modules/movie-source/resolver.ts` and
`modules/danmaku/components` live in `modules/room/components`,
`modules/room/watch-together/movie-source-resolver.ts` and
`modules/room/watch-together` here.

## Change workflow

1. Implement product behavior once in shared TypeScript.
2. Extend a contract in `src/platform/contracts.ts` only for a real native need.
3. Implement that contract per host; unsupported optional capabilities degrade safely.
4. Run `npm run build` before syncing native assets, then perform the platform's device acceptance checklist.
5. Test media, microphone, rotation, backgrounding, and safe areas on real devices.
