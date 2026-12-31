# iOS 客户端移植计划

2026-12-31 重写，替换 2026-11-30 的版本。按本地分支 `dev/miuix-ui` 的 `beba4d5` 加未提交的首页改版核对（客户端 2.7.9，服务端 v5.6.1）。旧版以 2.6.7 为起点，可用 `git show beba4d5:docs/ios-rebuild-plan.md` 查看。

## 和旧计划相比变了什么

| 变化 | 影响 |
| --- | --- |
| **开发机是 Intel Mac**，装不了 Xcode 27 | 用 Xcode 26 构建，最低系统由 iOS 27 改为 iOS 26 |
| 登录、恢复、续签改走 `requestOriginalServer`，由原生层单独发请求 | `ServerConnection` 插件多一个必需方法。旧计划“公信 HTTPS 不需要 Go 就能跑通”不再成立，Go 库提前到阶段 1 |
| 安卓和鸿蒙的 HTTPS、HTTP、证书例外都已统一走本机回环通道 | iOS 沿用同一条路径，不再单独做“无例外时原样返回地址” |
| Go 回环服务只接受 `https://localhost` 和 `http://localhost` 来源 | iOS 页面来源是 `capacitor://localhost`，会被 403 拒绝，两处白名单都要加 |
| 新增 EasyTier 自动组网 | 新增 `EasyTier` 插件，放在鸿蒙接入之后。iOS 不能运行子进程，用进程内的库 |
| 新增 Miuix 界面和 HarmonyOS Sans | iOS 直接使用。玻璃效果在 WebKit 上走模糊档；字体要像安卓一样打包 |
| 新增 Twitch 直播、OBS WHIP 推流、MKV 内嵌字幕同步 | 加入播放和跨端验收 |
| `hls.js` 从 1.6 升到 1.7.3 | 已支持 `ManagedMediaSource`，结论不变 |

## 已定约束

| 项目 | 决定 |
| --- | --- |
| 架构 | Capacitor + WKWebView + Swift 插件，加载仓库根目录生成的 `dist/`，和安卓、鸿蒙共用界面与业务代码。不恢复旧 Expo / React Native 客户端 |
| 设备 | iPhone 与 iPad，设备包仅 ARM64 |
| 最低系统 | iOS / iPadOS **26.0**（用户 2026-12-31 确定）。不专门做旧设备测试 |
| 第一版范围 | 除主动共享屏幕外，功能和界面与安卓、鸿蒙版对齐，三端一起发布。观看别人的投屏包含在内。主动共享在发布之后再做 |
| 开工时间 | 共享的新界面全部做完之后。iOS 直接用完成后的界面，不先适配旧界面 |
| 分发 | 未签名 IPA，用户自行重签侧载，不上 App Store / TestFlight。不使用 App Group、共享 Keychain 组、推送、iCloud 等重签后可能失效的权限 |
| 目录 | `ZV-iOS/`（大小写精确），`capacitor.config.ts` 写 `ios.path: 'ZV-iOS'` |
| 工具链 | Capacitor 8.5.2（与锁文件一致）、Swift Package Manager、Node 24；Go 与 gomobile 版本沿用 `scripts/build-bilicore.mjs` |
| 构建时机 | 开发期的模拟器构建按任务进行。设备 IPA 只在用户要求时构建，发布另行确认 |

## 不另建一套

iOS 只补系统接口，不重写页面和业务。2026-12-31 的代码量（不含测试）：

| 部分 | 行数 | iOS 怎么用 |
| --- | --- | --- |
| 共享界面与业务 `src/` | 约 11.0 万 | 直接用同一份构建结果 |
| Go 连接与 B站代理 `native/bilicore/` | 约 3,400 | 同一份源码编译成 iOS 库 |
| 安卓原生代码 | 约 2,900，其中组网约 960、主动共享约 880 | 对应部分用 Swift 重写，这是主要新增工作 |

规则：

1. 不建 iOS 专用页面、专用状态管理和专用播放同步逻辑。界面差异用安全区变量、能力判断和少量样式解决。
2. 要改共享代码时，改动放在 `src/`、`src/platform/` 或 `native/bilicore/`，三端一起受益，不复制到 `ZV-iOS/`。
3. Swift 插件沿用安卓的插件名、方法和字段，只做系统调用，不含房间、权限和同步判断。
4. 组网复用鸿蒙的 Rust 库，不另写一份。
5. 旧 iOS 客户端只取系统集成代码作参考，不带回 React Native 页面。
6. 代码复审时检查：`ZV-iOS/` 里不出现业务逻辑，`src/` 里不出现整页的 iOS 分支。

## 开工条件

2026-12-31 已连上开发用的 macOS 虚拟机实测：

| 项目 | 结果 |
| --- | --- |
| 架构与系统 | `x86_64`，macOS 26.7.5，8 核、32 GB 内存 |
| Xcode | 26.5（17F42），iOS SDK 26.5 |
| 模拟器 | iOS 26.5，iPhone 17 系列、iPhone Air、iPad / mini / Air / Pro 共 11 台，不用另建 |
| 图形 | 支持 Metal 3 |
| 磁盘 | 共 128 GB，剩余约 65 GB |
| 还没装 | Node、Go、Rust；`git` 2.50.1 和 `python3` 已有 |

测试真机是 iOS 27。安装工具前先建虚拟机快照。Node、Go 使用官方安装包并锁定版本，Rust 到阶段 5 再装。`docs/ios-maintenance-architecture.md` 随旧客户端移除，阶段 0 重新建立并写入实际版本。

- 日常开发、模拟器验收和第一版 IPA 都在这台 Mac 上用 Xcode 26 完成，重签后装到 iOS 27 真机。
- 第一版不需要云端 Mac，也不需要为构建上传未发布的代码。
- Go 库和组网库要编译 `x86_64` 模拟器版本，否则模拟器里跑不起来；设备包只带 ARM64。
- Xcode 26 不一定能直接连 iOS 27 真机调试，真机问题要靠应用内脱敏日志定位，阶段 1 就准备好导出入口。

虚拟机有 Metal 加速，模拟器里的界面和模糊应当能正常看，但流畅度、解码能力、蓝牙、锁屏和后台行为仍以真机为准。

## 代码怎么到 Mac

- 提交以 Windows 上的 `ZViewer-client` 为准，Mac 上放一个克隆。两边用 `git bundle` 传递分支，经虚拟机 MCP 的文件上传和下载完成，不经过 GitHub，也不会公开未发布的代码。
- Mac 上生成或修改的 `ZV-iOS/`、Swift 代码在 Mac 提交后取回 Windows 分支，每个阶段至少合并一次。同一时间只在一边改，避免冲突。
- `node_modules`、`dist`、Go 产物、DerivedData 在 Mac 本地生成，不互传。
- 换行符：`.gitattributes` 固定 `*.swift`、`*.sh`、`*.pbxproj`、`*.plist`、`*.storyboard` 为 LF，避免 Windows 改写。
- 签名材料、服务器地址和测试账号不写进仓库、脚本和日志。

## 平台识别

`getRuntimePlatform()` 目前只返回 `web` / `android` / `harmony`，除 `runtime.ts` 外有 20 个文件直接用它，连同 `isNativeRuntime()`、`isGlobalAppearanceRuntime()` 共 36 个文件。iOS 不处理就会静默落到网页行为：

- `credentialVault.ts`：密码只存在内存里，重启就丢，没有报错。
- `serverConnection.ts`：证书例外不可用；`requestOriginalServer` 退回网页 `fetch`，自签名证书无法登录，跨域也取决于服务器配置。
- `appUpdates.ts`：非安卓一律选 `.hap`，并排除名称含 `unsigned` 的文件，未签名 IPA 永远不会被提示。
- `miuix/SettingsPage.tsx`：非鸿蒙一律显示“安卓”。`miuix/useAppUpdate.ts`、`AboutApp.tsx` 把 iOS 判为不支持检查更新。
- `isGlobalAppearanceRuntime()`：为假时整套移动外观、手势和沉浸逻辑都不生效。

做法：

1. `RuntimePlatform` 增加 `'ios'`。新增 `isCapacitorNative()`（安卓或 iOS）和 `hasNativePlugin(name)`；`isGlobalAppearanceRuntime()` 包含 iOS。
2. 调用 Capacitor 插件的分支改为“Capacitor 原生 + 插件可用”，安卓行为不变。只有文案和确实不同的入口保留平台判断。
3. 原生宿主缺少必需能力时报错，不退回网页实现。内存保存密码仅限 `web`。
4. `useAppVisibility.ts` 里直接调用 `@capacitor/app` 的部分收回 `lifecycle.ts`。
5. 新增守卫测试：`runtime.ts` 以外新增平台比较必须登记在白名单。
6. **新增插件合同测试**：逐个比对 TypeScript 调用的方法名，与安卓 `@PluginMethod`、鸿蒙 `bridge-bootstrap.js`、Swift `CAPPluginMethod` 是否一致。`1dce64e` 就因方法名不一致漏过了全部脚本测试。
7. 设置 `ios.preferredContentMode: 'mobile'`，避免 iPad 用桌面 UA。上游的 `isIOSDevice()` 会自动启用网页全屏，阶段 1 决定全屏由网页还是 WebKit 元素全屏负责，只留一方。

## 原生插件

插件放在 `ZV-iOS/App/App/Plugins/`，由 `CAPBridgeViewController` 子类在 `capacitorDidLoad()` 注册，名称、方法、字段与安卓一致。阶段 1 先把全部插件名注册好，没实现的方法返回明确的“不支持”。

| 插件 | 方法 | iOS 实现 | 阶段 |
| --- | --- | --- | --- |
| `CredentialVault` | `save` / `read` / `remove` | Keychain，`ThisDeviceOnly`，默认访问组 | 1 |
| `ServerConnection` | `configure` / `probe` / `requestOriginalServer` | Go `ConfigureServer` / `ProbeServerWithPolicy` / `RequestServer` | 1 |
| `ExternalLinks` | `open` | `UIApplication.open` | 1 |
| `App`（官方） | `appStateChange`、`getInfo`、`getState` | `@capacitor/app`；iOS 没有返回键和退到后台 | 1 |
| `PlayerDisplay` | 方向、沉浸、状态栏、亮度、画中画 | `requestGeometryUpdate`、状态栏与 Home 条、`UIScreen.brightness`；画中画优先用 WebKit 自带 | 1（方向、沉浸、状态栏）、3（其余） |
| `BilibiliProxy` | `start` / `status` / `createQr` / `pollQr` / `cancelQr` / `saveQr` / `logout` / `registerHostMedia` | Go；`saveQr` 写入相册 | 3 |
| `SystemMediaSession` | `update` / `clear`，事件 `mediaCommand` | 先看 WebKit 自带的锁屏控制够不够，不够再用 `MPNowPlayingInfoCenter` | 3 |
| `AudioRouting` | `setMediaOnly` | `AVAudioSession`，语音进行中不改 WebKit 的设置 | 3 |
| `ScreenShare` | `ScreenShareNativePort` 全部方法，`setRoomMicrophoneActive` / `setMicrophonePolicy` | 第一版 `getCapabilities` 返回不支持，界面不显示共享入口；以后用 ScreenCaptureKit + 原生 WebRTC | 1（返回不支持）、6 |
| `EasyTier` | `status` / `start` / `stop` | 进程内 Rust 静态库 | 5 |

`ios.loggingBehavior` 设为 `'none'`，避免 SDP、ICE、令牌进入日志。桥只对随包页面开放，外部网页用系统浏览器打开。

## 连接

- **页面来源。** `native/bilicore/mobile/server_connection.go:165` 和 `mobile.go:148` 的来源白名单加入 `capacitor://localhost`，并加测试；不放开任意来源。服务端可能设置 CORS 白名单，所以所有请求都走回环通道，由 Go 改写 Origin。
- **回环访问。** 页面要访问 `http://127.0.0.1:<端口>` 及其 `ws://`。先实测是否需要 `NSAllowsLocalNetworking`，不全局关闭 ATS。服务器由 Go 连接，不受网页 ATS 限制；访问局域网要写 `NSLocalNetworkUsageDescription`。
- **挂起恢复。** iOS 挂起应用后监听端口可能失效。回到前台先重新 `configure` 并绑定，再恢复 Socket；旧端口的请求必须失败，不能落到别的服务器。
- **Cookie。** 登录现在走隔离请求，不会写入回环通道的 Cookie 仓库。核对投屏票据、媒体等接口是否都已用令牌；该项同时影响安卓和鸿蒙，在界面收尾时一起验证。
- **安全要求。** 密码和刷新令牌只发往原服务器。请求失败不得改走组网。

## 界面

- 直接使用 `src/mobile/miuix/`。`glass.ts` 按 Chromium 版本决定折射档，WebKit 识别为 0，自动落到模糊档；样式已带 `-webkit-` 前缀。WebKit 不支持 `backdrop-filter: url()`，不做折射。
- HarmonyOS Sans 原样打包（约 20.6 MB），附协议；iOS 不使用鸿蒙的字体剔除步骤。
- 检查刘海与灵动岛、Home 条、横屏两侧安全区，`contentInset: 'never'`，由网页的 `safe-area-inset-*` 处理。
- 软键盘：`keyboard.ts` 依赖 `visualViewport` 变矮，这在 iOS 上应当成立，但网页布局高度不会跟着变，要单独检查底栏隐藏、输入框滚动和弹层高度。
- iOS 没有返回键：每个二级页面和弹层都要有看得见的返回或关闭按钮；确认左缘右滑与页面手势是否冲突。
- iPad：分屏、台前调度、旋转后尺寸变化；平板布局直接用共享界面第 6 批的结果。

## 播放

iPhone 只有 `ManagedMediaSource`，没有标准 `MediaSource`；iPad 两者都有。

| 引擎 | iPhone 现状 |
| --- | --- |
| `hls.js` 1.7.3 | 已支持；也可用系统 HLS |
| `flv.js` 1.6.2 | 不支持，FLV 直播不可用 |
| `@videojs/dash-video` 10.0.0-rc.4 | 不支持，B站分离音视频不可用 |
| `vendor/playsvideo`、`vendor/mediabunny` | 不支持，MKV 等重封装不可用 |

直接读取全局 `MediaSource` 的地方：`nativeQualityPolicy.ts:63`、`codec-capability.ts:13`、`playsvideo-engine.ts:99–143`、`vendor/playsvideo/dist/pipeline/codec-probe.js`。

1. **先做共享适配。** 统一选择 MSE 构造：有 `MediaSource` 用它，否则用 `ManagedMediaSource`；挂载前设 `disableRemotePlayback = true`，处理 `startstreaming` / `endstreaming` 和系统主动回收缓冲。上面几处探测改用同一入口，三个引擎用补丁或 vendor 方式接入。安卓、鸿蒙仍走 `MediaSource`。
2. **某格式实测不行再考虑原生播放器。** AVPlayer 解决不了 FLV、DASH、MKV，需要基于 libav 的播放器，成本高，单独立项。
3. **后台。** WKWebView 退后台会暂停视频。音频在后台模式 `audio` 和正确的音频会话下可以继续；音乐页的视频背景在后台要暂停。
4. **字幕。** JASSUB 在真机确认字体加载与性能；MKV 内嵌字幕同步要跨端验证。

## 自动组网

- 复用鸿蒙接入时的 `zvmesh` Rust 库（EasyTier v2.7.2，`no_tun` + 端口转发），换成 C 接口，编译 `aarch64-apple-ios` 和对应的模拟器目标。官方 `easytier-contrib/easytier-ios` 可参考构建脚本，它引入的功能更多，不直接采用。
- 不创建系统隧道，因此预计不需要 VPN 扩展和相应权限；以真机实测为准。
- 配置与安卓一致：只监听 `127.0.0.1:19333–19400`，入站和转发默认拒绝，密钥不进日志。
- 应用挂起后组网会断，回前台要重建；失败时照常走原地址。
- `easyTier.supported()` 以库能加载为准，界面不用改。
- 附 EasyTier 的 LGPL-3.0 与 GPL-3.0 文本、版权声明、对应源码和重新链接方法。静态链接时要提供可重新链接的目标文件，或改用动态 framework。

## 可取回的旧代码

用 `git show eddb8c5~1:<路径>` 取回，只作参考，不回收信令。

| 用途 | 路径 |
| --- | --- |
| 锁屏与远程命令 | `ZV-iOS/modules/zviewer-native/ios/ZVSystemMedia.swift`、`ZVSystemMediaInputGate.swift` |
| B站 Go 桥 | `ZV-iOS/modules/zviewer-native/ios/ZVBiliBridge.*`、`ZVBiliSession.*` |
| 屏幕共享采集、旋转、限帧、码率 | `ZV-iOS/modules/zviewer-native/ios/ZVScreenShareCoordinator.swift`、`ZV-iOS/native/screen-share/ZVShareSender.swift`、`ZVShareVideoProcessor.swift`、`ZVShareVideoSettings.swift` |
| IPA 检查与打包 | `ZV-iOS/scripts/inspect-unsigned-ipa.py`、`build-unsigned-ios.sh`、`check-ios-share-signing.py` |
| 经验记录 | `docs/ios-maintenance-architecture.md`：画面倒置、iPad 分屏、Cookie 隔离、后台音乐恢复 |

原生 WebRTC（旧客户端用 LiveKitWebRTC 144.x）只用于主动共享，阶段 6 才以 SPM 接入，第一版不带。

## 工程与构建

- **首次创建**（只做一次）：

  ```sh
  npm ci
  npm install --save-exact @capacitor/ios@8.5.2
  # 先在 capacitor.config.ts 写好 ios 段
  npm run build -- --base=./
  npx cap add ios --packagemanager SPM
  npx cap sync ios
  ```

- **配置**：`ios: { path: 'ZV-iOS', loggingBehavior: 'none', contentInset: 'never', preferredContentMode: 'mobile' }`。
- **脚本**：根 `package.json` 增加 `ios:sync`、`ios:open`、`native:ios`。`build-bilicore.mjs` 增加 iOS 目标 `-target=ios/arm64,iossimulator/arm64,iossimulator/amd64`，`-iosversion` 与最低系统一致，沿用 `-trimpath` 和 `-ldflags=-s -w`，输出 `ZV-iOS/App/Frameworks/Bilicore.xcframework`，不入库。
- **Info.plist**：麦克风、局域网、相册写入说明，`UIBackgroundModes` 只写 `audio`；屏幕录制说明和 `screen-capture` 到阶段 6 再加，iPhone / iPad 全方向，`UIRequiresFullScreen = false`。
- **版本号**：由 `ios:sync` 从 `package.json` 写入，`test:packaging` 校验三端一致。
- **更新入口**：`UpdatePlatform` 增加 `'ios'`，选 `.ipa`，只有 iOS 允许名称含 `unsigned`，只打开 Release 页面。
- **未签名 IPA**：`xcodebuild archive … CODE_SIGNING_ALLOWED=NO`，装入 `Payload/` 压缩为 `ZViewer-iOS-<版本>-unsigned.ipa`，构建后只算一次 SHA-256，用 `inspect-unsigned-ipa.py` 检查标识、版本、最低系统、架构和敏感内容。

## 阶段与通过条件

| 阶段 | 内容 | 通过条件 |
| --- | --- | --- |
| 0. 环境 | 检查 Mac，打通代码互传 | 模拟器能启动空的 Capacitor 工程；检查结果写入维护文档 |
| 1. 登录与外壳 | 平台识别、全部插件名、Go 库、`ServerConnection`、Keychain、外链、生命周期、方向与沉浸、字体 | 断网冷启动能显示连接页。用公信 HTTPS、自签名 HTTPS、局域网 HTTP 分别登录；重启后密码还在，删除后 Keychain 项消失。新界面各页在 iPhone 和 iPad 模拟器上检查浅色、深色、横竖屏、键盘和分屏。安卓、鸿蒙测试不变 |
| 2. 房间与基本播放 | 房间、聊天、MP4 / HLS 视频、音乐、断网和前后台恢复、IPA 打包脚本 | 用隔离的本机服务端，iOS 与安卓或鸿蒙进同一房间，验证播放、暂停、拖动、切集、重连、审批和退出。用户重签的 IPA 能在真机运行 |
| 3. 媒体与系统 | `ManagedMediaSource`、B站、FLV、Twitch、MKV 与字幕、锁屏、后台音频、音频路由、亮度、画中画 | 真机记录每种格式的画面、声音、首帧和拖动结果。锁屏切歌、控制中心、蓝牙、来电中断分别通过 |
| 4. 语音与观看投屏 | 房间语音、观看别人的投屏 | 跨端看到画面、双向听到声音；覆盖拒绝授权、旋转、弱网、切后台和退房 |
| 5. 自动组网 | 接入 `zvmesh` | 前提是登录安全修改已复审、鸿蒙接入已完成。组网、断网恢复、切后台、退出登录都正常，且密码和刷新令牌没有经过组网 |
| **第一版** | 打包、对照安卓和鸿蒙逐项核对功能与界面 | 除主动共享外没有缺项。用户真机确认后，与安卓、鸿蒙一起按用户指示发布 |
| 6. 主动共享屏幕 | ScreenCaptureKit + 原生 WebRTC | 见下文，另发版本 |

### 主动共享屏幕（最后做）

- 模拟器不能主动共享，全部在用户的 iOS 27 真机上验收。
- 需要 iOS 27 SDK，这台 Mac 编译不了，用 GitHub 的 `xcode-27` 云端 Mac 构建。推送代码前先问用户，并核对当时的收费规则。
- 代码放在单独文件，用 `#if canImport(ScreenCaptureKit)` 加编译器版本判断隔开，运行时再判断 `#available(iOS 27.0, *)`；Xcode 26 构建时返回“不支持”。先用最小工程确认两个版本都能编译。iOS 26 设备不提供这项功能。
- 不做 ReplayKit，它需要额外的扩展和 App Group 权限。

每个阶段单独提交，更新维护文档，分开记录脚本、模拟器和真机的证据。没有真机证据的项目写“未验证”。

## 验证

- 共享回归：`npm run typecheck` 和 `package.json` 里全部 `test:*`。
- 新增用例：平台判断白名单；插件方法合同；iOS 更新选择；不退回内存密码；MSE 选择；Go 来源白名单；三端版本一致。
- 参考：[Capacitor iOS](https://capacitorjs.com/docs/v8/ios)、[Swift Package Manager](https://capacitorjs.com/docs/v8/ios/spm)、[自定义插件](https://capacitorjs.com/docs/v8/ios/custom-code)、[Xcode 版本要求](https://developer.apple.com/support/xcode/)、[Xcode 27 云端 Mac](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md)、[ManagedMediaSource](https://developer.mozilla.org/en-US/docs/Web/API/ManagedMediaSource)、[ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit)。
