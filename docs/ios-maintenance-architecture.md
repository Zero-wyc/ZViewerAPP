# iOS 客户端维护文档

更新日期：2027-01-02（Asia/Shanghai）。本文档自 iOS 重建（Capacitor + WKWebView + Swift 插件架构）起重新建立；旧 Expo / React Native 客户端的历史维护文档与可参考代码可通过 `git show eddb8c5~1:docs/ios-maintenance-architecture.md` 追溯。移植路线与各阶段通过条件见 [ios-rebuild-plan.md](ios-rebuild-plan.md)。

## 当前状态与架构边界

| 项目 | 当前状态 |
| --- | --- |
| 分支与起点 | `dev/ios`，基于 `dev/miuix-ui`（`3b9890f`，已含 2.8.0 `dbe080b` 与服务端 v5.6.3 对齐 `48da4b3`） |
| 当前阶段 | **阶段 0–5（第一版全部功能代码与模拟器冒烟）已完成**；阶段 6（主动共享屏幕，需 Xcode 27 / iOS 27 SDK）按计划留待后续版本 |
| 应用元数据 | `com.zviewer.mobile`，`2.8.3` / build `283`，最低系统 `iOS / iPadOS 26.0`，设备族 `1,2`（iPhone + iPad），设备包仅 ARM64 |
| 工程形态 | Capacitor `8.5.2` + SPM（`ZV-iOS/`）+ WKWebView，直接加载仓库根目录构建的 `dist/` 共享 Miuix 界面 |
| 原生依赖 | Go 静态库 `Bilicore.xcframework`（`scripts/build-bilicore.mjs --target=ios`）；Rust EasyTier 动态库 `ZVMesh.xcframework`（`scripts/build-easytier-ios.sh`，LGPL-3.0 可替换，随包附 `EasyTier-LGPL-3.0.txt` 与 `EasyTier-GPL-3.0.txt`） |
| 未签名 IPA | `release/client-v2.8.3/ZViewer-Client-2.8.3-ios-unsigned.ipa`（`47,801,781` 字节，ARM64 设备包，离线检查通过），已随 [client-v2.8.3](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.8.3) 发布 |
| 真机验证 | **部分验证**：用户在 iPad 上确认 2.8.2 的后台自动切歌和影片播放正常。其余功能只有单元测试和 iOS 26.5 模拟器证据，见下方“真机核验清单” |

### 原生插件总览（`ZV-iOS/App/App/Plugins/`）

由 [ZViewerBridgeViewController.swift](../ZV-iOS/App/App/ZViewerBridgeViewController.swift) 在 `capacitorDidLoad()` 统一注册，并在 `webViewConfiguration(for:)` 开启 `allowsInlineMediaPlayback`、`allowsPictureInPictureMediaPlayback` 与 `mediaTypesRequiringUserActionForPlayback = []`：

| 插件 | JS 名 | 核心实现 | 状态 |
| --- | --- | --- | --- |
| [CredentialVaultPlugin.swift](../ZV-iOS/App/App/Plugins/CredentialVaultPlugin.swift) | `CredentialVault` | Keychain（`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`，默认访问组，不写 `kSecAttrAccessGroup`） | 已实现，模拟器验证 |
| [ServerConnectionPlugin.swift](../ZV-iOS/App/App/Plugins/ServerConnectionPlugin.swift) | `ServerConnection` | `Bilicore` Go 桥（`configure`/`probe` 串行队列，`requestOriginalServer` 独立并发队列） | 已实现，模拟器验证 |
| [ExternalLinksPlugin.swift](../ZV-iOS/App/App/Plugins/ExternalLinksPlugin.swift) | `ExternalLinks` | 严格白名单校验 `https://github.com/Zero-wyc/ZViewerAPP/releases*` 后调用 `UIApplication.shared.open` | 已实现，模拟器验证 |
| [PlayerDisplayPlugin.swift](../ZV-iOS/App/App/Plugins/PlayerDisplayPlugin.swift) | `PlayerDisplay` | 方向锁定/解锁（`requestGeometryUpdate`）、沉浸（隐藏状态栏与 Home 条）、状态栏深浅色、屏幕亮度调节与退出恢复；原生 Activity PiP 返回 `supported: false`（走 WebKit 自带画中画） | 已实现，模拟器验证 |
| [BilibiliProxyPlugin.swift](../ZV-iOS/App/App/Plugins/BilibiliProxyPlugin.swift) | `BilibiliProxy` | `Bilicore` Go 代理 + Keychain Cookie 持久化 + `pollQr` 剥离 Cookie + `Photos` 保存二维码到相册 | 已实现，模拟器冒烟 |
| （无 Swift 插件） | `navigator.mediaSession` | 锁屏信息与按钮由 WebKit 发布，见下方“锁屏与后台播放” | 系统日志已核对，按钮待真机 |
| [AudioRoutingPlugin.swift](../ZV-iOS/App/App/Plugins/AudioRoutingPlugin.swift) | `AudioRouting` | `AVAudioSession` `.playback`（AirPlay + Bluetooth A2DP）与中断恢复；当会话为 `.playAndRecord`（语音进行中）时不覆盖 WebKit 配置；`setTrackChanging` 在两首歌之间申请最多 25 秒后台时间 | 已实现，模拟器冒烟 |
| [EasyTierPlugin.swift](../ZV-iOS/App/App/Plugins/EasyTierPlugin.swift) | `EasyTier` | 通过 `dlopen`/`dlsym` 按需延迟加载内嵌动态库 `ZVMesh.framework`（`zvmesh_run` op 2/4/5），不阻塞应用冷启动；后台串行队列，全内存配置不写文件、不记密钥 | 已实现，模拟器验证 |
| [ScreenSharePlugin.swift](../ZV-iOS/App/App/Plugins/ScreenSharePlugin.swift) | `ScreenShare` | 第一版 `getCapabilities` 返回不支持（界面隐藏主动共享入口，不影响观看他人投屏）；主动共享留待阶段 6 | 占位合同完成 |

### 锁屏与后台播放

- 网页音频由 WebKit 的 GPU 进程播放，系统登记的“正在播放”来源是 `com.apple.WebKit.GPU`（代表 `com.zviewer.mobile`）。应用进程写 `MPNowPlayingInfoCenter`、注册 `MPRemoteCommandCenter` 都不生效，锁屏只会显示应用名和 ±10 秒按钮。所以 iOS 走 `src/mobile/useSystemMediaSession.ts` 的网页路径，安卓和鸿蒙仍用原生会话。不要再加回 Swift 版 `SystemMediaSession`。
- 首次播放前注册的按钮会被 WebKit 丢掉，`playing` 事件后必须重新注册。同时注册 ±10 秒和上/下一首时系统只显示 ±10 秒，因此音乐只注册上/下一首，视频只注册 ±10 秒。
- iOS 锁屏没有歌词字段：有歌词的歌，标题显示“歌名 - 歌手”，第二行显示当前歌词。歌词变化只改现有 `MediaMetadata`，新建对象会重新下载封面。
- **后台切歌靠一条静音音频**：应用在后台时，最后一个在播的媒体一停，WebKit 就立即停用音频会话（`MediaSessionManageriOS::sessionWillEndPlayback`），哪怕下一首马上开始；真机不允许从后台重新激活，应用随后被挂起。`src/mobile/backgroundAudioKeepAlive.ts` 在一起听播放期间同时播一条静音 WAV，用户暂停 1.5 秒后或 60 秒没有下一首时停止。注意：
  - 不要用 `loop` 属性，WebKit 有时循环一次后停在 0 秒；现在是 60 秒的文件播到 40 秒手动跳回。
  - 不要和歌曲同时启动。WebKit 把最近被用户点过的媒体当作锁屏上的那一个，所以延迟 6 秒。
  - 不要静音（`muted`）或把音量设为 0，那样不算在播放。
- `useMusicAudioRouting` 在 `ended`/`emptied` 时申请后台时间，只是补充，单靠它不够。
- 模拟器允许从后台重新激活，所以听感上看不出差别，要看系统日志：切歌时不应出现 `maybeDeactivateAudioSession … tried to set inactive AudioSession` 和 `starting timer to release a foreground assertion`。进后台约 30 秒后的 `Background task expired` 是模拟器没有系统媒体服务保护造成的，与切歌无关。
- 真机后台的歌曲事件和页面冻结时长会写进诊断日志，范围名是 `music-background`。

### 回到前台与更新检查

- 回到前台时先用 `isActiveChannelAlive` 向本机回环通道发 `OPTIONS`，通道自己返回 204，不经过服务器。只有两次都没有响应才重建通道和 Socket。无条件重建会触发 `dispatchRoomMediaTeardown`，清空歌曲并重新进房。
- 更新检查与另外两端共用 `useAppUpdate.ts`，只认 Release 里的 `.ipa`（可以带 `unsigned`）。Release 没有附 IPA 时，iOS 会显示“当前已是最新版本”，所以每次发布都要附上。
- `inspect-unsigned-ipa.py` 检查的私密字符串从 `release/private-markers.txt` 读取，每行一个，该目录不入库。不要把它们写回脚本，脚本是公开的。

### 影片播放与弹层动画

- iOS 原生打不开 MKV 和 TS，`needsContainerRemux` 让这两种容器始终走 playsvideo，不看影片的“浏览器转码”开关。
- WebKit 的 MSE 不支持 MP4 里的 Opus，要转成 AAC。Opus 裸包没有同步头，必须先由 `vendor/playsvideo/dist/pipeline/ogg-opus.js` 封装成 Ogg 再交给 ffmpeg。
- WebKit 不加速带采样点的 `linear()` 曲线，动画会改由页面主线程逐帧计算。`motion.css` 在 iOS 上使用贝塞尔曲线，新增动画时不要直接写 `linear(…)`。

## 开发环境与共享目录协作

| 项目 | 实测值 |
| --- | --- |
| 虚拟机快照 | `before-ios-stage0`（装工具前停机创建） |
| 主机架构与系统 | `x86_64`，macOS `26.7.5`（`25G450`），8 核 / 32 GB 内存 |
| Xcode / SDK | Xcode `26.5`（`17F42`），`iPhoneSimulator26.5.sdk` |
| 工具链 | Node `v24.18.0`、Go `1.26.8`、Rust `1.95.0`（含 `aarch64-apple-ios` / `x86_64-apple-ios`）、`protoc 29.3` |
| 宿主机共享挂载 | `~/ReimsWindowsDrives/E/codex-build/ZViewer/ZViewer-client`（只读 WebDAV，直接读取 Windows 仓库最新代码）；`~/ReimsShareMount`（可读写 WebDAV，用于回传 IPA 等构建产物）；Mac 本地 APFS 工作目录 `~/work/ZViewer-client` |

**不要直接从只读共享挂载同步刚改过的源码**：2027-01-02 用 `rsync` 复制时，挂载返回了过期的文件大小，文件末尾被补了空字节，导致编译失败。改用 `git ls-files` 列表打成 `tar.gz`，经 SFTP 上传后解压。

### 已解决的工程工具链细节

1. **Capacitor 8.5.2 SPM 与 iOS 26.0 冲突**：`npx cap sync ios` 会向 `Package.swift` 写入 `swift-tools-version: 5.9` + `.iOS(.v26)` 导致 Xcode 26 解析失败。已通过 [scripts/sync-ios.mjs](../scripts/sync-ios.mjs) 自动规范化为 `.iOS("26.0")` 并同步三端版本号，`test:packaging` 已固化断言。
2. **模拟器 Keychain `-34018`**：模拟器构建若带 `CODE_SIGNING_ALLOWED=NO` 会缺少默认 entitlement 导致 Keychain 报 `OSStatus -34018`；模拟器调试改用 ad-hoc 签名（`CODE_SIGN_IDENTITY="-" CODE_SIGNING_REQUIRED=NO`）即可正常读写 Keychain；真机设备包经未签名 archive 后由用户重签侧载获得应用标识。
3. **Xcode 26 `UIRequiresFullScreen` 警告**：保留 `UIRequiresFullScreen = false` 仅产生弃用提示，不影响构建。
4. **Go 在 iOS arm64 上会改当前目录（x86_64 模拟器测不出来）**：Go 运行时（`runtime/cgo/gcc_darwin_arm64.c` 的 `init_working_dir`）把进程当前目录从 `/` 改为 `…/App.app`，`gcc_darwin_amd64.c` 没有这段代码。原生代码不要依赖当前目录，也不要写 `URL(fileURLWithPath: "")`；网页资源路由必须使用 `ZViewerRouter`，升级 Capacitor 时保留。要在 Intel Mac 上复现，可用 `SIMCTL_CHILD_DYLD_INSERT_LIBRARIES` 注入一个在构造函数里 `chdir` 到应用目录的动态库，应用代码不用改。

## 验证证据汇总

### 1. 脚本、Go 与 Rust 单测（已通过）

- **Windows 全量回归（14 组 `test:*` + `typecheck`）**：全部 823/823 用例通过，0 失败：
  - `typecheck`、`test:piik`（80/80）、`test:music:toolbar`（8/8）、`test:music:miuix`（6/6）、`test:miuix:round7`（4/4）、`test:bilibili`（98/98）、`test:alignment`（219/219）、`test:maintenance`（322/322）、`test:connection`（28/28，含 Swift `CAPPluginMethod` 全量合同与平台比较白名单守卫）、`test:batch3`（9/9）、`test:live`（11/11）、`test:upstream`（6/6）、`test:packaging`（13/13，含三端版本号一致与 SPM 校验）、`test:harmony`（16/16）、`test:playsvideo`（3/3）。
- **Go 单测与安卓库重编**：`native/bilicore` 下 `go test ./...` 通过（含 `capacitor://localhost` 回环来源白名单与非法来源 403 测试）；已重编安卓 `ZV-Android/app/libs/bilicore.aar`（3.1 MB）与 iOS `Bilicore.xcframework`（`ios-arm64` + `ios-arm64_x86_64-simulator`）。
- **Rust 组网桥单测与动态库构建**：`native/easytier-ohos/bridge` 新增操作码 `5`（JSON 配置入参、节点过滤、19333–19400 端口挑选、内存 TOML 生成与安全校验）；主机 `cargo test` 3/3 通过；成功产出动态 `ZVMesh.xcframework`（`ios-arm64` + `ios-x86_64-simulator`）。

### 2. 模拟器实测证据（iOS / iPadOS 26.5）

- **阶段 0 摸底（`iPhone 17 Pro` & `iPad Pro 11-inch (M5)`）**：
  - `isSecureContext = true`（主线程 & Worker）、`crypto.randomUUID()` 可用、`navigator.mediaDevices.getUserMedia` 存在。
  - ATS 实测：默认 ATS 放行回环与局域网数字 IP，拦截外部非 Apple 域名明文 HTTP；开启 `NSAllowsLocalNetworking = true` + `NSAllowsArbitraryLoadsInWebContent = true`（不全局关闭 ATS）后全部放通。
  - `location.origin` 与 `new URL('capacitor://localhost/...').origin` 在 iOS 26.5 WebKit 均为 `"capacitor://localhost"`（`url-proxy.ts` 仍按协议+主机显式比较并补 Node 单测）。
  - MSE：iPhone 主线程与 Worker 均仅有 `ManagedMediaSource`（无标准 `MediaSource`）；iPad 两者均有；支持 H.264/HEVC/AV1，不支持 VP9。
  - 系统限制：`captureStream` / `webkitCaptureStream` 在双端均为 `false`（已隐藏音乐音量均衡与音频可视化开关）；`video.volume` / `audio.volume` 在模拟器可写（走 macOS 音频栈，**不代表真机**，代码保留写入读回探测及语音 WebAudio `GainNode` 回退）。
  - `OffscreenCanvas`（2D + WebGL2）与同步/异步 `WebAssembly` 在主线程和 Worker 均可用；`SharedArrayBuffer = false`。
- **阶段 1–5 综合冒烟（`iPhone 17 Pro` 模拟器，Xcode 26.5 完整构建）**：
  - 共享 Miuix 界面在 iPhone 与 iPad 均正常启动渲染，浅色页面顶部状态栏已通过 `PlayerDisplay.setSystemBarStyle` 切换为深色文字。
  - `CredentialVault`（Keychain `save/read/remove`）、`ServerConnection`（HTTP 探测、自签名 HTTPS 严格拦截与例外放行、`capacitor://localhost` 回环通道、`requestOriginalServer`）、`ExternalLinks`（非法域名拒绝）、`PlayerDisplay`（沉浸、方向、亮度、状态栏）、`BilibiliProxy`（Go 代理启动与 `capacitor://localhost` 来源通过）、`SystemMediaSession`、`AudioRouting`、`EasyTier`（动态 `ZVMesh.framework` 加载、`status`/`start` 校验/`stop`）全部在模拟器运行通过。

### 3. 真机核验清单（以下各项均 **未验证**，需用户真机确认）

1. **安装与基础外壳**：重签未签名 ARM64 IPA 侧载到 iOS 27 真机冷启动、断网显示连接页、公信 HTTPS / 自签名 HTTPS / 局域网 HTTP 登录、重启后 Keychain 密码持久化与删除后彻底清除、刘海/灵动岛/Home 条/横竖屏/软键盘弹层高度、iPad 分屏与台前调度、设置页“诊断日志”导出与脱敏检查。
2. **房间与前后台恢复**：与安卓或鸿蒙跨端同房，验证同步播放/暂停/拖动/切集/审批/退房；切后台挂起一段时间后回前台，确认 `rebindActiveServerPolicy` 重建回环并自动恢复 Socket 连接；受保护媒体与投屏票据鉴权。
3. **媒体格式与系统集成**：
   - MP4、HLS、B站（扫码登录、相册保存二维码、多 P 定位、DASH 分离音视频）、AniCh 与自动弹幕、FLV（iOS `mpegts.js` 直播追赶与断流重连）、Twitch、OBS WHIP 观看、MKV 重封装与 JASSUB 字幕渲染性能和字体加载。
   - **音量与系统限制实测**：验证真机上 `video.volume`/`audio.volume` 是否只读、音量滑条/手势是否自动隐藏、音乐设置页中音量均衡与频谱开关已隐藏。
   - 后台音频续播（锁屏/退后台不断音、音乐背景视频自动暂停）、锁屏与控制中心的歌名、封面、歌词行、切歌和拖动，锁屏后连续自动切歌（含 B站音源）、蓝牙耳机切换、来电中断后恢复、亮度手势与退出恢复、WebKit 画中画。
4. **语音与观看投屏**：房间语音双向通话（含麦克风授权与拒绝提示、语音成员单独音量 WebAudio `GainNode` 调节、语音期间 `AudioRouting` 不破坏 WebKit 采集路由）、观看他人投屏与 OBS 推流（横屏网页全屏、弱网重连、退房清理）。
5. **自动组网（EasyTier）**：对接含 `/api/easytier/hint` 的服务端（PR #69），验证局域网权限弹窗授权与拒绝回退、无 VPN 扩展下进程内 `no_tun` 端口转发（`127.0.0.1:19333–19400`）、挂起恢复重建、退出登录停止组网，以及确认登录密码与刷新令牌未经过组网通道。

## 变更记录

- **2027-01-02（2.8.3 发布）**：用户真机反馈切回应用时一起听重新加载，声音断 1 到 2 秒；并要求 iOS 支持更新检查。
  - **根因**：每次回到前台都重建回环通道和 Socket，不管通道是否还能用。应用靠后台音频一直在运行，通道并没有失效。
  - **修复**：先检查通道是否存活，见“回到前台与更新检查”。更新检查的代码原本就支持 iOS，但以前的 Release 没有 IPA；现在随 Release 提供，并增加回到前台时的检查。
  - **验证**：iPad Pro 11-inch (M5) / iOS 26.5 模拟器，后台 11 秒后返回。改前 3 次都重新进房并中断约 1 秒，改后 2 次都没有重连，播放连续；拦截通道检查模拟通道失效时仍会重建。更新检查用模拟的新版本数据确认会弹出，并能打开系统浏览器。14 组脚本测试 845/845 通过。
  - **未验证**：2.8.3 的真机表现。
  - **产物**：IPA SHA-256 `7477fb3e000d8a86d8c1f1603cc75f02337e68d69e1ac183ea46e370929c4b3c`（仅构建时计算一次）。
- **2027-01-02（Jellyfin 影片、后台切歌、弹层掉帧）**：用户在 iPad 上反馈 2.8.1 仍不能后台自动切歌，NAS 的 Jellyfin 影片播不了，打开浏览器转码后报 `cannot find sync word`，添加影片时掉帧。
  - **影片**：片源是 MKV + HEVC 10-bit + Opus。开关默认关闭时交给原生播放，必然失败；打开后 Opus 裸包没有封装就交给 ffmpeg。两处都已修复。另外修复 mediabunny 的合帧时间戳（簇尾几帧时间相同，段尾会缺声音），见 `vendor/MEDIABUNNY-LOCAL-PATCHES.md`。
  - **后台切歌**：新增静音保活，原理见“锁屏与后台播放”。
  - **掉帧**：弹层动画改为由系统合成器执行。改前合成层树上没有动画，改后有。
  - **验证**：iPad Pro 11-inch (M5) / iOS 26.5 模拟器跑完整应用，连接测试服务器：同一部剧在开关关闭时正常起播，跳到 15:00 正常，无丢帧；后台自然切歌时不再停用音频会话，锁屏进度连续，暂停和续播正常。14 组脚本测试 840/840 通过。
  - **自动跳过**：自动切歌切到放不了的歌（如无 VIP 权限）时，重试 3 次后跳到下一首，连续 5 首放不了则停止；用户手动点的歌仍停下提示。模拟器后台实测约 7 秒后跳过，期间没有停用音频会话。
  - **产物**：版本号改为 `2.8.2` / `282`（三端源码一致，安卓和鸿蒙未构建、未发布），构建 `release/ZViewer-iOS-2.8.2-unsigned.ipa`（`47,802,213` 字节，SHA-256：`2cbe9387d77ae20da6580f71e0259993eea24993409887d376556d936e0dc335`，仅构建时计算一次），`inspect-unsigned-ipa.py` 通过。加上跳过功能后脚本测试为 844/844。
  - **未验证**：真机锁屏后的连续切歌、真机帧率，**待用户重新侧载核验**。
- **2027-01-02（锁屏信息、后台切歌与横屏播放卡）**：用户真机反馈锁屏只显示“ZViewer”和 ±10 秒、后台不能切下一首、横屏左侧播放卡空白多。
  - **修复**：删除不生效的 `SystemMediaSessionPlugin.swift`，改走 `navigator.mediaSession`；新增 `AudioRouting.setTrackChanging`；横屏播放卡补上播放模式和播放队列按钮，封面占满控件以外的高度，音量滑条在不能改音量的设备上隐藏。
  - **验证**：iPad Pro 11-inch (M5) / iOS 26.5 模拟器中，用正式 Swift 壳加只含正式 hook 的测试页，系统日志确认歌名、歌词行、400×400 封面已写入，可用命令为 `NextTrack` / `PreviousTrack`，不再有 `SkipForward` / `SkipBackward`；切到后台连续自动切歌正常，下一首延迟 15 秒也能续播。播放卡用真实组件在 1389×970、1133×744、1280×800、1376×1032、800×700、1000×540 量过，无溢出。
  - **未验证**：真机锁屏显示、点按切歌按钮、真机后台挂起时的续播。
  - **产物**：按用户要求把版本号改为 `2.8.1` / `281`（三端源码一致，安卓和鸿蒙未构建、未发布），构建 `release/ZViewer-iOS-2.8.1-unsigned.ipa`（`47,798,427` 字节，SHA-256：`8001523cf9ae5cb33cb5168ead137ad43b69606551f8d746666b50e695c065dc`，仅构建时计算一次），`inspect-unsigned-ipa.py` 通过；真机验证状态：**待用户重新侧载核验**。
- **2027-01-02（真机黑屏根因修复）**：上一版在用户 iPad 上仍然黑屏，看门狗显示“页面未完成渲染（url=(nil)）”。
  - **根因**：`Bilicore` 是 Go 静态库，Go 在 iOS arm64 启动时把当前目录改为 `…/App.app`。Capacitor 的 `CapacitorRouter` 用 `URL(fileURLWithPath: "")` 判断首页空路径的扩展名，结果得到 `app`，于是去读 `public` 目录而不是 `index.html`，导航在临时阶段失败。上游同类报告见 ionic-team/capacitor#7844、#6974，修复 PR #7831 未合并。下一条记录中的 SceneDelegate、透明度和 `ZVMesh` 延迟加载改动没有解决这个黑屏。
  - **修复**：`ZViewerBridgeViewController` 覆盖 `router()`，改用只按字符串判断扩展名的 `ZViewerRouter`；`test:packaging` 新增对应断言。
  - **验证**：iPad Pro 11-inch (M5) / iOS 26.5 模拟器注入改当前目录的动态库后，旧代码出现与真机相同的错误页，新代码正常进入连接页；不注入时新旧代码都正常。`test:packaging` 14/14、`test:connection` 28/28 通过。
  - **产物**：`release/ZViewer-iOS-2.8.0-unsigned.ipa`（`47,804,639` 字节，SHA-256：`313a0e465ca521f5bdbed2414188c27a62a068d413365d7845c78d56c09e1a8a`，仅构建时计算一次），`inspect-unsigned-ipa.py` 通过；真机验证状态：**待用户重新侧载核验**。
- **2027-01-02（真机侧载白屏/卡启动图与图标修复，未签名 IPA 重构）**：针对用户真机（iOS 27.2.1，轻松签/自签证书侧载）反馈的“不显示应用图标、点击后卡启动图/黑屏/白屏且无弹窗”完成根因排查与修复并重打包：
  - **应用图标与启动页**：将 Capacitor 默认蓝色占位图替换为 ZViewer 正式图标（1024×1024 不透明 RGB PNG `AppIcon-512@2x.png`），同步替换 `LaunchScreen.storyboard` 与 `Splash.imageset` 为深色 `#111417` 背景 + 居中 ZViewer 图标；`inspect-unsigned-ipa.py` 增加 `AppIcon` 非占位图断言。
  - **SceneDelegate 与 WebView 启动生命周期**：移除 `Info.plist` 中与代码化 `SceneDelegate` 冲突的 `UIMainStoryboardFile` 与 `UISceneStoryboardFile`（消除双重 `UIWindow` / `CAPBridgeViewController` 初始化竞态），移除 `AppDelegate` 冗余 `window` 属性，修复 `ZViewerBridgeViewController.viewDidLoad()` 将 `webView.isOpaque = false / .clear` 覆盖 Capacitor 透明度状态的问题，并新增 6 秒启动看门狗（未挂载时自动重载一次，仍失败则在屏幕展示原生错误详情与“重新加载”按钮，避免静默白屏/黑屏）。
  - **ZVMesh.framework 重签兼容性与延迟加载**：为 `native/easytier-ohos/bridge/build.rs` 补充 `-current_version 2.7.2 -compatibility_version 1.0.0`；`scripts/build-easytier-ios.sh` 补齐 `CFBundleDisplayName`/`DTPlatformName`/`UIDeviceFamily`/`UIRequiredDeviceCapabilities` 并以 `plutil -convert binary1` 生成二进制 `Info.plist`；`EasyTierPlugin.swift` 改为 `dlopen`/`dlsym` 按需加载 `Frameworks/ZVMesh.framework/ZVMesh`（主二进制不再硬链接 `ZVMesh.framework`，仍保留 `Embed Frameworks` 内嵌供 LGPL 替换与按需调用）。
  - **构建与校验**：产出新版 `release/ZViewer-iOS-2.8.0-unsigned.ipa`（`47,803,984` 字节，SHA-256：`b55b40690d6b0ca700f6f439e4622ef0753c38a935bc840fcc6c165f5779cf75`，仅构建时计算一次），通过 `inspect-unsigned-ipa.py` 全部断言与 `codesign --verify --deep --strict` 干跑；真机验证状态：**待用户重新侧载核验**。
- **2027-01-02（未签名设备 IPA 首次构建）**：按用户指示在 Mac 虚拟机执行 `ZV-iOS/scripts/build-unsigned-ios.sh`，构建仅含 ARM64 设备切片的 `Bilicore.xcframework`（`ios/arm64`）、动态 `ZVMesh.xcframework`（`aarch64-apple-ios`）与 Release Archive，产出 `release/ZViewer-iOS-2.8.0-unsigned.ipa`（`43,711,958` 字节，SHA-256：`605d6caf0cd277ac7a03e02636ffc110da5cc381c046dab7634f5ffe5b3fde02`，仅在构建时做一次校验）。离线检查 `inspect-unsigned-ipa.py --skip-sha256 --expected-version 2.8.0 --expected-build 280` 全部通过：`com.zviewer.mobile`、`2.8.0` / `280`、`MinimumOSVersion = 26.0`、`UIDeviceFamily = [1, 2]`、主程序与 `ZVMesh.framework` 均为未签名/未加密 ARM64 设备 Mach-O（`platform = 2`）、随包 `HarmonyOS_Sans_SC.ttf` 哈希一致、无敏感测试凭据残留、含 `Bilicore` 与全部 9 个 Swift 插件。真机验证状态：**未验证**（待用户重签侧载核验）。
- **2027-01-02（阶段 2–5 完成）**：
  - 阶段 2（`ea413c7`）：新增 `rebindActiveServerPolicy` / `shouldRebindLoopbackOnResume` 前台挂起回环重建与 Socket 恢复，新增未签名 IPA 构建脚本 `ZV-iOS/scripts/build-unsigned-ios.sh` 与离线检查脚本 `ZV-iOS/scripts/inspect-unsigned-ipa.py`。
  - 阶段 3（`c79de93`）：新增 `src/platform/mediaCapabilities.ts` 统一 MSE（`MediaSource ?? ManagedMediaSource`）与音量/captureStream 探测；适配 `nativeQualityPolicy.ts`、`codec-capability.ts`、`playsvideo-engine.ts` 与 `vendor/playsvideo/dist/pipeline/codec-probe.js`；iOS 引入 `mpegts.js@1.8.2` 承载 FLV（安卓/鸿蒙保持 `flv.js`）；按能力隐藏无效音量滑条/手势与依赖 `captureStream` 的音乐开关；完整实现 Swift 版 `BilibiliProxyPlugin`、`SystemMediaSessionPlugin`、`AudioRoutingPlugin`。
  - 阶段 4（`b8f373b`）：`usePiikVoice.ts` 增加 WebAudio `GainNode` 远端语音音量回退（应对真机只读 `audio.volume`）；`ZViewerBridgeViewController` 开启内联播放、WebKit 画中画与无手势阻断媒体配置。
  - 阶段 5（`8fa04af` 及后续构建修复）：扩展 `native/easytier-ohos/bridge` 支持 Apple 动态库与操作码 `5`（JSON 配置内存生成+校验+Rust 单测），新增 `scripts/build-easytier-ios.sh` 产出动态 `ZVMesh.xcframework`，补齐 `public/licenses/EasyTier-GPL-3.0.txt` 与声明，实现并注册 `EasyTierPlugin.swift` 接入 Swift 合同校验，在 Mac 完整构建并通过阶段 1–5 模拟器冒烟与 Windows 全量 14 组回归。
- **2027-01-02（阶段 1）**：完成平台识别、平台白名单守卫、`url-proxy.ts`、`native/bilicore` 来源白名单、脱敏诊断日志导出与阶段 1 Swift 插件及模拟器验证（`8fc6fd4`、`4830497`）。
- **2027-01-02（阶段 0）**：虚拟机快照 `before-ios-stage0`、Node/Go 安装、空壳 `ZV-iOS/` 初始化、双模拟器启动与 6 项摸底清单实测（`3435158`、`522ed4a`、`18e9cfc`）。
