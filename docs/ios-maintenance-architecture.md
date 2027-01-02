# iOS 客户端维护文档

更新日期：2027-01-02（Asia/Shanghai）。本文档自 iOS 重建（Capacitor + WKWebView + Swift 插件架构）起重新建立；旧 Expo / React Native 客户端的历史维护文档与可参考代码可通过 `git show eddb8c5~1:docs/ios-maintenance-architecture.md` 追溯。移植路线与各阶段通过条件见 [ios-rebuild-plan.md](ios-rebuild-plan.md)。

## 当前状态与架构边界

| 项目 | 当前状态 |
| --- | --- |
| 分支与起点 | `dev/ios`，基于 `dev/miuix-ui`（`3b9890f`，已含 2.8.0 `dbe080b` 与服务端 v5.6.3 对齐 `48da4b3`） |
| 当前阶段 | **阶段 1（登录与外壳）完成**，准备推进阶段 2–5 |
| 应用元数据 | `com.zviewer.mobile`，`2.8.0` / build `280`，最低系统 `iOS / iPadOS 26.0`，设备族 `1,2`（iPhone + iPad），设备包仅 ARM64 |
| 工程形态 | Capacitor `8.5.2` + Swift Package Manager（`ZV-iOS/`）+ WKWebView，直接加载仓库根目录构建的 `dist/` 共享 Miuix 界面 |
| 未签名 IPA | 尚未构建（设备 IPA 仅在用户明确要求时构建，发布另行确认） |
| 真机验证 | **未验证**（截至阶段 0 仅有本机脚本与 iOS 26.5 模拟器证据） |

### 维护规则与边界

- 所有客户端修改与 Git 提交以 Windows 仓库 `ZViewer-client` 为准；Mac 虚拟机仅通过 `git bundle` 互传未发布提交，不推送到公开仓库。
- `ZV-iOS/` 只承载 Xcode 工程、系统配置与 Swift 原生插件，不写业务状态、房间权限或播放同步逻辑；共享改动落在 `src/`、`src/platform/`、`native/`，三端共用。
- `node_modules`、`dist`、`ZV-iOS/App/App/public/`、`ZV-iOS/App/Frameworks/`、`DerivedData`、`*.xcframework`、`*.ipa` 均不入库。

## 开发环境（阶段 0 实测）

2027-01-02 在 Reims-Go 托管的 macOS 虚拟机（`builtin.driver.reims-macos:macos-tahoe`）实测并记录：

| 项目 | 实测值 |
| --- | --- |
| 虚拟机快照 | `before-ios-stage0`（装工具前停机创建，`snapshot_list` 已确认） |
| 主机架构与系统 | `x86_64`，macOS `26.7.5`（`25G450`），8 核 / 32 GB 内存，磁盘剩余 `65 GiB` |
| Xcode / SDK | Xcode `26.5`（`17F42`），`iPhoneSimulator26.5.sdk`，`xcodebuild -checkFirstLaunchStatus` 通过 |
| 模拟器 | iOS `26.5`，共 11 台可用设备（阶段 0 实测使用 `iPhone 17 Pro` 与 `iPad Pro 11-inch (M5)`） |
| Node / npm | 官方包 `v24.18.0` / `11.16.0`（`~/toolchains/node`，SHA-256 校验通过，与 Windows 一致） |
| Go | 官方包 `go1.26.8 darwin/amd64`（`~/toolchains/go`，SHA-256 校验通过，与 `native/bilicore/go.mod` 一致） |
| Rust | 阶段 0 未安装（按计划留到阶段 5 自动组网再装） |
| 仓库路径 | `~/work/ZViewer-client`（无空格、无中文） |

### 已发现的工程工具链细节

1. **Capacitor 8.5.2 SPM 与 iOS 26.0 部署目标冲突**：当 `project.pbxproj` 的 `IPHONEOS_DEPLOYMENT_TARGET = 26.0` 时，`npx cap sync ios` 会将 `ZV-iOS/App/CapApp-SPM/Package.swift` 重写为 `// swift-tools-version: 5.9` 搭配 `platforms: [.iOS(.v26)]`，而 `.v26` 枚举值在 `PackageDescription 6.2` 才引入，会导致 `xcodebuild` 解析失败。已在 [scripts/sync-ios.mjs](../scripts/sync-ios.mjs) 中于 `cap sync ios` 后自动规范化为 `.iOS("26.0")`（同时同步 `MARKETING_VERSION` 与 `CURRENT_PROJECT_VERSION`），并在 `test:packaging` 增加回归断言。
2. **Xcode 26 `UIRequiresFullScreen` 废弃提示**：`Info.plist` 保留 `UIRequiresFullScreen = false` 会产生 Xcode 26.0+ 废弃警告（不影响构建）。
3. **状态栏初始对比度（待阶段 1 处理）**：阶段 0 在浅色背景启动页上，顶部状态栏时间/电量图标为白色，源于 `capacitor.config.ts` 预设 `SystemBars.style: 'DARK'` 且阶段 1 的 `PlayerDisplay.setSystemBarStyle` 尚未接入。

## 阶段 0 摸底实测结果

### 1. 脚本与回归基线（Mac vs Windows）

开工前在提交 `3435158` 上分别于 Windows 与 macOS 执行 `npm run typecheck` 和 `package.json` 全部 14 组 `test:*`（Mac 额外执行 `native/bilicore` 的 `go test ./...`）：

| 套件 | Windows 结果 | macOS 结果 | 差异说明 |
| --- | --- | --- | --- |
| `typecheck` | PASS | PASS | 无差异 |
| `test:piik` | 80/80 PASS | 80/80 PASS | 无差异 |
| `test:music:toolbar` | 8/8 PASS | 8/8 PASS | 无差异 |
| `test:music:miuix` | 6/6 PASS | 6/6 PASS | 无差异 |
| `test:miuix:round7` | 4/4 PASS | 4/4 PASS | 无差异 |
| `test:bilibili` | 98/98 PASS | 97 PASS / 1 SKIP / 0 FAIL | Mac 虚拟机未装 `ffmpeg`，跳过 `FFmpeg multi-SIDX media keeps every decodable fragment in both parsing paths` |
| `test:alignment` | 219/219 PASS | 初次 218 PASS / 1 SKIP；`npm run build` 后 219/219 PASS | 跳过项为 `构建产物包含两份 jassub wasm 与字幕字体`（因初次运行前尚未构建 `dist/`） |
| `test:maintenance` | 313/313 PASS | 313/313 PASS | 无差异 |
| `test:connection` | 19/19 PASS | 19/19 PASS | 无差异 |
| `test:batch3` | 9/9 PASS | 9/9 PASS | 无差异 |
| `test:live` | 11/11 PASS | 11/11 PASS | 无差异 |
| `test:upstream` | 6/6 PASS | 6/6 PASS | 无差异 |
| `test:packaging` | 12/12 PASS | 12/12 PASS | 阶段 0 收尾已新增三端版本与 SPM 校验，增至 13 项 |
| `test:harmony` | 16/16 PASS | 16/16 PASS | 无差异 |
| `test:playsvideo` | 3/3 PASS | 3/3 PASS | 无差异 |
| `go test ./...`（`native/bilicore`） | 本轮未重跑 | `core`、`mobile` 全通过 | Go `1.26.8` 下 `core` 0.46s、`mobile` 0.97s |

### 2. 模拟器实测（iOS / iPadOS 26.5 WKWebView）

测试设备：`iPhone 17 Pro`（`402×874@3x`，UA `iPhone; CPU iPhone OS 18_7 like Mac OS X`）与 `iPad Pro 11-inch (M5)`（`834×1210@2x`，`preferredContentMode: 'mobile'` 下 UA 为 `iPad; CPU OS 18_7 like Mac OS X`，未落入桌面 Macintosh UA）。

| 摸底项 | iPhone 17 Pro 模拟器 | iPad Pro 11-inch (M5) 模拟器 | 对后续阶段的影响 |
| --- | --- | --- | --- |
| 空壳启动共享界面 | 通过：Miuix 连接页完整渲染，随包字体与背景模糊正常 | 通过：居中响应式布局与底部导航完整渲染 | 阶段 1 补 `setSystemBarStyle` 修复浅色页顶部状态栏颜色 |
| 1. `isSecureContext` / `crypto.randomUUID()` / `getUserMedia` | 主线程与 Worker 均 `isSecureContext = true`；`randomUUID` 可用；`navigator.mediaDevices.getUserMedia` 存在（`enumerateDevices` 返回 `audioinput`、`videoinput`） | 同左 | 语音授权与实际麦克风采集需在阶段 4 真机验证 |
| 2. ATS：默认策略（无 `NSAppTransportSecurity`） | `http://127.0.0.1`（fetch/img）、`ws://127.0.0.1`、局域网数字 IP HTTP/WS 均通过；外部非 Apple 域名 HTTP（`example.com`、`neverssl.com`、`commondatastorage.googleapis.com`）均被拦截（`TypeError: Load failed`） | 回环与局域网数字 IP HTTP/WS 同左 | 外部 HTTP 直链在默认 ATS 下必然失败 |
| 2. ATS：`NSAllowsLocalNetworking = true` + `NSAllowsArbitraryLoadsInWebContent = true` | 上述全部外部 HTTP 请求与回环/局域网请求均通过，未开启全局 `NSAllowsArbitraryLoads` | 同工程 `Info.plist` | 已写入 `ZV-iOS/App/App/Info.plist`；保留对原生网络层的 ATS 约束 |
| 3. `location.origin` 与 `new URL(...).origin` | 均为 `"capacitor://localhost"`，`location.origin === new URL('capacitor://localhost/...').origin` 为 `true` | 同左 | 虽 iOS 26.5 WebKit 未返回 `"null"`，但 Node/Chromium 仍可能为 `"null"`，阶段 1 仍按计划在 `url-proxy.ts` 改为显式比较 `protocol` 与 `host` |
| 4. `MediaSource` / `ManagedMediaSource`（主线程 & Worker） | 主线程与 Worker 均：`MediaSource = false`，`ManagedMediaSource = true`（H.264 / HEVC / AV1 为 `true`，VP9 为 `false`） | 主线程与 Worker 均：`MediaSource = true`，`ManagedMediaSource = true`（H.264 / HEVC / AV1 为 `true`，VP9 为 `false`） | 阶段 3 只需统一取 `MediaSource ?? ManagedMediaSource`；Worker 内也具备 `ManagedMediaSource` |
| 5. `video.volume` / `audio.volume` 与 `captureStream` | 模拟器中脱离 DOM 的 `<video>`/`<audio>` 写入 `0.35` 可读回 `0.35`（模拟器走 macOS 音频栈，**不代表真机行为**）；`video/audio.captureStream`、`webkitCaptureStream` 均为 `false`；`AudioContext` 与 `webkitSupportsPresentationMode` 为 `true`；`document.pictureInPictureEnabled = false` | 音量与 `captureStream` 同左；`document.pictureInPictureEnabled = true` | 确认 `captureStream` 在 WebKit 不可用（响度均衡与频谱动画需隐藏）；音量能力仍采用运行时写入读回探测，**真机表现待阶段 2/3 实测** |
| 6. `OffscreenCanvas` 与 `WebAssembly` | 主线程与 Worker 均支持 `OffscreenCanvas`（2D + WebGL2）与同步/异步 `WebAssembly`；`SharedArrayBuffer = false`、`crossOriginIsolated = false` | 同左 | JASSUB 字幕与转码模块的基础能力就绪，需在无 `SharedArrayBuffer` 模式下运行 |

### 3. 真机验证状态

| 项目 | 真机状态 |
| --- | --- |
| 启动、UI 布局与安全区 | **未验证**（计划阶段 2 用户要求构建首版测试 IPA 后验证） |
| `video.volume` / `audio.volume` 实际只读性 | **未验证**（模拟器结果不能代替真机） |
| 媒体硬解、字幕性能、后台音频、蓝牙、锁屏、语音、组网 | **未验证** |

## 历史经验备忘（旧 iOS 客户端复核要点）

在后续阶段复用或参考旧客户端（`git show eddb8c5~1:...`）时需保留的已知坑点：

- **Cookie 隔离**：WKWebView 与原生网络请求若共享 `HTTPCookieStorage`，NAS 鉴权可能优先读取旧 `access_token` / `refresh_token` Cookie；阶段 2/4 需实测投屏票据与受保护媒体。
- **iPad 方向与多窗口**：iPad 分屏与台前调度下方向由系统窗口管理，不能假定方向锁定调用总是生效。
- **后台音频与锁屏恢复**：WKWebView 退后台会暂停视频元素，音频续播依赖 `UIBackgroundModes = [audio]` 与正确的 `AVAudioSession` 配置；音乐页的视频背景在后台必须暂停。

## 变更记录

- **2027-01-02（阶段 1）**：完成平台识别（`RuntimePlatform` 增加 `'ios'`、新增 `isCapacitorNative()`、`isGlobalAppearanceRuntime()` 包含 iOS）、平台比较白名单守卫与 `url-proxy.ts` 的 `capacitor://localhost` 同源/HTTP 代理策略；在 `native/bilicore/mobile/` 放行 `capacitor://localhost` 来源白名单并补 Go 测试，重编安卓 `bilicore.aar` 与 iOS `Bilicore.xcframework`；接入应用内脱敏诊断日志导出入口（设置 -> 关于 -> 诊断日志）；实现并注册阶段 1 全部 Swift 插件（`ZViewerBridgeViewController`、`CredentialVault` Keychain、`ServerConnection` Go 桥、`ExternalLinks`、`PlayerDisplay` 方向/沉浸/状态栏/亮度，以及 `BilibiliProxy`/`SystemMediaSession`/`AudioRouting`/`ScreenShare` 合同占位，`EasyTier` 按计划延至阶段 5）。脚本回归全绿（含 Swift `CAPPluginMethod` 合同测试与 14 组 `test:*`）；iOS 26.5 模拟器端到端验证通过：Keychain `save/read/remove`（需 ad-hoc 签名避免 `-34018`）、HTTP 与自签名 HTTPS 探测/例外、`capacitor://localhost` 回环通道、`requestOriginalServer`、状态栏对比度切换（浅色背景黑色状态栏）。真机验证状态：**未验证**（待首版测试 IPA 交由用户真机核验）。
- **2027-01-02（阶段 0）**：创建虚拟机快照 `before-ios-stage0`，安装锁定版本 Node `24.18.0` 与 Go `1.26.8`，在 `dev/ios` 完成基础配置（`.gitignore`、`capacitor.config.ts`、`package.json`、`scripts/build-bilicore.mjs`、`scripts/sync-ios.mjs`），初始化 `ZV-iOS/`（Capacitor `8.5.2` + SPM，最低系统 iOS `26.0`），跑通 Mac/Windows 基线回归，完成 iPhone 17 Pro 与 iPad Pro 11-inch (M5) 模拟器界面启动及全部 6 项阶段 0 摸底实测。
