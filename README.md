# ZViewer 客户端

<img src="public/favicon.jpg" alt="ZViewer" width="88" height="88" />

ZViewer 是一款手机和平板客户端，用来和朋友一起看视频、一起听音乐、接收投屏和进行房间语音。使用前需要准备可访问的 [ZViewer 服务端](https://github.com/Zero-wyc/ZViewer)，再在 App 中填写地址并登录。

[下载当前版本与发行说明](https://github.com/Zero-wyc/ZViewerAPP/releases/latest) · [反馈问题](https://github.com/Zero-wyc/ZViewerAPP/issues) · [历史更新](CHANGELOG.md)

## 下载与安装

下表列出 Android / HarmonyOS 2.5.1（251）的安装方式。各版本安装包见 [Releases](https://github.com/Zero-wyc/ZViewerAPP/releases)。

2.5.1 精简双端安装包，保留新版 B站解析、直播、番剧聚合、音乐、Piik 语音和投屏。**客户端目前不支持 Live2D**，已移除角色、模型、口型与摄像头动捕相关代码和资源。服务端的独立功能不受影响。

Android 仅支持 **ARM64（arm64-v8a）**；鸿蒙使用随包资源按需解压。界面、字体和播放器仍内置，无需首次联网下载运行时。安卓原生库安装时展开，下载大小不代表安装占用。详见 [Android 维护文档](docs/android-maintenance-architecture.md)与 [HarmonyOS 维护文档](docs/harmonyos-maintenance-architecture.md)。

发行提供 Android APK、HarmonyOS HAP 及构建时记录的 SHA256SUMS。源码使用 GitHub 自动归档，详见 [更新记录](CHANGELOG.md)及双端维护文档。

| 平台 | 版本与下载 | 安装方式与系统要求 |
| --- | --- | --- |
| Android | **2.5.1（251）** · [APK](https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.5.1/ZViewer-Client-2.5.1-android.apk) | 允许安装该来源的应用后安装。要求 Android 7.0 / API 24 或更高版本、ARM64 设备；不提供 x86 或 32 位 ARM 安装包。 |
| HarmonyOS | **2.5.1（251）** · [HAP](https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.5.1/ZViewer-Client-2.5.1-harmonyos.hap) | 要求 HarmonyOS 6.1 / API 23 或更高版本。通过 DevEco Studio、HDC 等设备支持的开发者安装方式安装，签名及设备授权需匹配；当前不是应用商店安装包。 |

Android / HarmonyOS 沿用既有发布签名；签名一致时可按平台规则覆盖旧正式版。卸载前请保存服务器地址和设置，卸载会清除本机数据。

## 2.5.1 更新了什么

- 移除 Live2D 支持、随包运行时及专用摄像头权限。
- 安卓启用原生库压缩、R8 和资源压缩；鸿蒙按需解压随包资源并使用有限内存缓存。
- B站点播可选择房主身份或本机账号解析；`cliOnly` 内容仍要求各成员自己的账号资格。
- 双端内置 CLI 解析器对齐新版源码，支持直播本机转发并修复直播追帧。
- 番剧默认聚合搜索全部站点，合并同名结果并提供来源选择。

## 第一次连接

1. 准备一个可访问的 ZViewer 服务端地址。可输入 `IP:端口` 并选择自动模式，也可填写完整 HTTP / HTTPS 地址；IPv6 地址带端口时使用 `[IPv6地址]:端口`。
2. 如果自己的 HTTPS 服务器使用自签名证书，在连接页允许该服务器使用不受信任的证书。此选项默认关闭，只对选定服务器生效。
3. 使用服务端账号登录；服务端允许游客时，也可以选择游客登录。
4. 在大厅加入房间，或在拥有权限时创建房间。有密码或入房审批的房间需要按提示完成准入。
5. 进入房间后选择一起看、一起听或投屏。添加媒体、控制播放和管理成员仍由房主身份与服务端权限决定。

建议使用 HTTPS。局域网 HTTP 也受支持；反向代理需放行 API、Socket.IO 与 Piik `/signal` WebSocket，并保留站点票据。

## 可以做什么

| 功能 | 使用方式 |
| --- | --- |
| 一起看 | 从 B站、Emby / Jellyfin、目录、番剧或 CMS 等已配置来源添加视频；按来源提供搜索、分 P、分集和批量添加。房主控制播放，观众按权限操作。 |
| 一起听 | 选择网易云或 B站歌曲，管理队列、查看歌词和评论、拖动进度；提供顺序循环、按顺序播放、单曲循环和随机播放。账号授权内容需要登录对应音乐账号。 |
| 投屏与屏幕共享 | 接收网页或桌面端的 WebRTC / OBS 投屏。Android / HarmonyOS 可在系统授权及设备支持时共享本机屏幕。 |
| 房间语音与聊天 | 在房间中打开语音入口，按需授予麦克风权限；支持聊天、成员列表和房间设置。播放控制申请与入房审批分别管理。 |
| 弹幕与字幕 | 支持弹幕显示、类型过滤及字幕。 |
| 外观与横竖屏 | 支持深浅主题、背景和布局设置。视频全屏按实际画面方向适配。 |

媒体内容和来源由使用者及服务端提供。本项目不附带服务端账号、影片或音乐资源；Kazumi 来源需在设置中手动启用。

### 一起听常用操作

1. 从音乐面板搜索歌曲、导入歌单或选择 B站视频，加入队列后播放。
2. 展开底部播放器查看完整歌词和进度；歌曲评论与播放列表可单独打开，关闭后回到播放器。
3. Android / HarmonyOS 点击播放模式图标，依次切换“列表循环 → 单曲循环 → 随机播放”；“按顺序播放（播完停止 / B站推荐连播）”可从右上角更多菜单选择。
4. 从音乐账号 / 设置入口登录并调整音质。

## 获取源码

从 [main 分支](https://github.com/Zero-wyc/ZViewerAPP/tree/main) 获取源码，或[下载 main 源码 ZIP](https://github.com/Zero-wyc/ZViewerAPP/archive/refs/heads/main.zip)。

## 本地开发

使用 Node.js 24 和 npm。先在仓库根目录安装依赖：

```sh
npm ci
npm run dev -- --host 127.0.0.1
```

共享前端检查：

```sh
npm run typecheck
npm run build
```

Android 原生构建需要 JDK、Android SDK / NDK 和 Go，版本要求见 [Android 维护文档](docs/android-maintenance-architecture.md)。生成网页资源并同步宿主后构建：

```powershell
npm run android:sync
cd ZV-Android
.\gradlew.bat assembleDebug
```

HarmonyOS 先运行 `npm run harmony:web`，再用 DevEco Studio 打开 `ZV-HarmonyOS/`，配置本机 SDK、设备授权和签名后构建。不要手改自动生成的网页资源，详见 [HarmonyOS 维护文档](docs/harmonyos-maintenance-architecture.md)。

iOS 目前处于重构规划阶段，后续在 macOS 上接入同一份 React 页面。见 [iOS 重构计划](docs/ios-rebuild-plan.md)。

正式签名需要自己的密钥、证书及授权材料。不要将密码、Cookie、令牌、签名文件或本机 SDK 配置提交到仓库。安装包的 SHA-256 在构建结束时计算一次，发布时复用对应校验文件。

## 代码与维护入口

| 路径 | 用途 |
| --- | --- |
| `src/mobile/`、`src/upstream/`、`src/platform/` | Android / HarmonyOS 的界面、共享业务和原生能力适配 |
| `ZV-Android/`、`native/bilicore/` | Android 原生宿主与共享 Go 解析核心 |
| `ZV-HarmonyOS/` | HarmonyOS ArkTS / ArkWeb 宿主 |
| `scripts/`、`docs/` | 构建工具、平台维护文档与重构计划 |
| `public/`、`vendor/` | 静态资源、媒体库及其本地补丁 |

维护文档：[Android](docs/android-maintenance-architecture.md) · [HarmonyOS](docs/harmonyos-maintenance-architecture.md) · [跨平台移植](PORTING.md) · [贡献指南](CONTRIBUTING.md)。

## 致谢与许可

原项目由 **Zero-wyc** 开发，本项目保留原作者署名与 [MIT 许可证](UPSTREAM-LICENSE)，感谢原作者提供播放器、同步、音乐与语音等基础功能。

第三方组件遵循各自许可证。`vendor/mediabunny` 保留 MPL-2.0 声明，依赖版本及移植说明见 [第三方说明](THIRD-PARTY-NOTICES.md) 和 [维护记录](vendor/MEDIABUNNY-LOCAL-PATCHES.md)。
