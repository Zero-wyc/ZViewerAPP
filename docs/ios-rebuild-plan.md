# iOS 客户端移植计划

2027-01-02 更新。按已发布的客户端 2.8.0（`dbe080b`）逐项核对代码；同日本地代码又对齐了服务端 v5.6.3，iOS 从对齐后的提交开始。上一版以 2.7.9 为起点，可用 `git show dbe080b:docs/ios-rebuild-plan.md` 查看。

## 现在的起点

安卓和鸿蒙 2.8.0 已于 2027-01-01 发布，iOS 可以开工。

| 变化 | 对 iOS 的影响 |
| --- | --- |
| Miuix 界面全部换完，登录修复已合并 | 直接使用，不再等待界面。`ClassicHome.tsx` 是遗留代码，不适配 |
| 2.8.0 源码已在公开仓库 `main` | Mac 先从 GitHub 克隆，再用 `git bundle` 补上未发布的提交（目前是服务端 v5.6.3 对齐） |
| 已有插件合同测试 `scripts/connection-contract.test.mjs` | 扩展它来检查 Swift，不新建 |
| 鸿蒙组网库源码已入库（`native/easytier-ohos/`），并带 C 接口 `zvmesh_run` | iOS 直接调用这个接口，主要工作是改构建脚本 |
| `hls.js` 1.7.3 和 dash.js 5.2.0 都已支持 `ManagedMediaSource` | 更正旧计划：播放库里只有 `flv.js` 要换，其余只改能力探测 |
| 看片和投屏页面在 iOS 上已经走网页全屏 | 全屏方案已定，见“播放” |
| `.gitattributes` 已对全部文本固定 LF | 不用再为 Swift 和工程文件单独加规则 |
| GitCode 同步脚本已识别 `.ipa` | 发布时不用改同步工作流 |

还没有完成、但会影响 iOS 的事：

- **自动组网还没有可用的正式服务端。** 客户端读取 `/api/easytier/hint`，到 v5.6.3 为止服务端都没有这个接口。它在 ZViewer PR #69 里，2027-01-02 查询时未合并且有冲突。阶段 5 用本机启动的 PR #69 服务端测试。
- **鸿蒙真机组网没有验收过**，只有脚本测试和构建结果。iOS 复用同一份 Rust 代码，不能把它当作已在真机验证。
- **服务端 v5.6.3 的对齐还没有在模拟器和真机上验收**，包括 AniCh 片源与自动弹幕、B站多 P 定位。代码在共享层和 Go 库里，iOS 直接获得；多 P 定位在阶段 3 一起验证。

## 已定约束

| 项目 | 决定 |
| --- | --- |
| 架构 | Capacitor + WKWebView + Swift 插件，加载仓库根目录生成的 `dist/`，和安卓、鸿蒙共用界面与业务代码。不恢复旧 Expo / React Native 客户端 |
| 设备 | iPhone 与 iPad，设备包仅 ARM64 |
| 最低系统 | iOS / iPadOS **26.0**。不专门做旧设备测试 |
| 第一版范围 | 除主动共享屏幕外，功能和界面与安卓、鸿蒙对齐。观看别人的投屏包含在内。系统做不到的差异见“系统限制” |
| 发布 | 版本号跟随当时的客户端版本。单独发布还是三端一起发布，打包前由用户决定 |
| 分发 | 未签名 IPA，用户自行重签侧载，不上 App Store / TestFlight。不使用 App Group、共享 Keychain 组、推送、iCloud 等重签后可能失效的权限 |
| 目录 | `ZV-iOS/`（大小写精确），`capacitor.config.ts` 写 `ios.path: 'ZV-iOS'` |
| 工具链 | Xcode 26、Capacitor 8.5.2（与锁文件一致，不跟随最新版）、Swift Package Manager、Node 24；Go 与 gomobile 版本沿用 `scripts/build-bilicore.mjs` |
| 构建时机 | 开发期的模拟器构建按任务进行。设备 IPA 只在用户要求时构建，发布另行确认 |

## 不另建一套

iOS 只补系统接口，不重写页面和业务。2.8.0 的代码量（不含测试）：

| 部分 | 行数 | iOS 怎么用 |
| --- | --- | --- |
| 共享界面与业务 `src/` | 约 10.5 万 | 直接用同一份构建结果 |
| Go 连接与 B站代理 `native/bilicore/` | 约 3,400 | 同一份源码编译成 iOS 库 |
| 组网桥 `native/easytier-ohos/bridge/` | 约 120（Rust） | 同一份源码编译成 iOS 库 |
| 安卓原生代码 | 约 2,900，其中组网约 970、主动共享约 880 | 其余部分用 Swift 重写，这是主要新增工作 |

规则：

1. 不建 iOS 专用页面、专用状态管理和专用播放同步逻辑。界面差异用安全区变量、能力判断和少量样式解决。
2. 要改共享代码时，改动放在 `src/`、`src/platform/` 或 `native/`，三端一起受益，不复制到 `ZV-iOS/`。
3. Swift 插件沿用安卓的插件名、方法和字段，只做系统调用，不含房间、权限和同步判断。
4. 旧 iOS 客户端只取系统集成代码作参考，不带回 React Native 页面。
5. 代码复审时检查：`ZV-iOS/` 里不出现业务逻辑，`src/` 里不出现整页的 iOS 分支。

## 开发环境

2026-12-31 在开发用的 macOS 虚拟机上实测，阶段 0 开始时重新确认：

| 项目 | 结果 |
| --- | --- |
| 架构与系统 | Intel（`x86_64`），macOS 26.7.5，8 核、32 GB 内存 |
| Xcode | 26.5（17F42），iOS SDK 26.5。Intel Mac 装不了 Xcode 27 |
| 模拟器 | iOS 26.5，iPhone 17 系列、iPhone Air、iPad / mini / Air / Pro 共 11 台 |
| 图形 | 支持 Metal 3 |
| 磁盘 | 共 128 GB，剩余约 65 GB |
| 还没装 | Node、Go、Rust；`git` 2.50.1 和 `python3` 已有 |

- 安装工具前先建虚拟机快照。Node、Go 使用官方安装包并锁定版本，Rust 到阶段 5 再装。
- 日常开发、模拟器验收和第一版 IPA 都在这台 Mac 上完成，不需要云端 Mac。
- Go 库和组网库要编译 `x86_64` 模拟器版本，否则模拟器里跑不起来；设备包只带 ARM64。
- 测试真机是 iOS 27，Xcode 26 不一定能直接连它调试。真机问题靠应用内脱敏日志定位，阶段 1 准备好导出入口。
- 流畅度、解码能力、蓝牙、锁屏和后台行为以真机为准，模拟器结果不能代替。

## 代码怎么到 Mac

- 从 `dev/miuix-ui` 的最新提交新建分支 `dev/ios`。所有代码修改与 Git 提交均在 Windows 的 `ZViewer-client` 完成。
- macOS 虚拟机已直接挂载 Windows 目录：
  - `~/ReimsWindowsDrives/E/codex-build/ZViewer/ZViewer-client`：只读 WebDAV 挂载（`read-only, noexec`），可直接读取 Windows 仓库最新源码与提交，无需再手工生成/上传 `git bundle`。
  - `~/ReimsShareMount`：可读写 WebDAV 共享目录，用于回传构建产物（如 `.ipa`）。
- 由于只读挂载不可执行且不可写入，Mac 侧在本地 APFS 目录 `~/work/ZViewer-client`（无空格、无中文）从共享目录直接同步代码（`git fetch` 或 `rsync`）并构建 `Bilicore.xcframework`、`ZVMesh.xcframework`、`DerivedData` 与未签名 IPA；`node_modules`、`dist`、`DerivedData`、`*.xcframework`、`*.ipa` 均不入库。
- `.gitignore` 增加 iOS 的构建产物、同步进去的网页资源、`xcuserdata`、`*.xcframework` 和 `*.ipa`。
- 签名材料、服务器地址和测试账号不写进仓库、脚本和日志。

## 平台识别

`getRuntimePlatform()` 只返回 `web` / `android` / `harmony`。除 `runtime.ts` 外有 20 个文件直接用它，连同 `isNativeRuntime()`、`isGlobalAppearanceRuntime()` 共 38 个文件。iOS 不处理就会静默落到网页行为：

| 位置 | 不处理的后果 |
| --- | --- |
| `credentialVault.ts` | 密码只存在内存里，重启就丢，没有报错 |
| `serverConnection.ts` | 证书例外不可用；`requestOriginalServer` 退回网页 `fetch`，自签名证书无法登录 |
| `mobile/appUpdates.ts` | 非安卓一律选 `.hap`，并排除名称含 `unsigned` 的文件，未签名 IPA 永远不会被提示 |
| `miuix/SettingsPage.tsx`、`useAppUpdate.ts`、`AboutApp.tsx` | 平台名显示成“安卓”，或判为不支持检查更新 |
| `easytier.ts` | 组网始终不可用 |
| `bilibiliProxy.ts`、`BilibiliAccount.tsx` | B站内置代理不启用；“保存二维码”只在安卓显示 |
| `isGlobalAppearanceRuntime()` | 整套移动外观、手势、系统媒体控制和沉浸逻辑都不生效 |

做法：

1. `RuntimePlatform` 增加 `'ios'`。新增 `isCapacitorNative()`（安卓或 iOS）；`isGlobalAppearanceRuntime()` 包含 iOS。
2. 调用 Capacitor 插件的分支改用 `isCapacitorNative()`，安卓行为不变。只有文案和确实不同的入口保留平台判断。
3. 原生宿主缺少必需能力时报错，不退回网页实现。内存保存密码仅限 `web`。
4. `useAppVisibility.ts` 里直接调用 `@capacitor/app` 的部分收回 `lifecycle.ts`。
5. 扩展 `connection-contract.test.mjs`：解析 Swift 的 `CAPPluginMethod`，逐个比对网页调用的方法名。
6. 新增守卫测试：`runtime.ts` 以外新增平台比较必须登记在白名单。

### 页面来源变化

iOS 的页面来源是 `capacitor://localhost`，安卓是 `https://localhost`。受影响的地方：

- **Go 回环服务。** `server_connection.go:165` 和 `mobile.go:148` 的来源白名单只有 `https://localhost` 和 `http://localhost`，iOS 会被 403 拒绝。两处都加入 `capacitor://localhost` 并补测试，不放开任意来源。
- **`url-proxy.ts` 的同源判断。** `new URL('capacitor://…').origin` 可能是 `"null"`，与 `location.origin` 不相等。改成明确比较协议和主机，并补用例。
- **HTTP 片源。** 安卓页面是 `https:`，会主动把 HTTP 片源转到服务器代理；iOS 页面不是 `https:`，会先直连，被系统拦截后才回退。让 iOS 走与安卓相同的判断。
- **HTTP 直链挂载。** 这种片源按设计不走代理，iOS 可能直接播不了。阶段 0 实测，需要时只开 `NSAllowsArbitraryLoadsInWebContent`，不全局关闭 ATS。

## 原生插件

插件放在 `ZV-iOS/App/App/Plugins/`，由 `CAPBridgeViewController` 子类在 `capacitorDidLoad()` 注册，名称、方法、字段与安卓一致。除 `EasyTier` 外，阶段 1 先把全部插件名注册好，没实现的方法返回明确的“不支持”。

| 插件 | 方法 | iOS 实现 | 阶段 |
| --- | --- | --- | --- |
| `CredentialVault` | `save` / `read` / `remove` | Keychain，`ThisDeviceOnly`，默认访问组 | 1 |
| `ServerConnection` | `configure` / `probe` / `requestOriginalServer` | Go `ConfigureServer` / `ProbeServerWithPolicy` / `RequestServer` | 1 |
| `ExternalLinks` | `open` | `UIApplication.open` | 1 |
| `App`（官方） | `appStateChange`、`getInfo`、`getState` | `@capacitor/app`；iOS 没有返回键和退到后台 | 1 |
| `PlayerDisplay` | `toggleOrientation` / `unlockOrientation` / `setImmersive` / `setSystemBarStyle` | `requestGeometryUpdate`、隐藏状态栏与 Home 条 | 1 |
| `PlayerDisplay` | `getBrightness` / `setBrightness`；`getPictureInPictureSupport` / `enterPictureInPicture` / `exitPictureInPicture` | `UIScreen.brightness`，退出时恢复；画中画优先用 WebKit 自带 | 3 |
| `BilibiliProxy` | `start` / `status` / `createQr` / `pollQr` / `cancelQr` / `saveQr` / `logout` / `registerHostMedia` | Go；`saveQr` 写入相册 | 3 |
| `SystemMediaSession` | `update` / `clear`，事件 `mediaCommand` | 已确定用 WebKit 的 `navigator.mediaSession`，不写 Swift 插件（原因见维护文档） | 3 |
| `AudioRouting` | `setMediaOnly` | `AVAudioSession`，语音进行中不改 WebKit 的设置 | 3 |
| `EasyTier` | `status` / `start` / `stop` | 进程内 Rust 库 | 5 |
| `ScreenShare` | `ScreenShareNativePort` 全部方法，`setRoomMicrophoneActive` / `setMicrophonePolicy` | 第一版 `getCapabilities` 返回不支持，界面不显示共享入口 | 1（返回不支持）、6 |

- `EasyTier` 到阶段 5 才注册。`easyTier.supported()` 是同步判断，iOS 用 `Capacitor.isPluginAvailable('EasyTier')`；提前注册空插件会让连接页显示组网并一直等待。合同测试在此之前把它列为例外。
- `ios.loggingBehavior` 设为 `'none'`，避免 SDP、ICE、令牌进入日志。桥只对随包页面开放，外部网页用系统浏览器打开。

## 连接

- **登录请求。** 账号登录、游客登录、恢复、续签和组网信息都经 `requestOriginalServer` 由原生层单独发送，所以 Go 库在阶段 1 就要接入。要求与安卓一致：不占用主通道、不跟随重定向、取消后可立即重试，原生缺方法时直接报错。登录请求和 `configure`、`probe` 分开排队。
- **会话规则。** 5xx 和超时保留会话，只有 401、403 才算登录失效。这些已在共享代码里，iOS 不另写。
- **回环访问。** 页面访问 `http://127.0.0.1:<端口>` 及其 `ws://`。先实测是否需要 `NSAllowsLocalNetworking`。访问局域网要写 `NSLocalNetworkUsageDescription`。
- **挂起恢复。** iOS 挂起应用后监听端口可能失效。回到前台先重新 `configure` 并绑定，再恢复 Socket；旧端口的请求必须失败，不能落到别的服务器。
- **Cookie。** 登录不再写入回环通道的 Cookie 仓库。维护文档没有单独记录投屏票据和受保护媒体在这之后的验证结果，阶段 2 和 4 要实测；发现问题在共享代码里修，安卓和鸿蒙同样适用。
- **安全要求。** 密码和刷新令牌只发往原服务器。请求失败不得改走组网。

## 界面

- 直接使用 `src/mobile/miuix/`。`glass.ts` 在 WebKit 上识别为非 Chromium，自动落到模糊档，不做折射；有视频的房间统一用纯色档。
- 字体全部随包，不提供系统字体选项。`HarmonyOS_Sans_SC.ttf` 原样打包（20,617,156 字节），附协议，打包测试校验哈希。
- 检查刘海与灵动岛、Home 条、横屏两侧安全区。`contentInset: 'never'`，由网页的 `safe-area-inset-*` 处理。重点看一起听的全面屏背景。
- 软键盘：`keyboard.ts` 靠 `visualViewport` 变矮判断，这在 iOS 上应当成立，但网页布局高度不会跟着变。很多弹层用 `100dvh` 计算高度，要逐个检查底栏隐藏、输入框滚动和弹层高度。
- iOS 没有返回键：房间弹层、音乐逐级返回（`returnStack`）和每个二级页面都要能用看得见的按钮走完。确认左缘右滑与页面手势是否冲突，第一版不把右滑接成返回。
- iPad：分屏、台前调度、旋转后尺寸变化。设 `preferredContentMode: 'mobile'`，避免使用桌面 UA。

## 播放

**全屏。** `WatchTogetherCore.tsx` 和 `WebrtcWatchPage.tsx` 检测到 iOS 就改用网页全屏。沿用这条路径，由 `PlayerDisplay` 隐藏系统栏和旋转，不用 WebKit 的元素全屏或 `webkitEnterFullscreen`，否则弹幕和自定义控制栏会消失。

**格式。** iPhone 只有 `ManagedMediaSource`，没有标准 `MediaSource`；iPad 两者都有。

| 引擎 | 核对结果 | 要做的事 |
| --- | --- | --- |
| `hls.js` 1.7.3 | 已支持 | 实测 |
| `@videojs/dash-video`（内含 dash.js 5.2.0） | 已支持，并会自己处理暂停取流和关闭远程播放 | 实测 B站分离音视频 |
| `vendor/playsvideo`（MKV 等重封装） | 播放用 `hls.js`，可用；编码探测直接读 `MediaSource`，在 iPhone 上会报错 | 改探测。它在 Worker 里运行，Worker 内没有该接口时由主线程探测后传入 |
| `flv.js` 1.6.2 | 不支持 | 换成 `mpegts.js`（1.8.2 含 `ManagedMediaSource` 支持，Apache-2.0），只有 `flv-engine.ts` 引用它 |

1. **先做共享适配。** 新增一个统一入口取得可用的 MSE 构造，替换 `nativeQualityPolicy.ts:63`、`codec-capability.ts:13`、`playsvideo-engine.ts:99–143` 和 `vendor/playsvideo/dist/pipeline/codec-probe.js` 里的直接读取。安卓、鸿蒙仍走 `MediaSource`。
2. **换 FLV 库影响三端。** 先只在 iOS 启用，安卓和鸿蒙保留 `flv.js`；直播延迟追赶、断流重连都对照验证后，再决定是否统一。
3. **某格式实测不行再考虑原生播放器。** AVPlayer 解决不了 FLV、DASH、MKV，需要基于 libav 的播放器，成本高，单独立项。
4. **后台。** WKWebView 退后台会暂停视频。音频在后台模式 `audio` 和正确的音频会话下可以继续；音乐页的视频背景在后台要暂停。
5. **字幕。** JASSUB 在真机确认字体加载与性能；MKV 内嵌字幕同步要跨端验证。
6. **Twitch 直播与 OBS WHIP 推流的观看** 一起纳入跨端验收。

### 系统限制

下面几项预计是 WebKit 的限制，阶段 0 先实测。确认后把结果给用户看，不算作缺项：

| 功能 | 预计情况 | 处理 |
| --- | --- | --- |
| 应用内音量（看片滑动手势、音乐音量、投屏音量） | iOS 网页不能设置 `volume`，只能静音 | 写入后读回判断是否支持；不支持时隐藏音量滑条和手势，保留静音，用系统音量键 |
| 语音里单独调节某个成员的音量 | 同上 | 改用 WebAudio 增益，再决定是否保留入口 |
| 音乐响度均衡、频谱动画 | 依赖 `captureStream`，WebKit 不支持，现有代码会静默停用 | 隐藏对应开关，不让用户打开无效的设置 |

## 自动组网

- 复用 `native/easytier-ohos/bridge/`（EasyTier v2.7.2，提交 `2d5d1c9e`，`no_tun` + 端口转发）。Swift 直接调用已有的 C 函数 `zvmesh_run`：1 版本、2 状态、3 启动、4 停止。启动和停止会阻塞，放在后台串行队列。
- **构建。** `build.rs` 现在固定编译鸿蒙的 `napi.c` 并链接鸿蒙库，遇到 Apple 目标时跳过。新增 `scripts/build-easytier-ios.sh`，编译 `aarch64-apple-ios` 和 `x86_64-apple-ios`，输出 xcframework，不入库。鸿蒙的构建结果不能变。
- **组网配置。** 节点过滤、端口选择和配置生成现在安卓、鸿蒙各写了一份。iOS 不写第三份，在 Rust 桥里增加一个接收配置字段的启动操作，用 `harmony-mesh-runtime.test.mjs` 的同一组用例检查。两端现有实现暂时不动。
- 不创建系统隧道，因此预计不需要 VPN 扩展和相应权限；以真机实测为准。首次启动可能弹出局域网权限，拒绝后要照常走原地址。
- 规则与安卓一致：只监听 `127.0.0.1:19333–19400`，入站和转发默认拒绝，密钥不写文件、不进日志，约 20 秒后可用原地址登录。
- 应用挂起后组网会断，回前台要重建。房间内就绪时只记录待切换地址，离开房间后再切换，这部分已在共享代码里。
- 许可：用动态 framework，便于用户替换；附 EasyTier 的 LGPL-3.0 与 GPL-3.0 文本、版权声明、对应源码和重新构建方法。现在 `public/licenses/` 只有 LGPL-3.0，要补 GPL-3.0。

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
- **脚本**：根 `package.json` 增加 `ios:sync`、`ios:open`、`native:ios`。`build-bilicore.mjs` 现在只编译安卓，增加 iOS 目标 `-target=ios/arm64,iossimulator/arm64,iossimulator/amd64`，`-iosversion` 与最低系统一致，沿用 `-trimpath` 和 `-ldflags=-s -w`，输出 `ZV-iOS/App/Frameworks/Bilicore.xcframework`，不入库。
- **Info.plist**：麦克风、局域网、相册写入说明，`UIBackgroundModes` 只写 `audio`，iPhone / iPad 全方向，`UIRequiresFullScreen = false`。屏幕录制说明和 `screen-capture` 到阶段 6 再加。
- **版本号**：由 `ios:sync` 从 `package.json` 写入，构建号沿用安卓的规则（2.8.0 对应 280），`test:packaging` 校验三端一致。
- **更新入口**：`UpdatePlatform` 增加 `'ios'`，选 `.ipa`，只有 iOS 允许名称含 `unsigned`，只打开 Release 页面。
- **未签名 IPA**：`xcodebuild archive … CODE_SIGNING_ALLOWED=NO`，装入 `Payload/` 压缩为 `ZViewer-iOS-<版本>-unsigned.ipa`，构建后只算一次 SHA-256，用 `inspect-unsigned-ipa.py` 检查标识、版本、最低系统、架构和敏感内容。

## 阶段与通过条件

| 阶段 | 内容 | 通过条件 |
| --- | --- | --- |
| 0. 环境与摸底 | 建快照、装 Node 和 Go、打通代码互传，实测下面的清单 | 模拟器能启动空的 Capacitor 工程并打开共享界面；结果写入重新建立的 `docs/ios-maintenance-architecture.md` |
| 1. 登录与外壳 | 平台识别、页面来源、插件注册、Go 库、`ServerConnection`、Keychain、外链、生命周期、方向与沉浸、日志导出 | 断网冷启动能显示连接页。用公信 HTTPS、自签名 HTTPS、局域网 HTTP 分别登录；重启后密码还在，删除后 Keychain 项消失。各页在 iPhone 和 iPad 模拟器上检查浅色、深色、横竖屏、键盘和分屏。安卓、鸿蒙测试不变 |
| 2. 房间与基本播放 | 房间、聊天、MP4 / HLS 视频、音乐、网页全屏、断网和前后台恢复、IPA 打包脚本 | 用隔离的本机服务端，iOS 与安卓或鸿蒙进同一房间，验证播放、暂停、拖动、切集、重连、审批和退出。用户要求构建后，重签的 IPA 能在真机运行 |
| 3. 媒体与系统 | MSE 统一入口、B站（含多 P）、AniCh、FLV、Twitch、MKV 与字幕、锁屏、后台音频、音频路由、亮度、画中画 | 真机记录每种格式的画面、声音、首帧和拖动结果。锁屏切歌、控制中心、蓝牙、来电中断分别通过 |
| 4. 语音与观看投屏 | 房间语音、观看别人的投屏和 OBS 推流 | 跨端看到画面、双向听到声音；覆盖拒绝授权、旋转、弱网、切后台和退房 |
| 5. 自动组网 | 接入组网库，注册 `EasyTier` | 用本机 PR #69 服务端测试。组网、断网恢复、切后台、退出登录都正常，且密码和刷新令牌没有经过组网 |
| **第一版** | 打包、对照安卓和鸿蒙逐项核对功能与界面 | 除主动共享和已确认的系统限制外没有缺项。用户真机确认后，按用户指示发布 |
| 6. 主动共享屏幕 | ScreenCaptureKit + 原生 WebRTC | 见下文，另发版本 |

阶段 0 的摸底清单，用最小页面在 iPhone 和 iPad 模拟器上各跑一次：

1. `isSecureContext`、`crypto.randomUUID()`、`getUserMedia` 是否可用。
2. 页面访问 `http://127.0.0.1` 和 `ws://127.0.0.1`，以及外部 HTTP 媒体，各需要什么 ATS 设置。
3. `location.origin` 与 `new URL(…).origin` 的实际值。
4. `ManagedMediaSource` 在页面和 Worker 里是否都有。
5. `video.volume`、`audio.volume` 写入后能否读回。
6. `OffscreenCanvas` 与 WebAssembly（字幕和转码用）能否工作。

每个阶段单独提交，更新维护文档，分开记录脚本、模拟器和真机的证据。没有真机证据的项目写“未验证”。

### 主动共享屏幕（最后做）

- 模拟器不能主动共享，全部在用户的 iOS 27 真机上验收。
- 需要 iOS 27 SDK，这台 Mac 编译不了，用 GitHub 的 `xcode-27` 云端 Mac 构建。推送代码前先问用户，并核对当时的收费规则。
- 代码放在单独文件，用 `#if canImport(ScreenCaptureKit)` 加编译器版本判断隔开，运行时再判断 `#available(iOS 27.0, *)`；Xcode 26 构建时返回“不支持”。先用最小工程确认两个版本都能编译。iOS 26 设备不提供这项功能。
- 不做 ReplayKit，它需要额外的扩展和 App Group 权限。

## 验证

- 共享回归：`npm run typecheck` 和 `package.json` 里全部 14 组 `test:*`。开工前先在 Mac 上跑一遍，记下与 Windows 结果的差异。`login-session.test.mjs` 约需 100 秒，不是卡死。
- 改了 `native/bilicore/` 要跑 `go test ./...`，并重新编译安卓库；改了组网桥要重新编译鸿蒙库并跑 `test:harmony`。
- 新增用例：平台判断白名单；Swift 插件合同；iOS 更新选择；不退回内存密码；MSE 选择；`capacitor:` 来源下的代理判断；Go 来源白名单；三端版本一致。
- 参考：[Capacitor iOS](https://capacitorjs.com/docs/v8/ios)、[Swift Package Manager](https://capacitorjs.com/docs/v8/ios/spm)、[自定义插件](https://capacitorjs.com/docs/v8/ios/custom-code)、[Xcode 版本要求](https://developer.apple.com/support/xcode/)、[Xcode 27 云端 Mac](https://github.com/actions/runner-images/blob/main/images/macos/xcode-27-arm64-Readme.md)、[ManagedMediaSource](https://developer.mozilla.org/en-US/docs/Web/API/ManagedMediaSource)、[ScreenCaptureKit](https://developer.apple.com/documentation/screencapturekit)。
