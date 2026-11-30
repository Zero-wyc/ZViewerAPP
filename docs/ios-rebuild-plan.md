# iOS 客户端重构计划

2026-11-30。起点为客户端 `76b26ad` 的 Android / HarmonyOS 2.6.7。当前交付为清理和设计。以下步骤在 macOS 开发阶段实施。本版按代码复核结果补充了播放兼容、平台识别、插件合同和旧客户端可回收资产，并写入下列已定约束。

## 已定约束

| 项目 | 决定 | 直接影响 |
| --- | --- | --- |
| 最低系统 | iOS / iPadOS **27.0**，iPhone 与 iPad，设备仅 ARM64 | iPhone 可用 `ManagedMediaSource`（17.1 起），JASSUB 所需 `OffscreenCanvas` 可用（16.4 起），主动共享只走 ScreenCaptureKit（27.0 起）。`RPBroadcastSampleHandler` 在 iOS 27 已弃用，不做 ReplayKit 广播扩展。 |
| 分发 | 未签名设备 IPA，附加到与 APK/HAP 相同的 `client-vX.Y.Z` Release，用户自行重签侧载。不上 App Store / TestFlight。 | 不依赖重签可能丢失的权限：不用 App Group、共享 Keychain 组、推送、iCloud 或 Associated Domains。后台模式写在 Info.plist 的 `UIBackgroundModes`。Keychain 访问组运行时读取，不固化 Team 前缀。应用内只打开 Release 页面，不下载安装。 |
| 工程目录 | `ZV-iOS/`（大小写精确），`capacitor.config.ts` 中 `ios.path: 'ZV-iOS'` | APFS 默认不区分大小写，会掩盖拼写差异；Git 与 Linux CI 区分大小写。脚本、文档和忽略规则统一写 `ZV-iOS`。 |
| 工具链 | Capacitor 8.5.2（与锁文件 `@capacitor/core` 一致）+ Swift Package Manager，Xcode 27.x（iOS 27 SDK；Capacitor 8 要求 Xcode 26 以上），Node 24，Go 与 gomobile 版本沿用 `scripts/build-bilicore.mjs` 固定的修订 | Capacitor 8 默认仍是 CocoaPods，必须显式 `--packagemanager SPM`。Go XCFramework 和原生 WebRTC 都以二进制目标接入。 |

## 架构决定

选择 **Capacitor + WKWebView + Swift 本地插件**。iPhone 和 iPad 加载仓库根目录生成的 `dist/`，用同一套 React DOM、CSS、路由和房间逻辑。安卓已使用 Capacitor，鸿蒙已证明同一份前端可以接入另一种宿主。旧 Expo/React Native 客户端（`eddb8c5` 移除）需要另写全部页面，本次不再沿用。

“iOS 后端”指安装在手机上的 Swift 适配层。三端继续连接同一个 ZViewer 服务端，使用相同的 HTTP、Socket.IO 和 Piik 协议。Swift 负责系统服务或 WebKit 确实无法满足的媒体能力。Swift 插件与安卓使用相同的 Capacitor 插件名、方法名和字段，前端按“插件是否可用”选择实现，而不是为 iOS 再写一条平台分支。

```mermaid
flowchart TD
  UI["一份 React 界面 · src/main.tsx → App.tsx"] --> Domain["共享房间、权限、音乐、播放同步与 Piik 信令"]
  Domain --> Server["现有 ZViewer 服务端"]
  Domain --> Ports["src/platform · 按插件可用性选择实现"]
  Ports --> Android["Android · Capacitor / Java"]
  Ports --> Harmony["HarmonyOS · ArkWeb / ArkTS"]
  Ports -. 计划 .-> Apple["iOS · Capacitor / Swift"]
  Android --> Go["native/bilicore · 同一份 Go 源码<br/>B站代理 + 证书例外回环通道"]
  Apple -. XCFramework .-> Go
  Apple -. 仅主动共享 .-> RTC["原生 WebRTC（ScreenCaptureKit 帧源）"]
```

## 复用清单

| 工作面 | 直接复用 | iOS 的工作与完成条件 |
| --- | --- | --- |
| 登录、大厅、房间、音乐、设置 | `src/main.tsx` 的 `HashRouter`、`src/App.tsx`、`src/mobile/`、`src/upstream/`、CSS、字体及图标 | 用同一页面树处理 iPhone 安全区、软键盘、横屏和 iPad 分屏。修改一次共享组件即可在三端看到结果。 |
| 登录态、片单、一起看与一起听 | 现有 API、Socket.IO、Zustand store、媒体身份、队列、权限及同步状态机 | Swift 仅上报媒体时钟、系统操作或生命周期事件。房主切片、观众重连、退房时只有一处业务决策。 |
| 连接与凭据 | `serverConnection.ts`、`connectionTransport.ts`、`credentialVault.ts` 的调用语义；证书例外沿用 Go `ConfigureServer` / `ProbeServer`（`native/bilicore/mobile/server_connection.go`） | 公信 HTTPS 不需要 Go 即可跑通。用 Keychain 实现凭据保存、读取和删除。证书例外随 Go XCFramework 接入。测试 IPv6、子路径、跨域、WebSocket 升级、切换账户和回环通道在挂起后的重建。 |
| 播放、弹幕与字幕 | `src/upstream/modules/player/`、`art-player/`、`sync-playback/` 及现有控制栏和字幕层 | iPhone 没有标准 `MediaSource`，见“播放兼容”。先用共享的 `ManagedMediaSource` 适配保住 DASH/FLV/MKV，原生播放器只作为逐格式的最后手段。 |
| B站与本机媒体代理 | `src/platform/bilibiliProxy.ts`、`native/bilicore/core/` 和 `native/bilicore/mobile/` | 从同一 Go 源码为设备和模拟器生成 XCFramework，再由 Swift 封装。保留扫码、Cookie 隔离、Range/HEAD、取消、房主媒体与本机账号边界。绑定失败时暂缓本机解析，`cliOnly` 仍需本人授权。 |
| 系统媒体、权限与设备 | `mediaSession.ts`、`audioRouting.ts`、`playerDisplay.ts`、`permissions.ts` 与生命周期端口 | 先确定 Now Playing 与音频会话的唯一所有者（见“系统音频”）。系统事件回送现有会话，退房解绑。分别验证来电中断、蓝牙切换、恢复播放、方向及前后台。 |
| 语音、投屏与屏幕采集 | `piik-signal/`、`piik-voice/`、`piik-share/`、`ScreenShareNativePort`、观众/房主页面 | 观众接收和语音留在 WKWebView 的 WebRTC。主动共享按 `ScreenShareNativePort` 合同由原生持有采集与 PeerConnection：ScreenCaptureKit `SCContentSharingPicker` / `SCStream` + 原生 WebRTC。WKWebView 没有 `getDisplayMedia`，鸿蒙的网页共享路径不适用。 |
| 关于、版本与外链 | `src/mobile/AboutApp.tsx`、`src/mobile/appUpdates.ts`、`src/platform/appUpdates.ts` | 从宿主读版本。iOS 选择 `.ipa` 资产并只打开 Release 页面，提示需自行签名安装。 |

## 平台识别与能力选择

现状：`getRuntimePlatform()` 只返回 `web` / `android` / `harmony`，平台判断以 `=== 'android'` / `=== 'harmony'` 链分散在 15 个以上文件、约 40 处：`src/platform/` 下的 `serverConnection`、`credentialVault`、`mediaSession`、`playerDisplay`、`lifecycle`、`audioRouting`、`appUpdates`、`bilibiliProxy`、`screenShare`、`roomMicrophoneCoordination`、`webrtcPictureInPicture`，以及 `src/mobile/AboutApp.tsx`、`appUpdates.ts`、`BilibiliAccount.tsx`、`useAppVisibility.ts`、`useScreenShareDisplay.ts`、`src/upstream/hooks/useCliAgent.ts`、`screen-sharing/components/WebrtcWatchPage.tsx`。新平台会静默落到网页行为：

- `credentialVault.ts` 把服务器密码存进内存 `Map`，重启即丢且无报错。
- `serverConnection.ts` 的证书例外直接抛出“此环境不支持证书例外”。
- `src/mobile/appUpdates.ts` 对非安卓一律选 `.hap`，并过滤名称含 `unsigned` 的资产，未签名 IPA 永远不会被提示。
- `isNativeRuntime()` 一旦为真，会同时改变 `danmakuStore` 的弹幕缩放和 `direct-route.ts` 的直链回退。

做法：

1. `RuntimePlatform` 增加 `'ios'`，`runtime.ts` 识别 `Capacitor.getPlatform() === 'ios'`。新增 `isCapacitorNative()`（android 或 ios）与 `hasNativePlugin(name)`（`Capacitor.isPluginAvailable`）。`isGlobalAppearanceRuntime()` 包含 iOS。
2. 调用 Capacitor 插件的分支改为按 `isCapacitorNative()` + 插件可用性选择，安卓行为不变，Swift 插件注册后 iOS 无需再改 TypeScript。只有确属平台差异的文案和入口保留平台判断，例如 `BilibiliAccount.tsx` 的保存二维码说明、`AboutApp.tsx` 的系统名称。
3. 原生宿主上必需的能力缺失时报错，不退回网页实现。`credentialVault.ts` 的内存回退仅限 `web`。
4. `src/mobile/useAppVisibility.ts` 的直接 `@capacitor/app` 调用收回 `src/platform/lifecycle.ts`，iOS 同样使用 `appStateChange`。
5. 新增守卫测试：`src/platform/runtime.ts` 以外出现原始平台比较时必须在白名单内。
6. 上游已有的 iOS 判断会在 WKWebView 中自动生效：`fullscreen-utils.ts` 的 `isIOSDevice()` 让 `WatchTogetherCore`、`WatchTogetherPanel`、`FlvPlayer` 改用 CSS 网页全屏；`useControlBarAutoHide.ts` 按 UA 判断触屏。阶段 1 决定全屏只由一方负责：开启 `WKPreferences.isElementFullscreenEnabled` 与安卓一致，或沿用上游网页全屏；方向统一由 `PlayerDisplay` 处理。配置 `ios.preferredContentMode: 'mobile'`，避免 iPad 默认桌面 UA 绕过移动端判断。

## 原生插件合同

Swift 插件放在 App target 内，由 `ZV-iOS/App/App/` 下的 `CAPBridgeViewController` 子类在 `capacitorDidLoad()` 中 `bridge?.registerPluginInstance(...)` 注册，并在 `Main.storyboard` 中替换控制器类，作用等同安卓 `MainActivity.java`。`jsName` 与安卓 `@CapacitorPlugin(name)` 一致。方法和字段以 `src/platform/` 中的 TypeScript 接口为准，Swift 与 TypeScript 共用脱敏输入输出样例。所有插件名在阶段 1 先注册，未实现的方法返回明确的不支持结果。

| 插件名 | 方法与事件 | 前端入口 | iOS 实现 | 阶段 | 未就绪时 |
| --- | --- | --- | --- | --- | --- |
| `CredentialVault` | `save` / `read` / `remove` | `credentialVault.ts` | Keychain 通用密码项，`ThisDeviceOnly`，默认访问组 | 1 | 报错，连接页说明无法保存 |
| `ServerConnection` | `configure` / `probe` | `serverConnection.ts` | 无例外时原样返回 URL；证书例外和诊断调用 Go `ConfigureServer` / `ProbeServer` | 1（公信 HTTPS）、2（例外） | 证书例外开关禁用并说明 |
| `ExternalLinks` | `open` | `src/platform/appUpdates.ts` | `UIApplication.open` | 1 | 报错 |
| `App`（官方） | `appStateChange`、`getInfo`、`getState`；`backButton` / `minimizeApp` 在 iOS 无对应 | `lifecycle.ts`、`appUpdates.ts`、`useAppVisibility.ts` | `@capacitor/app` | 1 | 返回键监听为空操作 |
| `PlayerDisplay` | `toggleOrientation` / `setImmersive` / `unlockOrientation` / `getBrightness` / `setBrightness` / `setSystemBarStyle`；`getPictureInPictureSupport` / `enterPictureInPicture` / `exitPictureInPicture` | `playerDisplay.ts`、`webrtcPictureInPicture.ts` | `requestGeometryUpdate`、状态栏与 Home 指示条隐藏、`UIScreen.brightness`；画中画优先用 WebKit 视频画中画，`getPictureInPictureSupport` 先返回 false | 1（方向、沉浸、状态栏）、3（亮度、画中画） | 控件隐藏或说明原因 |
| `AudioRouting` | `setMediaOnly` | `audioRouting.ts` | `AVAudioSession` 类别与模式，遵守“系统音频”的所有权规则 | 3 | 空操作 |
| `SystemMediaSession` | `update` / `clear`，事件 `mediaCommand` | `mediaSession.ts` | `MPNowPlayingInfoCenter` + `MPRemoteCommandCenter`，命令携带 `sessionId` | 3 | 由 WebKit 自带媒体会话兜底 |
| `BilibiliProxy` | `start` / `status` / `createQr` / `pollQr` / `cancelQr` / `saveQr` / `logout` / `registerHostMedia` | `bilibiliProxy.ts` | Go XCFramework；`saveQr` 写入相册 | 3 | `supported: false`，界面隐藏本机解析 |
| `ScreenShare` | `ScreenShareNativePort` 全部方法，事件 `screenShareEvent`；另有 `setRoomMicrophoneActive` / `setMicrophonePolicy` | `screenShare.ts`、`roomMicrophoneCoordination.ts` | ScreenCaptureKit + 原生 WebRTC；麦克风协调在共享未启动时为空操作 | 1（`getCapabilities` 返回不支持、协调方法）、4（共享） | 显示现有“此安装包尚未提供原生屏幕共享” |

只向随包页面开放桥，外部网页用系统浏览器打开。`ios.loggingBehavior` 设为 `'none'`，与安卓一致，避免桥参数中的 SDP、ICE 和凭据进入日志。

## 播放兼容

按 WebKit 目前的公开行为，iPhone 只提供 `ManagedMediaSource`，iPad 同时提供 `MediaSource`；阶段 0 在 iOS 27 真机上确认。按 2.6.7 锁文件检查：

| 引擎 | `ManagedMediaSource` | iPhone 影响 |
| --- | --- | --- |
| `hls.js` 1.6 | 已支持 | HLS 可用；也可走 WebKit 原生 HLS |
| `flv.js` | 不支持 | FLV 直播不可用 |
| `@videojs/dash-video` | 不支持 | B站 DASH（分离音视频）不可用 |
| `vendor/playsvideo`、`vendor/mediabunny` | 不支持 | MKV 等重封装播放不可用 |

`nativeQualityPolicy.ts:63`、`codec-capability.ts:13`、`playsvideo-engine.ts:143` 直接读取全局 `MediaSource`，在 iPhone 上会判定为不支持或未知，B站画质策略可能拒绝全部档位。

做法按顺序：

1. **共享适配（首选）。** 在 `src/upstream/modules/player/` 增加统一的 MSE 构造选择：有 `MediaSource` 用它，否则用 `ManagedMediaSource`；挂载前设置 `video.disableRemotePlayback = true`；处理 `startstreaming` / `endstreaming` 及系统主动回收缓冲。上述三处能力探测改用同一入口。`flv.js`、DASH 引擎和 `vendor/playsvideo` 用现有 `patch-package` 或 vendor 方式接入。安卓和鸿蒙仍走 `MediaSource`，行为不变。
2. **原生播放器（仅在 1 对某格式实测失败时）。** AVPlayer 只覆盖 MP4 和 HLS，不能解决 FLV、DASH、MKV。真正的原生兜底需要基于 libav 的播放器（旧客户端用 VLCKit），放在透明 WKWebView 下方并让触摸穿透，控制栏、弹幕和字幕仍是网页叠层，时钟上报现有同步状态机。成本高，须以阶段 1 实测结论为依据单独立项。
3. **后台与画中画。** WKWebView 进入后台会暂停 `<video>`，安卓 `PlaybackWebView` 伪造可见性的做法在 iOS 没有对应。`<audio>` 在 `UIBackgroundModes: audio` 且音频会话为 playback 时可继续。音乐页的视频背景（`PlayerBackgroundLayer.tsx`）和 MV 在后台需暂停或改为纯音频。视频画中画使用 WebKit 自带能力（`allowsPictureInPictureMediaPlayback`）。
4. **字幕。** JASSUB 已强制 Canvas2D worker 渲染，需在真机确认字体加载与性能。

## 连接、ATS 与系统音频

- **页面来源。** 随包页面来源为 `capacitor://localhost`。安卓设置了 `allowMixedContent: true`，说明存在 HTTP 局域网服务器。阶段 1 先实测以下组合再定 ATS：公信 HTTPS 的 REST 与 `wss://`；局域网 `http://` 与 `ws://`；Go 回环 `http://127.0.0.1:<port>`；`getUserMedia` 与 `RTCPeerConnection` 是否处于安全上下文。按结论配置 `NSAllowsLocalNetworking`、`NSAllowsArbitraryLoadsInWebContent` 和 `NSLocalNetworkUsageDescription`，不全局关闭 ATS 或系统信任。证书例外仍限定用户选择的源并可撤销。
- **回环通道生命周期。** iOS 挂起应用后 Go 监听端口可能失效，而 `connectionTransport.ts` 仍保存旧的本地源。回到前台时先重新 `configure` 并重新绑定传输，再恢复 Socket.IO。旧端口的请求必须失败，不能落到其他服务器。
- **Cookie。** WKWebView 使用独立的 `WKHTTPCookieStore`。切换账户或服务器时只清除所选服务器 API / Socket 实际发送的 `access_token` / `refresh_token`，不全局清 Cookie（旧客户端 `ZVServerCookies.swift` 的规则）。
- **系统音频所有权。** WebKit 会为正在播放的媒体元素和 `navigator.mediaSession` 自动发布 Now Playing 并处理远程命令；开启麦克风时会把音频会话切到 playAndRecord。阶段 3 先实测 WebKit 自带行为：够用则 `SystemMediaSession` 在 iOS 只做 `sessionId` 路由；需要原生接管时验证两者不会互相覆盖。`AudioRouting` 不在语音进行中改写 WebKit 设置的类别。

## 旧客户端可回收资产

以下文件可用 `git show eddb8c5~1:<路径>` 取回，作为 Swift 插件和脚本的起点。旧客户端由原生 Socket 直接发信令，新合同由前端转发信令，因此只回收采集、编码、系统集成部分，不回收信令。

| 用途 | 路径 |
| --- | --- |
| Now Playing 与远程命令 | `ZV-iOS/modules/zviewer-native/ios/ZVSystemMedia.swift`、`ZVSystemMediaInputGate.swift` |
| 证书例外回环与 Cookie 隔离 | `ZV-iOS/modules/zviewer-native/ios/ZVServerConnectionTransport.swift`、`ZVServerCookies.swift` |
| B站 Go 桥 | `ZV-iOS/modules/zviewer-native/ios/ZVBiliBridge.*`、`ZVBiliSession.*` |
| 主动共享（iOS 27 采集、旋转、限帧、码率） | `ZV-iOS/modules/zviewer-native/ios/ZVScreenShareCoordinator.swift`、`ZV-iOS/native/screen-share/ZVShareSender.swift`、`ZVShareVideoProcessor.swift`、`ZVShareVideoSettings.swift` |
| IPA 检查与签名诊断 | `ZV-iOS/scripts/inspect-unsigned-ipa.py`、`check-ios-share-signing.py`、`build-unsigned-ios.sh` |
| 经验记录 | `docs/ios-maintenance-architecture.md`（599 行）：竖屏倒置（build36–37）、iPad 拖动分屏未触发尺寸变化、build35 未签名包缺少 App Group 权限、Cookie 隔离、后台音乐恢复的未关闭问题 |

旧客户端主动共享使用 LiveKitWebRTC 144.x，新宿主沿用同一二进制并以 SPM 引入，只用于共享发送。

## 工程与构建

- **目录。** `npx cap add ios --packagemanager SPM` 生成 `ZV-iOS/App/`。Swift 插件放 `ZV-iOS/App/App/Plugins/`，脚本放 `ZV-iOS/scripts/`，Go 产物输出到 `ZV-iOS/App/Frameworks/Bilicore.xcframework`（不入库）。保留生成的 `ZV-iOS/.gitignore`，另行忽略 XCFramework、`ZV-iOS/release-assets/`、DerivedData 与 `xcuserdata/`。
- **脚本。** 在根 `package.json` 增加 `ios:sync`（`npm run build -- --base=./ && cap sync ios`）和 `ios:open`。`scripts/build-bilicore.mjs` 增加 iOS 目标：`gomobile bind -target=ios/arm64,iossimulator/arm64 -iosversion 27.0`，沿用相同修订、`-trimpath` 与 `-ldflags=-s -w`。
- **配置。** `capacitor.config.ts` 增加 `ios: { path: 'ZV-iOS', loggingBehavior: 'none', contentInset: 'never', preferredContentMode: 'mobile' }`，沿用 `webDir: 'dist'`。
- **Info.plist。** `NSMicrophoneUsageDescription`、`NSLocalNetworkUsageDescription`、`NSPhotoLibraryAddUsageDescription`（保存二维码）、`NSScreenCaptureUsageDescription`、`UIBackgroundModes`（`audio`；阶段 4 加 `screen-capture`）、ATS 例外、iPhone/iPad 全方向及 `UIRequiresFullScreen = false`。
- **版本号。** 版本目前在 `ZV-Android/app/build.gradle` 与 `ZV-HarmonyOS/AppScope/app.json5` 各写一份。iOS 的 `MARKETING_VERSION` / `CURRENT_PROJECT_VERSION` 由 `ios:sync` 从 `package.json` 写入，`test:packaging` 校验三端一致。
- **更新入口。** `UpdatePlatform` 增加 `'ios'`：选择 `.ipa`，仅 iOS 允许名称含 `unsigned`，不提供应用内下载，`ExternalLinks.open` 打开 Release 页面。
- **未签名 IPA。** 只在收到发布指示后构建：`xcodebuild archive -project ZV-iOS/App/App.xcodeproj -scheme App -configuration Release -destination generic/platform=iOS CODE_SIGNING_ALLOWED=NO`，将 `App.app` 放入 `Payload/` 压缩为 `ZViewer-iOS-<版本>-unsigned.ipa`，构建后只计算一次 SHA-256。用 `inspect-unsigned-ipa.py` 检查 Bundle ID、版本、最低系统 27.0、ARM64、Info.plist 键、无调试资源和私密字面量。

## Mac 开工顺序

| 阶段 | 交付 | 通过条件 |
| --- | --- | --- |
| 0. 预研 | 建立 SPM 宿主；完成“连接、ATS”的四项组合实测；在 iPhone/iPad 模拟器及一台 iOS 27 真机上测 MP4/H.264/AAC、HLS（hls.js 与原生）、B站 DASH（AVC/HEVC/AV1）、FLV 直播、MKV（HEVC/Opus/ASS）及 JASSUB | 结论写回本文档：ATS 键、每种格式走共享适配还是需要原生播放器、全屏方案。模拟器解码能力与真机不同，格式结论以真机为准。 |
| 1. 宿主、平台识别与登录 | `'ios'` 识别与能力选择改造；全部插件名注册；`CredentialVault`、公信 HTTPS 的 `ServerConnection`、`ExternalLinks`、生命周期、`PlayerDisplay` 方向与沉浸 | 安卓、鸿蒙回归不变。关闭 Vite、断网冷启动后仍显示连接页。联网后用公信 HTTPS 登录，在 iPhone/iPad 模拟器打开大厅、房间、音乐和设置，检查横竖屏、键盘、分屏和返回。重启后凭据仍在，退出后 Keychain 项被删除。 |
| 2. 首个可用版本 | Go XCFramework、证书例外与 HTTP 局域网服务器；聊天、MP4/HLS 视频和音乐播放；未签名 IPA 流水线 | 使用隔离本地服务端和两个不同角色。iOS 与安卓或鸿蒙实际入同一房间，验证登录/退出、播放/暂停、拖动、切集、断网重连、前后台后回环通道重建和权限拒绝。用户重签的 IPA 可在真机安装运行。 |
| 3. 媒体与系统 | `ManagedMediaSource` 适配及阶段 0 确定的格式路径、B站、锁屏、后台音频、音频路由、亮度与画中画 | 在真机记录格式、音轨、首帧和 seek 结果。锁屏跨曲、控制中心、蓝牙、前后台恢复分别验收。WebKit 被挂起时先以真实播放位置恢复房间状态。 |
| 4. 实时通信 | Piik 接收、语音、ScreenCaptureKit 主动共享按顺序启用 | 跨端验证可见画面和双向可闻声音。覆盖授权拒绝、系统停止、旋转、麦克风占用、弱网、后台超过 15 分钟和退房。只开放已通过验收的能力。 |

阶段 0 在 Mac 的客户端仓库根目录操作。先用 `npm ci` 和 `npm run dev` 检查共享页面，再按上文写好 `capacitor.config.ts` 的 `ios` 段：

```sh
npm install --save-exact @capacitor/ios@8.5.2
npm run build -- --base=./
npx cap add ios --packagemanager SPM
npx cap sync ios
npx cap open ios
```

`cap add ios` 只在首次创建时运行。以后更新界面只需执行 `npm run ios:sync`。共享页面日常用 Vite 预览，宿主集成用 Xcode 模拟器，系统媒体、权限和格式用真机验证。实测工具链、部署目标、签名步骤和设备结论写入 `docs/ios-maintenance-architecture.md`。

## 验证与参考

- 共享回归优先使用 `npm run typecheck`、`npm run test:maintenance`、`npm run test:bilibili`、`npm run test:piik`、`npm run test:alignment` 和 `npm run test:packaging`。新增用例：平台比较守卫；iOS 更新选择（`.ipa`、允许 `unsigned`、只开 Release 页）；原生宿主不退回内存凭据；MSE 构造选择与能力探测；`ZV-iOS` 打包内容与三端版本一致；以及 iOS 能力缺失、授权取消、旧回调、Keychain 删除和连接撤销。
- 每阶段记录提交、系统版本、设备、媒体样例、房间角色与结果。分别保存脚本、模拟器、跨端真机的证据。回退未通过的原生能力时保留共享页面和其他工作正常的能力。
- Capacitor：[iOS](https://capacitorjs.com/docs/v8/ios)、[Swift Package Manager](https://capacitorjs.com/docs/v8/ios/spm)、[自定义 Swift 插件](https://capacitorjs.com/docs/v8/ios/custom-code)、[自定义 ViewController](https://capacitorjs.com/docs/v8/ios/viewcontroller)。
- Apple：[AVAudioSession](https://developer.apple.com/documentation/avfaudio/avaudiosession)、[ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit)、[iOS 屏幕采集示例](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-on-ios)、[ManagedMediaSource（MDN）](https://developer.mozilla.org/en-US/docs/Web/API/ManagedMediaSource)。
