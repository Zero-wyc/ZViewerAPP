# ZViewer 客户端

<img src="public/favicon.jpg" alt="ZViewer" width="88" height="88" />

ZViewer 是一款手机和平板客户端，用来和朋友一起看视频、一起听音乐、接收投屏和进行房间语音。使用前需要准备可访问的 [ZViewer 服务端](https://github.com/Zero-wyc/ZViewer)，再在 App 中填写地址并登录。

[GitHub 最新版](https://github.com/Zero-wyc/ZViewerAPP/releases/latest) · [GitCode 国内下载](https://gitcode.com/Zero-wyc/ZViewerAPP-Release) · [反馈问题](https://github.com/Zero-wyc/ZViewerAPP/issues) · [历史更新](CHANGELOG.md)

## 下载与安装

当前版本为 [2.8.3（283）](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.8.3)。国内用户可从 [GitCode 镜像](https://gitcode.com/Zero-wyc/ZViewerAPP-Release) 下载最新安装包。校验文件见 [SHA256SUMS.txt](https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.8.3/SHA256SUMS.txt)，旧版安装包见 [全部发行版本](https://github.com/Zero-wyc/ZViewerAPP/releases)。

| 平台 | 版本与下载 | 安装方式与系统要求 |
| --- | --- | --- |
| Android | [下载 2.8.3 APK](https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.8.3/ZViewer-Client-2.8.3-android.apk) | Android 7.0 / API 24 或更高版本，仅支持 **ARM64（arm64-v8a）**。允许安装该来源的应用后打开 APK。 |
| HarmonyOS | [下载 2.8.3 HAP（未签名）](https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.8.3/ZViewer-Client-2.8.3-harmonyos.hap) | HarmonyOS 6.1 / API 23 或更高版本。先用自己的证书签名，再通过 DevEco Studio 或 HDC 安装。 |
| iOS / iPadOS | [下载 2.8.3 IPA（未签名）](https://github.com/Zero-wyc/ZViewerAPP/releases/download/client-v2.8.3/ZViewer-Client-2.8.3-ios-unsigned.ipa) | iOS / iPadOS 26.0 或更高版本，仅支持 ARM64 设备。用自己的证书重签后侧载，不能直接点击安装。 |

Android 沿用既有发布签名，可直接覆盖旧正式版。HarmonyOS 从 2.8.3 起、iOS 一直提供未签名安装包，只有签名一致时才能覆盖安装。卸载前请保存服务器地址和设置，卸载会清除本机数据。

双端内置界面、字体和播放器，首次启动无需另行下载运行时。Android 安装时会展开原生库，HarmonyOS 按需解压随包资源。**客户端目前不支持 Live2D**，服务端的独立功能不受影响。

## 2.8.3 更新了什么

- **iOS / iPadOS 客户端。** 与另外两端使用同一套界面，支持后台连续播放、锁屏显示歌曲信息和自动组网。暂不支持主动共享本机屏幕。
- **AniCh 番剧源。** 播放时自动匹配弹幕，需要服务端 v5.6.2 或更高版本。
- **自动跳过放不了的歌。** 一起听自动切歌遇到没有权限的歌时，会接着播放下一首。
- **更新提醒。** 三端启动和回到前台时都会检查新版本。

OBS WHIP 推流仍需要服务端 v5.6.1 或更高版本，以及支持 WHIP 输出的 OBS 30 或更高版本。浏览器播放使用服务端提供的网页，需单独更新服务端网页资源。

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

B 站点播可选择房主身份或本机账号解析，`cliOnly` 内容仍要求各成员自己的账号具备播放资格。双端内置 CLI 解析器，支持直播本机转发。番剧默认聚合搜索全部站点，合并同名结果后可选择来源。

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

iOS 需要在 macOS 上用 Xcode 构建，运行 `bash ZV-iOS/scripts/build-unsigned-ios.sh` 生成未签名 IPA。见 [iOS 维护文档](docs/ios-maintenance-architecture.md)。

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
