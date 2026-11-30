# iOS 客户端重构计划

2026-11-30。起点为客户端 `76b26ad` 的 Android / HarmonyOS 2.6.7。当前交付为清理和设计。以下步骤在 macOS 开发阶段实施。

## 架构决定

选择 **Capacitor + WKWebView + Swift 本地插件**。iPhone 和 iPad 加载仓库根目录生成的 `dist/`，用同一套 React DOM、CSS、路由和房间逻辑。安卓已使用 Capacitor，鸿蒙已证明同一份前端可以接入另一种宿主。沿用 Expo/React Native 会让团队继续维护另一套页面、布局和导航，对本项目收益很小。

“iOS 后端”指安装在手机上的 Swift 适配层。三端继续连接同一个 ZViewer 服务端，使用相同的 HTTP、Socket.IO 和 Piik 协议。Swift 负责系统服务或 WebKit 确实无法满足的媒体能力。

```mermaid
flowchart TD
  UI["一份 React 界面 · src/main.tsx → App.tsx"] --> Domain["共享房间、权限、音乐、播放同步与 Piik 信令"]
  Domain --> Server["现有 ZViewer 服务端"]
  Domain --> Ports["src/platform · 按能力选择实现"]
  Ports --> Android["Android · Capacitor / Java"]
  Ports --> Harmony["HarmonyOS · ArkWeb / ArkTS"]
  Ports -. 计划 .-> Apple["iOS · Capacitor / Swift"]
  Android --> Go["native/bilicore · 同一份 Go 源码"]
  Apple -. 拟按目标架构绑定 .-> Go
```

## 复用清单

| 工作面 | 直接复用 | iOS 的工作与完成条件 |
| --- | --- | --- |
| 登录、大厅、房间、音乐、设置 | `src/main.tsx` 的 `HashRouter`、`src/App.tsx`、`src/mobile/`、`src/upstream/`、CSS、字体及图标 | 用同一页面树处理 iPhone 安全区、软键盘、横屏和 iPad 分屏。修改一次共享组件即可在三端看到结果。 |
| 登录态、片单、一起看与一起听 | 现有 API、Socket.IO、Zustand store、媒体身份、队列、权限及同步状态机 | Swift 仅上报媒体时钟、系统操作或生命周期事件。房主切片、观众重连、退房时只有一处业务决策。 |
| 连接与凭据 | `serverConnection.ts`、`connectionTransport.ts`、`credentialVault.ts` 的调用语义 | 公信 HTTPS 先跑通。用 Keychain 实现凭据保存、读取和删除。测试 IPv6、子路径、跨域、WebSocket 升级及切换账户。局域网权限和 ATS 单独验证，证书例外限定用户选择的源并可撤销。 |
| 播放、弹幕与字幕 | `src/upstream/modules/player/`、`art-player/`、`sync-playback/` 及现有控制栏和字幕层 | 先用内联 `<video playsInline>` 跑 MP4/H.264/AAC 和 HLS。逐项实测 DASH、FLV、MKV、分离音轨及字幕 Worker/WASM。确需原生解码时才接 AVPlayer 等后端，沿用同一控制栏，验证叠层、时钟、seek 和音画同步。 |
| B站与本机媒体代理 | `src/platform/bilibiliProxy.ts`、`native/bilicore/core/` 和 `native/bilicore/mobile/` | 先从同一 Go 源码为设备和模拟器生成 XCFramework，再由 Swift 封装。保留扫码、Cookie 隔离、Range/HEAD、取消、房主媒体与本机账号边界。绑定失败时暂缓本机解析，`cliOnly` 仍需本人授权。 |
| 系统媒体、权限与设备 | `mediaSession.ts`、`audioRouting.ts`、`playerDisplay.ts`、`permissions.ts` 与生命周期端口 | 用 AVAudioSession 协调音乐与通话，用 Now Playing 和远程控制命令接锁屏。系统事件回送现有会话，退房解绑。分别验证来电中断、蓝牙切换、恢复播放、方向及前后台。 |
| 语音、投屏与屏幕采集 | `piik-signal/`、`piik-voice/`、`piik-share/`、`ScreenShareNativePort`、观众/房主页面 | 先做观众接收，再做麦克风双向通话，最后做主动共享。iOS 27 起优先验证 ScreenCaptureKit 系统选择器和采集流。较低系统按部署目标评估 ReplayKit Broadcast Upload Extension。按设备报告视频、麦克风、系统声及后台支持。 |
| 关于、版本与外链 | `src/mobile/AboutApp.tsx`、`src/mobile/appUpdates.ts`、`src/platform/appUpdates.ts` | 从宿主读版本，按 iOS 分发渠道决定入口，避免误展示 APK/HAP 下载。 |

## 平台接入

1. **从能力入口接入。** 在 `src/platform/runtime.ts` 恢复 iOS 宿主识别，并让 `isGlobalAppearanceRuntime()` 选择共享外观。逐项检查只列举 Android/Harmony 的分支，尤其是 `bilibiliProxy.ts`、`screenShare.ts` 和 `AboutApp.tsx`。区分“运行于 iOS”和“该插件可用”，后者由插件注册状态及宿主能力查询决定。
2. **用现有合同写 Swift 插件。** 先接 `CredentialVault.save/read/remove`，再接 `ServerConnection.configure/probe`。沿用前端插件名、字段和事件，为 Swift 与 TypeScript 共用脱敏输入输出样例。设置不可用时让控件展示原因，凭据持久化失败时明确反馈。只向随包页面开放桥，外部网页用系统浏览器打开。
3. **明确谁拥有会话。** Web 端拥有房间、队列和播放意图。原生端拥有音频路由、采集和它启动的播放器。系统播放命令携带 `sessionId` 回送同一个控制器。切房、切源或退后台时按现有取消语义收尾，丢弃旧会话回调，释放监听及采集。把 `src/mobile/useAppVisibility.ts` 的直接 Capacitor 调用收回生命周期端口。
4. **按功能验收复用。** 每个新增页面沿用根目录入口，只有平台实现放进 Swift。每次变更列出共享组件、触及的能力和三端回归结果。代码行占比无法说明登录、同步和媒体路径是否真正共用。

## Mac 开工顺序

| 阶段 | 交付 | 通过条件 |
| --- | --- | --- |
| 1. 宿主与界面 | 用根项目 Node 24、锁文件和 `@capacitor/ios` 创建 Xcode 宿主。配置本地资源、应用标识和设备目标 | 关闭 Vite、断网冷启动后仍显示连接页。联网后用受控数据在 iPhone/iPad 模拟器打开大厅、房间、音乐和设置，检查横竖屏、键盘、分屏和返回。 |
| 2. 首个可用版本 | 完成 HTTPS、凭据、登录、房间、聊天、基础视频及音乐播放 | 使用隔离本地服务端和两个不同角色。iOS 与安卓或鸿蒙实际入同一房间，验证登录/退出、播放/暂停、拖动、切集、断网重连和权限拒绝。 |
| 3. 媒体与系统 | 增加 B站、需要的格式适配、锁屏、后台音频和音频路由 | 在真机上记录格式、音轨、首帧和 seek 结果。锁屏跨曲、控制中心、蓝牙、前后台恢复分别验收。WebKit 被挂起时先以真实播放位置恢复房间状态。 |
| 4. 实时通信 | Piik 接收、语音、主动共享按顺序启用 | 跨端验证可见画面和双向可闻声音。覆盖授权拒绝、系统停止、旋转、麦克风占用、弱网和退房。只开放已通过验收的能力。 |

阶段 1 在 Mac 的客户端仓库根目录操作。先用 `npm ci` 和 `npm run dev` 检查共享页面。建立宿主时，给 `capacitor.config.ts` 添加 `ios.path: 'ZV-iOS'`，沿用 `webDir: 'dist'`。下列版本与此次基线锁文件一致，正式实施时与同一 checkout 的 `@capacitor/core` 对齐。

```sh
npm install --save-exact @capacitor/ios@8.5.2
npm run build -- --base=./
npx cap add ios
npx cap sync ios
npx cap open ios
```

`cap add ios` 只在首次创建时运行。以后更新界面只需重建 `dist/` 并执行 `cap sync ios`。共享页面日常用 Vite 预览，宿主集成用 Xcode 模拟器，系统媒体和权限用真机验证。IPA 按发布指示构建，届时将实测工具链、部署目标、签名步骤和设备结论写入 `docs/ios-maintenance-architecture.md`。

## 验证与参考

- 共享回归优先使用 `npm run typecheck`、`npm run test:maintenance`、`npm run test:bilibili`、`npm run test:piik`、`npm run test:alignment` 和 `npm run test:packaging`。增加 iOS 能力缺失、授权取消、旧回调、Keychain 删除和连接撤销用例。
- 每阶段记录提交、系统版本、设备、媒体样例、房间角色与结果。分别保存脚本、模拟器、跨端真机的证据。回退未通过的原生能力时保留共享页面和其他工作正常的能力。
- 官方接入文档见 [Capacitor iOS](https://capacitorjs.com/docs/v8/ios) 和 [iOS 自定义 Swift 插件](https://capacitorjs.com/docs/v8/ios/custom-code)。
- 系统媒体、主动共享与较低版本兼容参考 [AVAudioSession](https://developer.apple.com/documentation/avfaudio/avaudiosession)、[iOS 屏幕采集示例](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-on-ios) 和 [RPBroadcastSampleHandler 的系统可用性](https://developer.apple.com/documentation/replaykit/rpbroadcastsamplehandler)。
