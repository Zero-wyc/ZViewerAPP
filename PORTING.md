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

## Change workflow

1. Implement product behavior once in shared TypeScript.
2. Extend a contract in `src/platform/contracts.ts` only for a real native need.
3. Implement that contract per host; unsupported optional capabilities degrade safely.
4. Run `npm run build` before syncing native assets, then perform the platform's device acceptance checklist.
5. Test media, microphone, rotation, backgrounding, and safe areas on real devices.
