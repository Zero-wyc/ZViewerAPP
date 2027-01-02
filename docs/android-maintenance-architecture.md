# Android 客户端维护文档

## 2027-01-01 双端组网返工同步记录

- 鸿蒙端不再保留未经证实的第二份登录令牌。`30fcd6d^` 没有 `MobileSessionStore`，计划记录的 A4a、A6a、A6b 已通过，加入原生会话存储后 A1 仍失败。初次 `hdc list targets` 返回 `[Empty]`，启动本机模拟器后目标为 `127.0.0.1:5555`，但最终 arm64 HAP 因设备 ABI 不匹配无法安装，所以 `ZV_FLUSH_MS=0` 与 `ZV_FLUSH_MS=8000` 的真实设备对照未覆盖。结论是鸿蒙登录继续使用网页 `localStorage` 单一会话源。
- 鸿蒙 EasyTier bridge 的源码、版本提交号和可复现构建脚本已纳入 `native/easytier-ohos/` 与 `scripts/build-easytier-ohos.ps1`。构建固定到 EasyTier v2.7.2 提交 `2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c`，不包含本机路径、缓存或账户信息。
- 鸿蒙节点过滤已与 Android 的逐个过滤规则对齐，支持方括号 IPv6，并统一网络名和密钥的空白处理。核心纯逻辑现在由运行时测试覆盖。
- 鸿蒙服务在 `EntryAbility.onDestroy()` 调用 `dispose()` 后，可由新的 Ability 在 `onCreate()` 调用 `revive()` 恢复。缺少原生库时只关闭组网能力，登录仍走原地址。
- 正式 HAP ABI 检查已加入 `test:packaging`。ARM64 库必须存在，x86_64 库会触发失败。鸿蒙原生库压缩保持关闭，因为压缩收益虽然明显，当前支持范围内还没有完成加载和后台恢复的设备证明。
- 最终 HAP 构建成功，包内只含 `libs/arm64-v8a/libzvmesh.so`。模拟器安装原始错误为 `install parse native so failed` 和 ABI 不匹配。未把模拟器 x86_64 临时库纳入发布源码。
- 主分支补齐 Harmony 网页桥接声明：`HarmonyNativeBridge`、ArkTS `Index.ets` 和 `bridge-bootstrap.js` 共同暴露 EasyTier 状态、启动、停止与能力字段。缺少原生库时仍保持直接地址回退，`test:harmony` 与 TypeScript 类型检查覆盖该契约。

维护入口：[当前基线](#当前维护基线2026-12-31) · [架构源码](#架构与源码入口) · [构建与清理](#构建发布与清理) · [历史记录](#历史版本记录)

## 当前维护基线（2026-12-31）

- PR #4 的 Android EasyTier 自动组网修复由 `src/mobile/useConnectionFlow.ts` 集中管理连接检测、令牌归属、会话恢复、候选服务器和组网状态。`App.tsx` 只负责页面状态与动作调用。HarmonyOS 复用地址检测、会话恢复和已保存服务器流程，在没有 EasyTier 原生能力时使用检测通过的隧道地址。
- 探测使用隔离请求，确认可达后才安装新的原生通道。组网地址仅作为内部传输目标，分享链接、房间顶部地址、会话和已保存服务器保留稳定的原地址。探测期间不更换当前通道，探测成功并等待登录操作完成后才切换通道和重连 Socket。账号登录、游客登录、会话恢复、令牌续签和组网信息读取都经原地址的短时隔离请求完成，避免替换正在播放媒体或 Socket 的主通道。
- EasyTier 组网从启动时计时，约 20 秒后开放原地址登录，组网继续在后台重试。启动恢复显示加载状态，后台恢复被手动登录取消后不会覆盖手动会话。账号会话只向签发它的服务器发令牌，过期账号先经原地址续签，失败后不改领游客身份。组网在房间内就绪时只记录待切换地址，离开房间后才切换并重建 Socket。
- Android `EasyTierPlugin` 的转发端口固定在 19333–19400，残留进程回收会核对记录 PID 和命令行。销毁清理在后台线程执行，状态 CLI 轮询间隔为 10 秒，停止或退出后只删除本次实例拥有的配置文件。每次启动使用唯一配置文件名，清理不会按共享偏好误杀新进程或误删新配置。HTTPS 证书例外只作用于当前有效连接策略。
- `libeasytier_core.so` 与 `libeasytier_cli.so` 使用官方 EasyTier v2.7.2 Magisk arm64 包。v2.7.2 客户端与 v2.6.4 Windows 宿主已完成本地互通验证，双方建立对等连接，通过宿主虚拟 IP 的本机转发接口返回 HTTP 200。测试使用临时 x86_64 包与 API 33 模拟器，不能替代正式 ARM64 实机验证。根目录和 `public/licenses/` 保留 EasyTier LGPL-3.0 说明。
- EasyTier 配置启用 Inbound 与 Forward 默认拒绝链，阻止同组成员通过手机虚拟 IP 主动访问本机服务。手机主动连接宿主的响应由 EasyTier 跟踪放行。管理 RPC 仅绑定本机回环地址。
- 连接回归覆盖真实单通道替换、跨服务器令牌隔离、账号续签优先、手动登录取消恢复、候选删除后的密码隔离、组网硬上限与组网中直接登录。
- 登录前读取组网信息的身份策略与启动时机集中在连接 hook 中。允许临时游客令牌读取（既定策略）。已有账号先续签并将新令牌交给恢复流程，不降级游客。登录或会话恢复进行中不做匿名读取；读取返回后若已有账号会话，也不再领取游客身份，避免游客 Cookie 覆盖账号。
- 证书例外探测失败时，只有严格 HTTPS 探测也确认 TLS 或端口不可用，自动模式才会改试 HTTP。两次结论冲突（证书错误或服务器有响应）时直接报错；严格探测成功则按严格 HTTPS 连接。
- 当前组网只校验共享网络凭据与宿主虚拟 IP，没有绑定宿主节点身份。同组成员冒用宿主虚拟 IP 时，真实宿主离线后可能接管该地址。本地隔离网络已复现，协议层身份校验另行处理。
- 2026-12-16 排查 `frp-put.com:24478` 证书异常：站点 HTTPS 证书链不受系统信任，但 API 在允许不受信任证书时可正常返回；修复原生兜底探测将严格校验证书结果误报成最终失败的问题。安卓端证书例外由 Go 原生网络层处理。
- Android / HarmonyOS 当前维护版本为 2.8.3 / 283，已发布，对齐服务端 `v5.6.3`。NAS 部署独立于客户端构建。
- 上游对齐默认保留客户端界面。网页端针对移动浏览器的布局、弹层和交互适配仅在明确要求时移植。
- **客户端目前不支持 Live2D**：不提供角色显示、模型导入、动作表情、语音口型或摄像头动捕。已移除入口、模块、Cubism/MediaPipe/Pixi 依赖、静态资源及专用摄像头权限。后续同步服务端更新时，不得自动恢复此功能。
- 保留 B站点播/直播、Twitch 直播与往期直播（Beta，手机端经服务器中转）、房主身份解析与候选 CDN 自动换节点、番剧聚合、音乐、弹幕字幕、Piik 语音与投屏，以及完整中文字体和 FFmpeg 等在用播放器资源。
- Android 仅发行 ARM64，启用原生库 ZIP 压缩、R8 和资源压缩；HarmonyOS 解压随包网页资源，保留离线启动能力。
- iOS 新宿主将在 macOS 上接入这份共享前端，实施顺序见 [iOS 重构计划](ios-rebuild-plan.md)。
- 旧记录描述当时状态；2.5.0 的 Live2D 支持已在 2.5.1 移除。

## Miuix 界面（2026-12-31，随 2.8.0 发布）

- 新界面代码在 `src/mobile/miuix/`：`tokens.css` / `motion.css` / `components.css` 是设计变量和组件样式，`bridge.css` 让未改版的页面沿用新配色，`glass.ts` 决定玻璃档位，`layers.tsx` 是下拉、底部弹层、对话框共用的底座，`MiuixAppearance.tsx` 把主题写到 `<html>`。
- 玻璃分折射、模糊、纯色三档。自动档在 Chromium 120 及以上用折射，更低用模糊；精简动画、系统降低透明度或内核不支持时用纯色。一起看和投屏房间里打开的新弹层由底座统一降为纯色，不对视频做实时模糊。
- 背景新增 `backgroundMode`。`backgroundImage: null` 仍表示默认壁纸，老存档不受影响；选纯色时保留原来的图片和调整值。
- `VITE_ZVIEWER_UI` 是构建时的界面总开关，默认新界面；设为 `classic` 回到旧界面（`ClassicHome.tsx`、`AboutApp.tsx` 和 `MobileAppearance.tsx` 里的旧分支）。全部页面换完后删除开关和旧代码。
- 已改版：连接页、房间列表、服务器页、设置、外观与背景、创建房间、哔哩哔哩账号、检查更新。房间内的一起看、一起听、投屏仍是原来的结构，只换了配色和字体。
- 已改版的共用件：按钮、输入框、数字框、开关、滑块、选择框、下拉框、分段切换、弹窗、卡片、标签、提示、进度圈（`src/upstream/components/ui`）。对外参数不变，上游文件里只有钩子和少量结构改动，外观集中在 `miuix/bridge.css` 最后一节，改动清单见 `PORTING.md`。`VITE_ZVIEWER_UI=classic` 不会把这些共用件变回旧样式，一起看的房间页面从第 3 批起也不再有旧样式。
- 选择框和下拉框的菜单、上游 `Modal` 都接到 `layers.tsx`：返回键和 Esc 先关菜单再关弹窗。以前菜单没有登记返回键，按返回会直接关掉弹窗。系统全屏时弹层和提示挂到全屏元素里，否则看不见。
- 是否用纯色档只由 `layers.tsx` 的 `useLayerSolid` 判断，弹层开着时切换房间模式也会跟着变。一起看和投屏房间里，弹窗、菜单和弹窗里嵌套的内容，实际 `backdrop-filter` 都是 `none`。新增弹层要从这里取，不要自己判断。
- `Modal` 在宽度小于 768 时贴底升起，标题居中，左侧固定有 44 大小的关闭按钮；高度跟随可视区域，键盘弹出时缩短，内容区滚动。`keepMounted` 的面板关闭后仍持续更新，其余弹窗收起途中保留关闭前的内容。
- 上游的 `message` 在客户端里改用底部提示条；有弹窗或底部弹层时移到顶部，不盖住底部按钮。普通提示不接收点击，带选择的提示不会被后来的提示挤掉。页面用 `data-snack-avoid="选择器"` 标出要避开的底部内容（聊天输入条、迷你播放条），提示自动排在它上方；弹窗接近满屏时排在标题栏下面。打开中的弹窗登记在 `miuix/openPanels.ts`，开始收起就移除。
- 登录前后共用外壳 `miuix/Home.tsx`：底栏三项（房间、服务器、设置）加创建按钮常驻，只换上面的内容。当前标签、确认框和创建房间的状态在 `App.tsx`，连接过程在 `useConnectionFlow.ts`，切换标签不会中断检测或组网。
- 连接页的 11 种状态由 `miuix/connState.ts` 从连接逻辑的字段推出，只读不改。组网先于登录就绪时，`meshCompleted` 先变为 true，通道要等登录写完会话后才切换，所以界面写“组网完成”，不写“正在使用组网”。支不支持组网只看 `easyTier.supported()`，平台接入后界面不用改。
- 组网中主按钮禁用，用旁边的“直接登录”。恢复会话期间锁住整张表单（地址、连接模式、证书、登录方式、用户名、密码）：此时改地址会取消恢复，却不会结束“正在恢复”。
- 恢复会话改走原地址（用户点“直接使用原地址恢复”，或组网等满 20 秒）时，`restoring` 先变为 false，登录结果稍后才到。`App.tsx` 用 `resuming` 表示这段等待，界面留在“房间”页，不闪回登录表单；成功、失败、改填地址或手动登录都会结束它。这段时间“服务器”页的表单可用，改填或手动登录会取消恢复。`useConnectionFlow.ts` 没有为此改动。
- 弹层和外观页共用 `layers.tsx` 的 `useOverlay`：返回键、Esc、底层滚动锁定、焦点归还，叠了几层时只关最上面一层。弹层退场时保留关闭前的内容，下拉菜单每次打开都按 `placement.ts` 重新定位。弹层、菜单、提示、底栏和收起后的标题都计入四个方向的安全区。
- 底部提示用 `snack()`，容器 `<Snacks />` 只在 `MiuixAppearance.tsx` 放一个，大厅和房间共用；不要再放到页面里，否则进房间后会丢失或重复。
- 界面按能力判断，不按“不是某平台”判断：“保存二维码”只在安卓显示，其他平台说明先截图。每个二级页面和弹层都有看得见的返回或关闭按钮，供 iOS 复用。
- 返回键顺序：最上面的弹层或外观页 → 回到起点标签（已登录或正在恢复为“房间”，否则为“服务器”）→ 退到后台。软键盘弹出时隐藏底栏，由 `miuix/keyboard.ts` 按可视高度判断；没有收到高度变化时，失去焦点 250 毫秒后也会恢复，切换输入框不会闪。
- 一起看（第 3 批，2027-01-01）：样式在 `miuix/room.css`，只属于房间的小组件在 `miuix/room/`（聊天页、提示条、片单缩略图、菜单锚点）。旧的 `mobile.css`、`appearance.css`、`design.css` 里还留着部分旧房间样式。第 6 批仅清理不再使用的入口，仍有引用的文件继续保留。
- 有视频的房间不做任何背景模糊：`MobileRoom.tsx` 在 `<html>` 上写 `data-over-video`，`room.css` 据此把所有元素和伪元素的 `backdrop-filter` 关掉。新加的元素不用单独处理，也不要在一起看里加依赖模糊才看得清的半透明底。
- 提示区在标签下方，不随内容滚动：断线、房主离线、入房申请由 `MobileRoom.tsx` 直接画；`WatchTogetherCore` 发出的跳转、暂停、继续播放申请经 `room/noticeHost.ts` 挂到同一处。全屏时提示区看不见，申请自动回到屏幕顶部的卡片。8 秒或 12 秒超时按拒绝处理，和原来一样。
- 聊天的收发、历史重试和自动滚动在 `CommentPanel.tsx` 的 `useRoomComments`，一起看的 `ChatPanel` 和一起听的评论面板共用。列表高度变化也会触发滚动事件，不能当成用户往上翻。
- 第 3 批返工（2027-01-01）：`RequestNotification` 使用 `openPanels` 和固定截止时间，在弹层打开时把申请卡片放到弹层标题栏下方并保持关闭按钮可用，动作只允许执行一次。`MobileRoom` 在弹层打开时撤回房间提示宿主，避免同一申请同时出现在底层提示区。相关回归在 `scripts/batch3-fixes.test.mjs`。
- 控制栏：竖屏是渐变条，低频操作在“更多”菜单；横屏仍是原来的面板。宽度小于 380px 时，时间放到进度条左上方，按钮和全屏控制保持至少 44px。竖屏全屏时时间单独占一行，“发送弹幕”只在全屏时出现在菜单里。
- 第 3 批返工的弹幕偏移输入使用 `danmakuOffset.ts` 保存分钟和秒的草稿，允许清空、单独输入负号和带符号数字键盘，失焦时再规范化。房间观众上限来自房间列表、创建参数或服务端设置事件，缺少服务器值时保持空值，不用默认 10。
- 第 3 批返工的聊天历史在关闭自动滚动时不会因断线重连首次载入而贴到底部。`SubtitleBrowser` 加载目录期间禁用旧行，并用目录请求代次拒绝迟到结果覆盖当前目录。
- 播放设置、播放信息、字体、字幕目录都用共用的 `Sheet`，返回键由弹层底座统一处理，`useNativeBack.ts` 不再单独认 `dialog[data-player-settings]`。弹层顶边贴着视频下沿，横屏时是右侧面板。从播放器外面打开设置用 `room/playerSettings.ts` 的 `openPlayerSettings()`。
- 单部影片的设置弹层关闭后保持挂载：开启 CLI 后的自动重载、直播线路切换可能还在进行，提前卸载会丢掉结果。
- 房间密码和观众上限分开保存，只提交改动的字段。客户端拿不到现有密码，一起提交会把密码清空。
- 添加影片、媒体库、挂载（第 4 批，2027-01-01）：样式在 `miuix/media.css`，共用部分在 `miuix/media/`（搜索栏、当前位置、文件列表、加载和出错占位、底部按钮、链接识别）。新片源直接用这几样，不要另写弹窗。
- `MoviePushPanel.tsx` 自己带弹层，`MobileRoom.tsx` 只传 `open`。它一直挂载，接口请求只在打开时发出。当前片源由“正在用的搜索页 → 文件页 → 链接识别结果”推出，没有单独的状态；链接识别在 `media/linkSource.ts`，只决定走哪条流程。
- 接近满屏的弹层给 `Sheet` 传 `height`（会带上 `data-tall`）：内容区撑满，底部提示排在 `.md-foot` 上方，不盖搜索框。搜索框等不随内容滚动的部分放 `top`。
- 管理挂载从“添加影片 → 管理挂载”打开。编辑时密码留空表示沿用原密码：WebDAV、OpenList、FTP 传 null 即可，Emby、Jellyfin 的接口把 null 当成清除，所以不带这个字段。测试连接的接口不认识已保存的挂载，要重新填密码。
- 没有数据源时番剧源页面也能关闭；以前 `disabled` 把关闭一起挡住了。
- 界面字体为 HarmonyOS Sans SC，安卓打包原始 TTF（20,617,156 字节），不裁剪、不转格式，打包测试校验哈希。密码圆点用系统字体绘制，避免长密码溢出。弹幕旧默认字体随存档升级到新默认，用户自选字体不变。

### 登录请求路径

- 网页统一调用 `src/platform/serverConnection.ts` 的 `requestOriginalServer`，请求只发往原地址，不经过组网通道，也不改动正在播放媒体和连接 Socket 的主通道。账号登录、游客登录、`/api/auth/me`、令牌续签和组网信息读取都走这里。
- 安卓：`ServerConnectionPlugin.requestOriginalServer` → Go `RequestServer`（`native/bilicore/mobile/server_connection.go`）。每次请求新建独立连接，总超时 15 秒，不跟随重定向，响应最多读 1 MB，不使用也不保存主通道的 Cookie。
- 登录请求用单独的线程池，可以同时进行：不会挡住探测和切换通道，取消后马上重试也不用等旧请求。`configure`、`probe` 仍按顺序执行。
- 取消登录后网页立即结束等待，但没有通知原生层停止，原生请求最多继续到自己的超时，结果会被丢弃。
- 原生缺少这个方法时直接报错，提示更新客户端，不退回网页请求。`scripts/connection-contract.test.mjs` 逐个比对网页调用的方法名与两端实际提供的方法名。
- 服务器返回 5xx 或请求超时，都按“暂时不可用”处理：保留已保存的会话，也不会改用已保存的密码重新登录。只有服务器明确拒绝（401、403）才算登录失效。
- 原生层只把 `Content-Type` 响应头交给网页。
- 组网就绪后，待切换的地址放在 `pendingMesh`。手动登录和恢复会话都要先取走它，再保存会话，然后切换：会话变化也会触发切换，而 `applyServerPolicy` 只认最后一次调用，切换两次会互相取消，用户会停在连接页。在房间里先不切换，离开房间后再切；组网断开时清空。切换失败就继续用原地址。恢复会话时先进入房间列表再切换，切换完成后再确认一次恢复仍然有效；停在连接页等切换，用户这时改选服务器会被带回旧服务器。换通道会切断正在读取的服务器公开设置，所以切换后若还没读到就重新读取；漏掉这一步，普通用户会看不到“添加影片”。
- 登录页等待期间，组网是否存活用原生探测判断。网页直接访问 https 组网地址会因证书校验失败，造成 EasyTier 反复重启。
- EasyTier 启动前会删除自己目录里上次残留的 `config*.toml`，里面有组网密钥。
- 图片地址不带登录令牌。B站图片走服务端 `/api/stream/proxy-image`，这是公开的白名单接口；Emby、Jellyfin 图片用 `tag` 里的图片凭证。封面地址会作为影片资料提交给服务端并发给房间成员，带上令牌就会泄露，`image-url-auth.test.mjs` 检查这一点。

## 2.8.3 发布（2027-01-02）

- 发布 [client-v2.8.3](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.8.3)，包含下面标为“随 2.8.3 发布”的各项改动。2.8.1、2.8.2 只在 iOS 测试中使用，没有公开发布。
- **更新检查**：`useAppUpdate.ts` 在启动和回到前台时自动检查，成功后 12 小时内不再查，失败后至少隔 10 分钟再试。检查途中进入房间会取消，回到大厅后重查。
- **前台恢复**：`useConnectionFlow.ts` 新增的通道存活检查只在 iOS 执行，本端行为不变。
- 安装包：`release/client-v2.8.3/ZViewer-Client-2.8.3-android.apk`，52,953,053 字节，已签名，证书与 2.8.0 相同，SHA-256 `ad18a038a52ca2a14d247aff2bc137b39181e892c77756376b5f29c25330b4e2`（仅构建时计算一次）。
- 14 组脚本测试 845/845 通过，包内版本号和签名状态已核对，没有在模拟器或真机上验收。

## 服务端 v5.6.3 对齐（2027-01-02，随 2.8.3 发布）

- 上游 `v5.6.1`（`f40da40d`）→ `v5.6.3`（`0e3b0bd5`），CLI → `e2416f2`。v5.6.3 只有桌面端改动，客户端需要对齐的都来自 v5.6.2。版本号仍是 2.8.0 / 280。
- **AniCh 片源**：代码在 `src/upstream/modules/anich/`，从“添加影片 → AniCh 番剧源”进入，需要服务端 v5.6.2。旧服务端没有这组接口，会提示所需版本。添加时只存 `anich://` 占位地址和元数据，播放时才解析；解析失败只能退回已存的真实地址。与 Kazumi 共用 `movie-source-resolver.ts` 的 `resolveEpisodeOnline`。
- **新增片源要改的位置**：`media-policy.ts`、`hls-proxy.ts`、`useVideoSource.ts`、`MovieRuntimeSettings.tsx`、`MoviePushPanel.tsx`、`movie-source-resolver.ts` 里都有按片源名判断的列表，漏一处就会出现观众不重新解析或中转开关不显示。`v563-alignment.test.mjs` 检查 AniCh 与 Kazumi 总是同时出现。
- **自动弹幕**：只有房主执行，观众靠房间轨道同步，入口是 `useAutoAnichDanmaku.ts`。按分集 id 判断是否换集，不能直接依赖片单里的对象，片单每次刷新都会换新对象。上游在单集添加时就挂弹幕，客户端改为真正播放时再挂，避免盖到正在放的影片上。切集只清理自己挂的轨道；换房、离开、转交房主后丢弃迟到结果。手动搜索弹幕也可以选 AniCh。
- **取消 Beta 门控**：服务端 v5.6.2 的管理页去掉了开关，但接口仍返回旧值，继续判断会让新装的服务器永远看不到番剧源、全网搜片和 Twitch。客户端不再读取 `betaFeaturesEnabled`。连接旧服务端时这些入口也会显示，接口本身可用。
- **多 P 定位**：`bilibili/resolve-target.ts` 统一推导目标分 P，显式 page 优先，其次按 cid 查序号，最后用 `currentPage`；cid 与目标分 P 不一致或已不在列表时不再传。播放、切清晰度、观众切清晰度都走它，不要再直接传 `movie.currentPage` 和 `movie.cid`。
- 安卓内置解析（`native/bilicore/core/resolver.go` 的 `selectUgcTarget`）以前遇到失效的 cid 直接报“分集不属于该视频”，现在按 page 定位；两者都无效时仍报错。改了 Go 代码，要用 `npm run native:android` 重新编译。鸿蒙的 `BilibiliResolver.ets` 规则相同。
- 没有移植：Live2D、管理后台、界面多语言，以及 Kazumi 推荐规则（只在管理后台使用）。客户端的“创建房间”没有上游那两句模式说明，所以文案也不用改。

| 检查 | 结果与边界 |
| --- | --- |
| 类型检查、Go 测试、14 组脚本测试 | 全部通过，其中维护 313、对齐 219、B站 98；新增 `v563-alignment.test.mjs`、`resolve-target.test.ts`、`select_target_test.go` |
| 无头 Chrome + 本机 v5.6.3 服务端 | 房主搜索、看封面、添加单集和整部、直连与服务器中转播放 1080P、自动挂弹幕；游客观众同步画面并收到同一条弹幕轨道 |
| 双端 Debug 包 | 均编译通过，在 `release/align-563-debug/`，SHA-256 见同目录 `SHA256SUMS.txt` |

没有在模拟器或真机上验收。多 P 修复只有单元测试，没有用真实 B站账号验证。AniCh 的 HLS 线路只有脚本测试，实测返回的都是 MP4。

## 自动跳过放不了的歌（2027-01-02，随 2.8.3 发布）

- 一起听自动切歌切到放不了的歌（无 VIP 权限、无版权、B站解析失败）时，重试后自动播放下一首，连续跳过 5 首后停止。逻辑在 `src/upstream/modules/music/unplayable-skip.ts`。
- 只由房主执行，房主离线时由观众端执行。用户手动点的歌或手动点“下一首”切到的歌，仍停下并提示。私人漫游沿用原有的跳过规则。
- 源码版本号随 iOS 改为 2.8.2，本端没有构建安装包，也没有在模拟器或真机上验收。

## Opus 音轨与合帧时间戳（2027-01-02，随 2.8.3 发布）

- 随 iOS 修复改了共用的 `vendor/playsvideo` 和 `vendor/mediabunny`。MKV 里的 Opus 若在簇尾使用合帧且没有写默认帧长，几帧会得到同一个时间戳；现在按 Opus 包自带的时长分开，本端直接播放这类片源时同样生效。
- Opus 转 AAC 的路径补上 Ogg 封装。本端内核能直接播放 MP4 里的 Opus，平时不走这条路径。
- “浏览器转码”开关的行为不变，只有 iOS 会忽略它。弹层动画曲线也不变。
- 只跑了脚本测试，没有构建安装包，也没有在模拟器或真机上验收。

## 一起听横屏播放卡（2027-01-02，随 2.8.3 发布）

- 随 iOS 修复改了共享界面，平板等横屏宽布局同样生效：播放控制行补上播放模式和播放队列，与竖屏、手机横屏一致；“更多操作”里的重复入口已删除。
- 左侧播放卡加宽，封面占满控件以外的高度，卡片下方留白从 60px 减到 24px（另加安全区）。音量滑条保留，只在系统不允许网页改音量时隐藏。
- 竖屏和手机横屏布局不变，系统媒体通知仍走原生会话。只用浏览器量过 1280×800 的真实组件，没有构建安装包，也没有在模拟器或真机上验收。

## 2.7.9 服务端 v5.6.1 对齐（2026-12-27）

- OBS 投屏推流使用服务端下发的 WHIP 服务器地址和 Bearer Token。观众端不再请求 HTTP-FLV 观看地址，统一进入 Piik WebRTC 观看链路。
- 成员列表在入房批准后优先接受 `room-members` 快照，旧服务端漏推时延迟回退到 `get-room-members`。点片权限优先接受 `join-approved` 快照，旧服务端没有快照时回退 HTTP 请求。
- 保留 Android 现有房间、播放器和投屏界面。没有修改或构建 iOS。
- 客户端 `typecheck`、Vite 构建、`harmony:web`、Piik、音乐、B站、对齐、维护、直播、上游、资源打包和 playsvideo 回归均通过。服务端 `npm run build` 通过，Go 测试仅有 Windows 文件权限/执行位差异导致的 `instance.TestWriteReadRemove` 与 `updater.TestApplyUpdateUsesPackagedInstaller` 失败。
- Android 正式包为 29,577,825 字节，`versionCode 279`，包名 `com.zviewer.mobile`，ARM64，`apksigner` 验证 APK Signature Scheme v2 通过，证书 SHA-256 为 `51b892a049a1650a03dc0a3baf9406db85b9fb91267851f15ee697df2d2ccc9b`。
- 构建摘要与 SHA-256 清单见 `release/client-v2.7.9/`。HarmonyOS 真机联机验收未宣称完成，需以实际设备证据为准。

## 2.7.8 倍速与进度同步（2026-12-24）

- 单人房也会收到服务端心跳。2.7.7 遇到同源旧进度可能直接跳转，随后通过异步 `seeked` 把跳转写回房间。现在 `useServerHeartbeat` 仅给观众纠偏，房主保留本地卡死检测和进房恢复。
- `PlayerControlBar` 的选速回调更新房间基准并发送一次 `rate`。`buildStateFromVideo`、换源、清晰度切换及失败回滚使用最新基准，避免把临时倍速写回。直播固定 1×。
- 观众只在播放中落后超过 3 秒且不超过 6 秒时临时提速 5%，上限 2×。断线或 6 秒无有效心跳恢复。控制指令会取消旧自检，兼容服务端可选的 `serverTs`，旧协议在 6 秒内忽略与新操作冲突的样本。
- `microphoneCapture.ts` 保留单路采集及权限协调，优先请求全回声消除，约束不支持时回退，拒绝权限时不重试。
- 回归入口为 `scripts/bilibili-recovery-sync.test.mjs`、`scripts/bilibili-native-recovery.test.mjs` 和 `scripts/voice-component.test.mjs`。616 项客户端测试及 Android 原生 Go 测试通过。本地 Chrome 配合隔离 Go 服务验证单人房、双人房、调速、暂停恢复、回拖和乱序心跳，未做真机联机验收。
- [2.7.8 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.7.8) 的 ARM64 APK 为 29,577,825 字节，APK v2 签名验证通过。已核对包内 45 项网页资源，校验清单见 `release/client-v2.7.8/SHA256SUMS.txt`。

## 2.7.7 房主倍速修复（2026-12-21）

- Android 与 HarmonyOS 共用 `src/upstream/modules/playback-memory/hooks/useServerHeartbeat.ts`。2.7.6 的房主没有网页端逐次加速的问题，但进度偏差超过 2 秒时，迟到的心跳或 `check-status` 应答可能把刚调回的 1× 改回旧倍速，并通过 `ratechange` 写回房间。
- 房主按本地播放器实际倍速上报，心跳只校正进度与播放状态。`useWatchTogether.ts` 在预览换源、B 站清晰度切换失败回退时恢复所选倍速。观众仍按房间基准做 5% 的临时调整，自动提速上限为 2×，到达上限仍落后时直接定位。
- 回归入口为 `scripts/bilibili-recovery-sync.test.mjs`。已用本地 Go 服务和 Chrome 播放 MP4 验证共享播放器的单人房、迟到心跳与观众追赶。TypeScript、598 项客户端测试和 Android Go 原生测试通过，未做真机联机验收。
- [2.7.7 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.7.7) 的 ARM64 APK 为 29,576,561 字节，APK v2 签名验证通过。包内 45 项网页资源与共享构建输出逐字节一致。构建校验清单见 `release/client-v2.7.7/SHA256SUMS.txt`。

## 2.7.6 双端上游对齐（2026-12-21）

- `useMobileRoom` 在离开或重新申请时撤回待审批请求，按当前加入任务过滤迟到的审批与应答，清理重试和超时定时器。
- 一起看区分普通快照与手动强制同步，观众丢包时通过服务端 ACK 恢复完整状态，保留旧服务端 `diff` 兼容。房主重试 WebDAV/OpenList 影片时请求刷新直链缓存，解析失败时保留业务错误。
- 保留 Android 房间与播放器界面，以及移动端原有麦克风采集。随包 ARM64 签名 APK 位于 `release/client-v2.7.6/`。
- TypeScript、598 项客户端回归、Android Go 原生测试和 APK 签名检查通过。构建摘要见同目录 `SHA256SUMS.txt`。本次验收覆盖构建产物和自动化测试，设备联机待验收。

## 2.7.5 双端上游对齐与证书例外修复（2026-12-16）

- 上游服务端 `v5.4.7` → `v5.5.2`（main `f532f641`）。同步 Piik `siteToken` 信令票据、稳定参与者身份和错误文案、AV1 媒体声明，以及主持人断线后继续按服务端时钟同步播放；保留安卓原有界面。
- 对已授权的 HTTPS 证书例外，WebView 隧道返回 502 时先做严格原生诊断，再通过同一授权隧道重试公开 ZViewer 接口；不改用 HTTP，也不把失败证书判作可用服务端。服务端 API 仍无法访问时明确报告连接失败。
- 验证：`npm run typecheck` 通过；九组客户端回归共 595 项通过；Go 原生连接模块测试通过。Android 与 HarmonyOS 已安装签名 Release 包，在模拟器中仅用访客身份连接 `frp-put.com:24478` 并读取房间列表。
- ARM64 APK/HAP 与构建摘要见 [2.7.5 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.7.5) 与 `release/client-v2.7.5/`。

## 2.7.4 恢复客户端界面并对齐 HLS（2026-12-09）

- `SettingsDialog` 恢复竖屏底部弹层和横屏右侧面板。房间聊天恢复到 `MobileRoom` 的聊天标签页。2.7.3 Release 及远程标签已撤下。
- HLS 起播后，网络错误最多延迟重试两次，解码错误最多恢复两次。切源或退出时清理重试，等待首次起播仍走原有错误处理。点播初始带宽估计为 900 kbps，直播为 1.5 Mbps。
- 服务端 v5.4.6 已合入 2.7.2 的字幕渐进同步与 MKV 时长修复。Twitch 域前置修复与 v5.4.7 的点播缓存预热随服务端部署生效。
- 签名 ARM64 包与构建摘要在 `release/client-v2.7.4/`。版本名 `2.7.4`，版本号 `274`。

## 2.7.2 内嵌字幕提取中同步观众与时长修复（2026-12-07）

- **问题**：用户反馈 Emby「众筹服」的《干物妹！小埋》S1E1 第一个版本（2160P MKV 1.8GB）添加内嵌字幕后，手机房主正常显示，网页端游客看不到；《我的妹妹哪有这么可爱》正常。在用户服务器（v5.3.9）复现：小埋这条是 MKV 真内嵌 ASS，`/api/subtitles/embedded-extract` 时 Emby 返回 404，房主回退到前端 `streamMkvSubtitleTrack` 稀疏提取；《我的妹妹》1080P 版本的字幕是 Emby 外挂（`isExternal`），服务端一次拿全并立即广播。`streamEmbeddedTrack` 原来只在提取结束时 `broadcastTracks` 一次，而网盘直链每个 Range 都要经 Emby 302，实测约 2 次请求/秒，150 秒只扫完约 2%，整条轨要 1～2 小时，观众在此期间收不到任何字幕。上游网页端 `useSubtitles.ts` 是同样设计，网页房主也会遇到。
- **修复**：`sync-payload.ts` 新增 `createProgressBroadcaster` 与 `progressBroadcastInterval`。首批 cues 进轨约 0.5 秒后广播一次进度快照，之后按 cue 数在 15～60 秒之间放宽间隔（50ms/条），窗口内有新 cues 就在窗口末尾补发；提取结束或中止时取消，定稿仍由 `finishSource` 全量广播。快照从 `stateRef` 取最新状态，去掉本轨未定型的 `source`（`sourceComplete: false` 时观众只走 compat 渲染，用不到源文本，包体约减半）。观众侧沿用现有 `subtitle-tracks` 合并逻辑，旧版网页端与客户端无需更新。
- **测试**：新增上游 `src/upstream/modules/subtitles/__tests__/progress-broadcast.test.ts`（间隔夹取、首包与尾部补发、取消，3 项），纳入 `test:alignment`。
- **稀疏提取漏读 BlockDuration**（模拟器验收时发现的既有问题）：网页游客在 2.7.2 下收到快照后，画面上多行字幕叠在同一位置。这条轨是中日双语 ASS，`SUB-JP` 与 `SUB-CN` 同一时刻各一帧，每帧都在 BlockGroup 里带 4 字节的 `BlockDuration`（如 `9B 82 0D 5C` = 3420ms），且排在组末尾。`walkClusterIntoAsync` 遍历组内子元素用 `while (q < groupEnd - 4)`，读到 `q == groupEnd - 4` 就退出，时长全部为 null，`flush` 只能兜底：日文行取同刻中文行的时间戳，时长为 0（永不显示）；中文行取下一帧时间戳，或者在批末 +3s，跨锚点排序后还可能挂几百秒，于是和后面的句子叠字。定稿 ASS 源文本也用这些错误时间，libass 一样受影响，房主同样中招。改为 `while (q + 2 <= groupEnd)`；`parseCuesAnchors` 里 CuePoint、CueTrackPositions 两处子元素循环是同类 `- 4` 越界判断（末尾 ≤4 字节的 `CueClusterPosition` 会被跳过，只影响簇位置小于 64KB 的最前几个 Cluster），一并修正。用真实片源复测，时长读到 3420/3630/960ms。全量流式路径（`matroska-demuxer.ts`，≤512MB）有自己的时长处理，不受影响。
- **回归测试**：新增 `src/upstream/modules/subtitles/__tests__/mkv-sparse-duration.test.ts`。桩 `fetch` 提供 600MB 的虚拟 MKV（头部 + 两个带末尾 BlockDuration 的双语 BlockGroup + Void 填充 + 文件尾 Cues），走稀疏路径，断言两行都结束于 `0:00:04.42`；只还原 BlockGroup 那一行时会得到 `0:00:01.00 → 0:00:01.00`。纳入 `test:upstream`（需要 `register-ts-tests.mjs` 解析 `@/` 别名）。
- **模拟器验收**（gpt-6.2-sol xhigh 经 claude-foreman 执行，记录在 `test-results/subtitle-progress-2.7.2/`）：Android 17 / API 37 x86_64 镜像（`libndk_translation` 转译 ARM64），房主走用户原路径添加小埋 S1E1 第一个版本的唯一一条内嵌轨，网页游客用 Chrome 158，用 CDP 抓 `subtitle-tracks` 帧。2.7.1 添加后 180 秒内游客没有收到非空轨道；2.7.2 添加后 20.8 秒收到首个快照，之后约每 15 秒一包，cue 数 1→60，游客面板选中该轨并在画面上出字。叠字即上一条的 BlockDuration 问题，是用修复前的包测的。观察期间游客页出现过「房主已离开」提示，但房主心跳和快照照常到达，原因未查。HarmonyOS 7.0 模拟器的 HAP 安装和启动正常，但被小艺输入法首次隐私授权挡住，未实测。完整提取后的定稿广播超出观察窗口，未覆盖。
- **重建包复测**（2026-12-07，同样由 gpt-6.2-sol 经 claude-foreman 执行，记录在 `test-results/subtitle-progress-2.7.2/retest/`）：用 16:21 重建的 2.7.2 包在 Android（`Subtitle_Progress`）和 HarmonyOS（Pura 90 Pro，HarmonyOS 7.0.0.107，小艺输入法已提前授权）上各跑一遍。两端安装、版本回读（2.7.2 / 272）、建房和网页游客进房都正常，但 Emby「众筹服」挂载在服务端返回 `Emby 请求失败: 401`（直接调服务端 `/api/emby/mounts/1/search`、`browse` 同样 401，另一挂载正常，属服务器上该挂载的 Emby 凭据失效，与客户端无关），媒体库打不开，未能触发提取。因此修复后游客端是否还叠字、中日两行的实际排布都没有在画面上确认；时长修复以真实片源探测和上面的回归测试为准。按用户决定不再复测，直接发布 2.7.2。
- **回归**：typecheck 通过，590 项客户端回归全部通过（piik 78、music toolbar 8、bilibili 81、alignment 202、maintenance 195、live 11、upstream 6、packaging 6、playsvideo 3）。`scripts/emby-playback.test.mjs` 用 vm 加载 `useSubtitles.ts`，原上下文没有 `setTimeout`/`clearTimeout`，进度广播的定时器会抛 `ReferenceError`，Emby/Jellyfin 回退两项失败；已在上下文里补上这两个全局，断言不变。
- 构建：`npm run android:sync` 后由 `release/client-v2.7.2/build-local.ps1` 构建签名包 `ZViewer-Client-2.7.2-android.apk`（29,575,593 字节，ARM64，`versionCode 272`），摘要见同目录 `android-build-record.json`。

## 2.7.1 对齐服务端 v5.4.5（2026-12-07）

- 本地服务端源码由 main `33cf3274`（`v5.4.3`）更新到 main `298e6fc`（`v5.4.5`），本地 CLI 源码由 `4d326827` 更新到 `d2a648a`（CLI 0.2.5，DoH 多端点合并解析、多地址并发拨号、录播分片 TLS 级多地址重试）。上游覆盖时 `/MIR` 清掉了本地服务端目录里不属于仓库的调试产物（桌面端旧 exe、日志、`.ui-validation`、`docs/probe` 截图、Live2D 面部 wasm 缓存），`.runtime.json`、`config/`、`log/`、`dist/` 和 `node_modules` 保留。
- 与客户端相关的上游改动：观众进房直播首帧起播兜底（`live-start.ts`）、恢复进度等可 seek 再写（`services/resume-seek.ts`）、房主刷新后按原播放意图续播、hls.js 直播/点播缓冲分离。只在服务端的改动有：`PlaybackMetadata` 补持久化 `liveDirect`、Twitch GQL 频道/录播信息与取流令牌合并为一次批量请求并加短 TTL 缓存、Twitch 媒体 CDN 改走 DoH 多端点合并解析与 TLS 级多地址重试（`netproxy/cdn.go`、`proxy/twitch_cdn.go`）、中转清单登记 CDN 主机、内置 CLI 升到 0.2.5。手机经服务器中转播放 Twitch，这些修复更新服务端即可生效。
- **直播起播兜底**：`sync-playback/live-start.ts` 与上游同源，`ensureLivePlaying` 在 `play()` 后盯 `canplay`，仍暂停就再补一次（1.2 秒兜底定时，同一 video 只挂一个待重试，用户主动暂停或元素脱离文档时不动手）。客户端的 `useViewerStateSync` 换源分支与 isPlaying 变化分支、`useServerHeartbeat` 的 apply 在 `state.isLive === true` 时改用它，点播仍走 `safePlay`。上游 `usePlaybackStateRequest` 的「抑制早退不释放」修复在客户端不需要：客户端的 ack 统一交给 `ViewerStateReceiver`，串行队列在 `finally` 中释放抑制。
- **恢复进度定位**：`sync-playback/services/resume-seek.ts` 与上游同源，从 `services` 和模块入口导出 `seekToResumeTime`。观众换源 attach 后（非直播、`currentTime > 0`）改为等 `seekable` 覆盖目标或 `readyState >= 2` 再写并回读校验（默认 8 秒上限），等待后复查会话与 video 元素，过期即放弃。
- **房主刷新恢复**：`useWatchTogether` 的恢复分支按 `initialPlayback.isPlaying` 决定续播或暂停（`recoveryWantsPlay`），不再无条件暂停全房间；非直播恢复改用 `seekToResumeTime`；`appliedPlaybackRef` 只在 attach、定位、起播或暂停都完成后置 true，避免重入的 `loadMovie` 把刚恢复的进度归零。仍沿用客户端原有的 `broadcastState` + `sendControl` 广播（与上游 `forceSync` 等价），提示文案按实际状态显示「已恢复到 xx」或「（已暂停）」。
- **hls.js 缓冲**：`hls-engine.ts` 新增 `buildHlsConfig`。直播 `liveSyncDurationCount 2`、`liveMaxLatencyDurationCount 6`、`maxLiveSyncPlaybackRate 1.5`、前向 20s / 上限 60s / 已播 30s、清单 8 秒超时，且 `startPosition` 固定 -1 贴边缘起播；点播保持 30/120/90 与客户端的 `startPosition` 恢复起点（ArkWeb 早 seek 卡 seeking 的修复）。两者都开 `startFragPrefetch` 与 `abrEwmaDefaultEstimate 1.5Mbps`。上游给 CLI 代理地址加的「不再包服务器代理」分支客户端不需要：`resolveMediaRoute` 已对 `isCliProxyUrl` 原样放行，且手机端 Twitch 一律中转。
- **liveDirect 兼容旧服务端**：`restoreStateSnapshot` 在同一源内沿用已有 `liveDirect`（快照省略时），显式 false 仍生效，换源不继承。v5.4.3/v5.4.4 服务端的 ack/心跳状态缺 `liveDirect`，此前会被 `isSameMediaSource` 判成换源而重载一次。
- **测试**：新增 `scripts/v545-alignment.test.mjs`（4 项）与上游 `sync-playback/__tests__/{live-start,resume-seek}.test.ts`，均纳入 `test:alignment`。typecheck 通过，586 项客户端回归全部通过（piik 78、music toolbar 8、bilibili 81、alignment 199、maintenance 195、live 11、upstream 5、packaging 6、playsvideo 3）。本地服务端 `go build ./...` 通过，`internal/twitch`、`room`、`api` 测试通过；`netproxy` 的 `TestFrontingGQL` 需实网连 `gql.twitch.tv`，本机 20 秒超时未通过，属网络环境限制。
- 构建：`npm run android:sync` 后由 `release/client-v2.7.1/build-local.ps1` 构建签名包 `ZViewer-Client-2.7.1-android.apk`（29,575,321 字节，ARM64，`versionCode 271`），摘要见同目录 `android-build-record.json` 与 `SHA256SUMS.txt`。注意：`build-local.ps1` 的输出不要接 `Select-Object` 等管道，Gradle daemon 会继承管道句柄使调用方一直挂起（本轮安卓构建完成后卡住约 18 分钟，停掉 daemon 后恢复）。本轮未做模拟器或真机验收：直播起播与房主刷新续播需在真实房间复核。

## 2.7.0 对齐服务端 v5.4.3 与 Twitch 直播（2026-12-06）

- 本地服务端源码由 `v5.4.2`（`62441b20`）更新到上游 main `33cf3274`，即 `v5.4.3` 加两个提交：桌面控制台页脚文案、README。本地 CLI 源码更新到 `4d326827`（CLI `v5.4.1` 之后的 DoH、Twitch 直连与 CDN 候选合并）。v5.4.3 中与客户端相关的改动只有两项：新增 Twitch 直播源（Beta），以及删除 B站下载到服务器（`POST /api/server-files/bilibili-download`）。m3u8 代理改为 `no-store`、媒体中转恢复代理支持、Twitch 域前置直连都只在服务端，客户端无需改动。网页端设计语言统一（`IconButton`/`Tabs`/`Chip`/`Switch`）、评论面板层级与高度、`mkv-embedded` 拆分、死代码清理和 i18n 重生成，逐文件核对后确认都不改变行为，客户端不跟进。
- **Twitch 模块**：`modules/twitch/{types,live,api}.ts` 与上游同源。`live.ts` 识别频道链接、裸频道名和录播链接（`/videos/<数字>`），规则与服务端 `ExtractLogin`/`ExtractVOD` 相同。`api.ts` 调用 `resolve-twitch-live`（20 秒超时，可带 `movieId`）、`twitch/search` 和 `twitch/vods`（15 秒超时）。
- **添加影片**：`MoviePushPanel` 的来源列表在「哔哩哔哩」后加入「Twitch 直播」，与番剧源一样受 `betaFeaturesEnabled` 门控，关闭 Beta 时回退到哔哩哔哩并关闭搜索弹窗。输入框回车或「添加」走 `twitch-submit.ts`：频道一步解析入库（未开播也允许，`duration: 0`），录播按点播入库并带上游时长；两者都写 `format: 'hls'`、`serverProxy: true`，`playsvideoEnabled` 固定为 false。`TwitchSearchModal` 移植自上游：直播中的频道直接添加，离线频道进入往期直播列表；移动端改为单列卡片，往期直播请求加代际，返回或换频道后丢弃旧响应。B站「添加」按钮改为不把点击事件当作覆盖地址传入。
- **播放**：`movie-source-resolver.ts` 新增 `resolveTwitchOnline`，每次播放都重新解析，不复用 recovery 地址（usher 签名约 4 小时）。录播返回 `isLive: false` 与上游时长，可拖动；直播未开播时提示「主播当前未开播」。`liveDirect` 取 `movie.serverProxy === false`，只表示房间线路意图，随状态广播给网页端。`useVideoSource` 中 `liveDirect` 对 Twitch 录播同样生效（与上游一致），本机代理只接 `sourceType === 'bilibili'` 的直播 FLV；Twitch（HLS）一律把 `liveDirect` 改回 false，经服务器中转。usher 主清单的 CORS 只回显 `https://www.twitch.tv`，WebView 直连失败后由播放器回退 `/api/proxy`，与上游网页端相同。观众使用房主广播的地址，不单独解析。
- **片单**：Twitch 影片显示「Twitch」来源标签；只有直播链接带「直播」标记，录播不带。`TwitchRouteSettings` 代替运行设置，提供「服务器中转 / 电脑端 CLI」两档，经 `saveMoviePlaybackSettings({ serverProxy })` 保存并重载当前影片，只有 root 或房间所有者可改。Twitch 不提供浏览器转码开关。
- **B站下载移除**：删除 `serverFilesApi.downloadBilibiliVideo` 和三个下载类型。客户端原本就没有调用入口，只清理失效接口。
- **合并 [PR #3](https://github.com/Zero-wyc/ZViewerAPP/pull/3)**：`styles.css` 给 `.credential-fields` 设 `grid-template-columns: minmax(0, 1fr)`，并给 `.input-shell` 加 `width: 100%; min-width: 0`、图标加 `flex-shrink: 0`、输入框加 `width: 100%`，防止窄屏 WebView 中输入框的固有宽度撑破登录卡片。全局已有 `box-sizing: border-box`，`width: 100%` 不会叠加内边距；影响范围是登录页和建房弹窗的输入框。
- **测试**：新增 `scripts/v543-twitch.test.mjs`（录播/频道识别、解析接口参数与错误文案、入库载荷、录播解析失败不入库、解析分支、移动端线路回退、面板与片单接线、下载接口移除，共 8 项）与上游 `modules/twitch/__tests__/live.test.ts`（4 项），均纳入 `test:alignment`。typecheck 通过，569 项客户端回归全部通过（piik 78、music toolbar 8、bilibili 81、alignment 182、maintenance 195、live 11、upstream 5、packaging 6、playsvideo 3）。本地服务端 `go build ./...` 通过，`internal/twitch`、`netproxy`、`proxy` 和 `api` 的 Twitch 相关测试通过。
- 构建：`npm run android:sync` 后由 `release/client-v2.7.0/build-local.ps1` 构建签名包 `ZViewer-Client-2.7.0-android.apk`（29,574,693 字节，ARM64，`versionCode 270`），包内 `MobileRoom` 资源含 Twitch 解析接口，不再含服务器下载接口；摘要见同目录 `android-build-record.json`。本轮未做模拟器或真机验收：Twitch 搜索与播放需要服务端能访问 Twitch（国内依赖服务端的域前置直连），登录页输入框需在窄屏设备上复核。

## 2.6.9 ASS 字体同步（2026-12-03）

- 房间同步字体名称。Android WebView 无法通过 Local Font Access 读取桌面已安装的字体，先前选中猫啃珠圆体时 `selectedFamily` 为空，画面实际使用回退字形。
- 包内新增 `MaokenZhuyuanTi-Regular.woff2` 与 OFL 许可。`libass-fonts.ts` 识别英文字族和中文别名，选中后校验并把字节传给 JASSUB。字幕字体列表可直接选用，HTML 兼容层也可使用包内 CSS 字体。
- `SubtitleLayer` 将已应用的覆盖字体反馈给设置面板。找不到选中字体时，显示替代字体或恢复轨道字体设置。换字体仍会重建渲染实例并为暂停画面补画。
- 使用真实 JASSUB Canvas2D 渲染器验证竖屏和横屏的字形像素、描边、暂停换字体、未知字体回退与选择面板。签名 APK 随包包含字体和许可，签名证书与本地 2.6.8 一致。模拟器已安装的同包名应用使用不同签名，保留其数据并改用 `2.6.9-debug` 验证启动。

## 2.6.8 对齐服务端 v5.4.2 与 ASS 字体选择（2026-12-02）

- 服务端上游更新到 `v5.4.2`（`62441b20`）。v5.4.1 起与客户端相关的改动：PR #56 的 ASS/SSA 字体覆盖、播放器恢复独立视频层（N 卡 VSR）、房间幽灵会话导致的“空房间判满”。v5.4.2 只精简注释。房间人数修复完全在服务端（准入、列表、管理端统一按在线 socket 计数，启动时回收残留会话），客户端照常显示 `viewerCount/maxViewers`，无需改动。服务端拆分 `MoviePushPanel` 数据源和 `CrawlerTab` 属于零行为重构，客户端不跟进。
- 移植 PR #56：新增 `modules/subtitles/ass-font-override.ts`（与上游同源，含单测），把 `[V4+/V4 Styles]` 的 `Fontname` 改成所选字体（保留竖排 `@` 前缀），并删除 `Dialogue` 覆盖块里的 `\fn`（含 `\t(...)` 内，`Comment` 行和正文里的字面 `\fn` 不动）。字体选择 `''` 时脚本原样交给 libass。
- `libass-fonts.ts` 改为 `loadLibassFonts(baseUrl, fontFamily, signal)`：默认字体仍按 Noto Sans SC → 思源黑体两级校验（HTTP + `FontFace` 解码）；再按 CSS 字体栈找可用字形：已授权的本机字体（`lib/local-fonts.ts`，移动端 WebView 无 Local Font Access，实际为空）→ 与默认字体同名时直接复用 → `Source Han Sans SC/CN` 时额外加载随包思源黑体。`sans-serif` 末位映射到 Noto Sans SC，`serif`/`monospace` 无随包字形，找不到时返回 `selectedFamily: null`、保留轨道字体。返回的 `selectedFamily` 由 `LibassSubtitleLayer` 交给 `overrideAssFont`。
- `SubtitleLayer` 的会话与 `LibassSubtitleLayer` 的 key 都包含 `fontFamily`，换字体即重建 libass 实例（重建期间兼容层顶上）。`LibassSubtitleLayer` 同步上游的暂停首帧补画：暂停时先 `manualRender`，等一帧 `requestAnimationFrame` 后再画一次。
- `SettingsPanel`：libass 接管时只锁字号/描边/阴影（`disabled={subtitleLibassActive}` 3 处），字体按钮和字体面板保持可用，提示改为“字号 / 描边 / 阴影由 ASS/SSA 轨道样式决定；选择字体后改用所选字体”。`FontPicker` 新增“Noto Sans SC”选项，系统字体枚举改走 `lib/local-fonts.ts`（`window.queryLocalFonts`）。
- 对齐 v5.4.1 独立视频层：`RoomLayout` 播放器容器去掉 `rounded-lg`，播放器卡片加 `zart-stage-host`；`art-overrides.css` 让 `.zart-stage-host` 关闭 `backdrop-filter`，并锁定 `.zart-stage video` 无圆角/滤镜/变换。客户端视频旋转走原生方向锁，不受影响。
- 测试：`ass-font-override.test.ts` 加入 `test:alignment`；`v540-libass.test.mjs` 覆盖字体映射、两级回退下的选择、重建 key、设置面板锁定范围和独立视频层样式。typecheck 与全部测试脚本通过。
- 验收：临时探针页挂载客户端真实 `SubtitleLayer`，暂停/播放状态下切换 思源黑体 → Noto Sans SC → 宋体 → 默认，用系统截图统计字幕像素。桌面 Chrome、Android 13 模拟器 Chrome/WebView 109（`google_apis` x86_64）和 HarmonyOS 7.0 模拟器 ArkWeb 144 均通过：思源黑体整体变粗（样式行和内联 `\fn` 行都生效），其余三项与默认一致，恢复默认像素还原，无 libass 降级。Android 模拟器的 Chrome GPU 进程在 SwiftShader 下启动即崩溃（与页面无关），刚启动的几秒内个别暂停帧没有合成；稳定后 16 次切换全部即时出字。探针文件已删除，结果存于 `release/client-v2.6.8/acceptance/`。
- 签名包 `ZViewer-Client-2.6.8-android.apk`（27,471,033 字节）由 `release/client-v2.6.8/build-local.ps1` 构建。

## 2.6.7 libass 字体与字幕样式控件（2026-11-30）

- 用 `NotoSansSC-Regular.woff2` 取代原简繁中文子集，保留 Noto Sans CJK `Sans2.004` 简中 Regular 字面的 30,890 个 Unicode 映射。可渲染原子集缺少的 `仮`、`龘` 等字；仍不读取系统字体或 MKV 附件字体。APK 比 2.6.6 大约 4 MB。
- `libass-fonts.ts` 从 Vite 基础路径加载字体，先检查 HTTP 响应及 `FontFace` 解码，再以字节传给 JASSUB，在创建轨道前注册。绕过 JASSUB 的 URL 批量加载失败后仍返回成功的问题。主字体失败时改用 `Source Han Sans CN`，两份都失败或初始化超时则保留 HTML 兼容层。
- `SubtitleLayer` 按视频、轨道和当前渲染设置跟踪实际就绪状态，并反馈给 `SettingsPanel`。只在 ASS/SSA 已由 libass 接管时禁用字号、描边、阴影和字体。SRT、VTT 或自动回退的轨道可以修改这些设置。
- Android 模拟器 WebView 158 验证了生僻字、旧子集对照、两级字体回退、ASS/SRT 切换和字号修改。使用模拟器系统截图核对像素，DevTools 页面截图不包含该画布的实际合成输出。

## 2.6.6 libass 字幕渲染对齐（2026-11-30）

- 对齐上游 v5.3.9 起的字幕渲染方式（服务端仍为 `v5.4.0`，无新改动）：ASS/SSA 轨道的脚本已定型（`source.text` 存在且 `sourceComplete !== false`）、不是 PGS 位图轨、本机偏好为 libass 且环境支持 WebAssembly、Worker 与 OffscreenCanvas 时，交给 libass（`jassub@2.5.38`）渲染；其余情况走原 HTML 兼容层（`SubtitleOverlay`，保留客户端独有的 cue 白名单净化）。libass 就绪前由兼容层顶着，初始化超时（15 秒）、renderer 未就绪或字体注入失败时，本轨回退兼容层，切轨重试。
- 照搬上游文件：`components/VideoPlayer/SubtitleLayer.tsx`（分派）、`LibassSubtitleLayer.tsx`（实例生命周期：`queryFonts: false`、`maxRenderHeight: 1080`、暂停进房用 `manualRender` 预热、画布 z-index 跟随视频抬一档、偏移实时同步）、`lib/subtitle-renderer-support.ts`、`hooks/useSubtitleRenderMode.ts`（偏好存 `localStorage` 的 `zviewer.subtitle.renderer`，不进房间协议），以及 `public/fonts/NotoSansSC-Regular.subset.woff2`（GB2312 子集，约 1.95MB，OFL 1.1）。`WatchTogetherCore.tsx` 改用 `SubtitleLayer`，轨道键为「影片:轨道:标签:源文本长度」。`SettingsPanel.tsx` 字幕高级设置新增「兼容模式（HTML 渲染）」开关；libass 模式下「字号 / 描边 / 阴影」滑杆置灰（由 ASS 自带样式决定），与上游一致。
- **客户端差异一：jassub 强制 Canvas2D 渲染器。** jassub 在 worker 里按 WebGL2 → WebGL1 → Canvas2D 选渲染器。验收发现 Android WebView 109 上 WebGL2 渲染器能上传纹理、发起绘制且没有 GL 错误，但输出始终为空，而 libass 初始化成功会撤掉兼容层，结果是字幕整体消失。同一帧用 Canvas2D 渲染器中英文、矢量图形与描边全部正确，逐帧耗时也不更高（约 16ms 对 19ms）。桌面 Edge 158（含 SwiftShader）两种渲染器都正常，问题只出在旧 WebView。国内大量机型的 WebView 不随商店更新，因此 `LibassSubtitleLayer` 的 worker 换成 `jassub-canvas2d-worker.ts`：先加载 jassub 自带 worker，再用 `jassub-renderer-policy.ts` 的 `forceCanvas2dRenderer` 拒绝 worker 内的 WebGL/WebGL2 上下文，让 jassub 走自带的 Canvas2D 兜底。不修改 `node_modules`。
- **客户端差异二：鸿蒙本地资源的字符集。** `Index.ets` 的 `localResource` 原先给所有资源都设 `setResponseEncoding('utf-8')`，wasm 因此变成 `application/wasm; charset=utf-8`，ArkWeb（Chromium 144）的 WebAssembly 流式编译以「Incorrect response MIME type」拒绝，libass 在鸿蒙上无法启动（会回退兼容层）。现仅对 html/js/css/json/svg 声明字符集（`isTextResource`），wasm、字体与图片只发 MIME。
- 资源与许可：Android 由 Capacitor 本地服务按扩展名返回 `application/wasm`，无需改动。新增 `public/licenses/JASSUB-MIT.txt`，`THIRD-PARTY-NOTICES.md`（根目录与 `public/licenses`）补充 JASSUB/libass/HarfBuzz/FriBiDi（LGPL-2.1-or-later，独立 wasm 文件、可替换重建）/FreeType 与 Noto Sans SC（OFL 1.1）。`lfa-ponyfill` 的 postinstall 只是联网刷新随包 `fonts.json`，被 npm allow-scripts 拦下不影响使用（`queryFonts: false`）。APK 与 HAP 各增大约 4MB（两份 wasm 与字体）。
- 真机级验收（在 App 自己的 WebView 内按 `LibassSubtitleLayer` 同一套参数初始化打包后的 jassub，通过 DevTools 驱动并截图）：Android 13 模拟器、WebView 109（仅 legacy 非 SIMD wasm）下中文、`\pos`、`\frz`、颜色、描边、字号覆盖全部正确，wasm/worker/字体 MIME 正常；HarmonyOS 7.0 模拟器（ArkWeb 144）修复字符集后 180ms 就绪并正确出字。模拟器用 x86_64 临时探针包（临时加 x86_64 ABI 与 amd64 Go 核心，构建后恢复，Go 核心 AAR 逐字节一致），不进入发布包。
- 新增 `scripts/v540-libass.test.mjs`（分派规则、偏好存储与异常回退、观看页与设置面板接线、libass 层约束、字体/许可/版本、构建产物、Canvas2D 策略、鸿蒙字符集，共 8 项）与上游 `src/upstream/lib/__tests__/renderer-support.test.ts`（8 项），均纳入 `test:alignment`。
- 549 项客户端回归中 548 项通过、1 项为既有跳过（新增 libass 字幕 16 项）。Android 构建产物为签名 APK（ARM64，Android v2 签名）。真机实际影片中的特效字幕待验收。安装包见 [2.6.6 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.6.6)。

## 2.6.5 对齐服务端 v5.4.0（2026-11-30）

- 本地服务端源码由 `v5.3.9`（`35f312cc`）更新至上游 `v5.4.0`（`c6be7736`）。本版上游只改 Go 服务端，网页前端没有改动，主要有三处变化：
  - **直连收敛失败后恢复中继**：新增 `RelayRestoreAfterDirectFailure`，启用内嵌 SFU 时总是打开。观众在中继上尝试直连，直连超时或失败后，服务端判废已拆掉的中继边，归还该观众的 SFU 机会，并把 `sfu:reuse` 排在候选首位。观众会重新收到 `sfu` 候选和 `sfu-config`/offer。同一对（观众，父节点）的直连只试一次。
  - **内嵌 SFU 不再拒绝浏览器订阅**：校验观众 answer 的 Opus `maxaveragebitrate` 时，未声明的按 RFC 7587 缺省值 64 kbit/s 处理，上限取共享音源的实际码率；低于音源时只告警，不再拒绝。Android WebView 与 ArkWeb 的 answer 同样不写该参数，此前中继会在协商阶段失败，客户端无需改动即可受益。
  - **媒体候选端口映射与公网地址热更新**：新增 `SHARE_MEDIA_PUBLIC_PORT`、`SHARE_MEDIA_TCP_PUBLIC_PORT`、`STUN_PUBLIC_PORT` 和 `SHARE_MEDIA_REFRESH_INTERVAL`（默认每 10 分钟复查一次），自建 STUN 地址随公网地址更新。客户端每次建立会话都从凭证接口重新读取 `iceConfig`，不做缓存，新会话会自动拿到新地址。这些配置属于 NAS 部署事项。
- **客户端对齐**：`piik-share/session.ts` 在任一入边（直连或服务器转发）进入 `connected` 时，把会话的媒体恢复计数 `mediaFailures` 清零。原先这个计数只增不减：直连边 `failed` 或 20 秒未连通都会调用 `onRouteFailure`，中继观众每经历一次失败的直连收敛就加一，满 3 次后会话被停止，并提示「媒体连接恢复已达 3 次上限」。v5.4.0 服务端会逐个尝试未试过的直连对，失败后再接回中继；如果不清零，能正常观看的中继观众会被断开。没有任何入边连通的连续 3 次失败仍会停止会话。
- 以下行为不变：直连边失败照常上报 `route-failed`；订阅边的 20 秒/12 秒恢复和 `subscribe` 重启照旧。观众进入直连收敛时仍会立即关闭订阅边（只保留一路入边，与上游网页端一致），因此收敛失败期间最长约 20 秒（服务端 `defaultRouteOperationTimeoutMs`）没有画面，这是上游的设计。
- `scripts/piik-session.test.mjs` 新增 1 个用例：「中继连通 → 直连收敛失败」循环 4 次不触发上限；之后连续 3 次无连通的失败仍只触发一次上限。撤掉修复后该用例失败。
- 本地 v5.4.0 服务端 `go build ./...` 通过，route、sfu、forwarding、share、config、cmd 各包测试通过。本地启动冒烟正常：媒体面自检（3533/udp、3534/udp STUN、3537/tcp）通过，内嵌 SFU 已启用。
- 533 项客户端回归中 532 项通过、1 项为既有跳过（新增中继恢复计数 1 项）。Android 构建产物为签名 APK（ARM64，Android v2 签名）。真机中继恢复待验收。安装包见 [2.6.5 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.6.5)。

## 2.6.4 对齐服务端 v5.3.9 与候选服务器（2026-11-30）

- 本地服务端源码由 `v5.3.5`（`e173fca3`）更新至上游 `v5.3.9`（`35f312cc`）。移动端相关的上游变化：字幕同步拆包与字号百分比、HGhub 插件源、屏幕共享观众侧连接日志、全网搜片记忆。桌面壳、Live2D 窗口、管理后台来源库、libass 渲染与 Noto 字体子集不进入客户端。
- **字幕协议**：`useSubtitles.ts` 房主标量设置走 `subtitle-settings`（`sync-payload.ts`，180ms 尾部防抖，卸载取消），加轨/清空/提取定型走 `subtitle-tracks`（先立即补发一次设置包）；观众同一处理器合并 `subtitle-settings`、`subtitle-tracks` 与旧版 `subtitle-update`，缺键沿用本地，`viewerPrefTouchedRef` 语义不变。服务端对中途加入只补发拆分后的两包，旧客户端因此收不到字幕，这是本次必须对齐的原因。
- **字号**：`subtitleFontSize`（px）改为 `subtitleFontScale`（画面高度 2%–12%，默认 6%），`render-metrics.ts` 按扣黑边后的画面高度换算字号，描边/阴影按 720p 基准缩放；只带 `fontSize` 的旧载荷不换算。删除 `modules/subtitles/defaults.ts`（按屏幕短边给 12/15px 的旧默认）。`WatchTogetherCore.tsx` 去掉 `::cue` 固定 px；弹幕的 `style.fontSize` 不受影响。轨道新增 `source`（ASS 原文）/`sourceComplete`/`bitmap`，`mkv-embedded.ts` 增加 `onSource` 增量交付；客户端只透传，渲染仍走 `SubtitleOverlay`。
- **HGhub 插件源**：新增 `modules/hghub/`（仅播放端 API：sources/search/detail/episodes/resolve 与代理 URL，不含插件导入管理）。`movie-source-resolver.ts` 的 `resolveHghubOnline` 每次重新解析、不复用 recovery 地址；`media-policy.ts`、`useVideoSource.ts` 观众重解析白名单、`hls-proxy.ts` 子清单代理路径、`MovieRuntimeSettings.tsx` 中转开关均加入 `hghub`（服务端 `antileechModules` 已含 hghub，参数与 kazumi/cms 相同）。`MoviePushPanel.tsx` 在 beta 来源与全网搜片分组中提供「HGhub 插件源」。`CrawlerSearchModal.tsx` 打开时不再重置，仅换房间清空。
- **共享连接日志**：`piik-share/connection-log.ts` 照搬上游；`endpoint.ts` 在直连边与 SFU 订阅边记录本地/远端候选、`icecandidateerror`、ICE 状态、选中候选对（复用 4 秒统计超时）、收到音视频与转发建立/失败。日志只在传入 `onLog` 时收集，回调异常被吞掉，事件受 `current(edge)` 守卫，不改变协商状态机。`usePiikShareViewer` 以 150ms 批量返回 `logs`/`clearLogs`（上限 200 条）；`ScreenShareDiagnostics` 观众端显示可折叠「连接日志」，可复制/清空，房主端不显示。
- **候选服务器（新功能）**：`src/mobile/savedServers.ts` 在 `zviewer-mobile-saved-servers` 只保存元数据（地址、规范地址、连接模式、证书例外、登录方式、用户名、是否有密码、最近使用），按规范地址+登录方式+用户名判重，最多 20 条，删除、淘汰和游客覆盖时清除原生密码，写入串行化。密码经 `src/platform/credentialVault.ts` 进入原生安全存储：Android `CredentialVaultPlugin.java`（AndroidKeyStore 别名 `zviewer.server.credential.v1`，AES/GCM，候选 id 作 AAD，`noBackupFilesDir/server-credentials.enc`，单线程串行）；HarmonyOS `ServerCredentialStore.ets`（每个候选一个 Asset，别名 `zviewer.server.credential.v1.<id>`，`DEVICE_FIRST_UNLOCKED`），经 `Index.ets` 的 `save/read/removeServerCredential` action 与 `bridge-bootstrap.js` 暴露，两端均校验 id（`^[A-Za-z0-9-]{8,64}$`）与密码长度（≤1024）。网页开发环境只存内存。
- **登录流程**：`App.tsx` 地址框右侧下拉箭头展开候选列表（行内二次确认删除）。选中候选后回填表单并读取密码，登录按钮直接为「登录并选择房间」；提交时先 `applyServerPolicy` 重新绑定原生连接通道再登录，通道或网络失败时清空候选并提示「无法连接已保存的服务器地址，请重新检测」，回到原有两步检测流程；服务端业务错误照常显示。修改地址/连接模式/证书例外会清除自动回填的密码，避免把已保存密码发往其他地址。登录成功后后台保存候选；升级用户在候选为空时由旧会话迁移一条（无密码）。退出登录不影响候选。
- 532 项客户端回归中 531 项通过、1 项为既有跳过（新增 v539 字幕 10 项、HGhub 6 项、字幕净化 6 项、候选服务器与凭据 25 项等）。改动经 gpt-6.2-astra 独立审查（gemini-4-neon 席因 agy 启动超时两次未完成）：首轮核实 9 项问题已修复（字幕 cue HTML 白名单净化、撤销的证书例外不被旧候选重新启用、带密码登录禁止重定向、密码与登录地址绑定、原生删除失败登记重试、HGhub 请求头大小写与线路 serverId、SFU 日志文案）；定向复审又发现 7 项（游客残留密码补删、登记失败不继续删除、新密码回滚登记、手动登录即时绑定候选、净化器非字符串/平方级扫描/比较符），均已修复并补测。F7（HGhub 预览播放观众复用房主地址）与 F10（内嵌 ASS 源文本 Layer 置零）与上游 v5.3.9 行为一致，未在客户端改动。Android 构建产物为签名 APK（ARM64，Android v2 签名）。真机候选服务器与字幕互通待验收。安装包见 [2.6.4 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.6.4)。

## 2.6.3 对齐服务端 v5.3.5（2026-11-27）

- 本地服务端源码由 `v5.3.4`（`679342e6`）更新至上游 `v5.3.5`（`e173fca3`）。上游为屏幕共享接入 Piik 内嵌 SFU，默认 `SHARE_SFU_MODE=fallback`（直连优先，打不通再由服务端中转），并新增自带 STUN（3478/udp）。
- 观众侧：`piik-share/endpoint.ts` 新增独立的 SFU 订阅边（`sfuEdges`），处理 `sfu` 候选、`sfu-config` 与服务端 `sfu-signal` offer。ICE 候选在远端描述就绪前缓存，连通后只发一次 `route-transport-connected` 和 `route-ready`。收到候选后 3 秒仍无 offer 时补发一次 `subscribe`。换回直连上游或换代时关闭订阅边。
- 订阅边 20 秒未连通或持续断开 12 秒时，保留连接并发送 `subscribe` 请服务端做 ICE 重启（服务端 `RestartSubscriber`），同时调用 `onRouteFailure` 计入会话 3 次媒体恢复上限，随后重新等待 20 秒。offer 按连接串行处理；订阅边 `failed` 时只关本地连接，不上报 `route-failed`（与上游一致）。`receivingPeer`、统计、`stateOf`、`connectionIds` 均覆盖订阅边。
- `usePiikShareViewer` 按 `relaySubscribed` 返回 `sharingMode`，观看页「连接与画质」面板显示「服务器转发」。
- 未实现：移动端作为房主时经 SFU 发布。Android 房主仍只走原生直连（`screenShareSession.ts`），服务端对它下发的发布端 `sfu-config` 会被忽略；直连不通的观众与此前一样收不到 Android 房主的画面。
- 服务端新增的 3478/udp（STUN）和共享中转端口需在 NAS 部署时映射，属服务端部署事项，与客户端构建无关。
- 480 项客户端回归中 479 项通过、1 项为既有跳过，包含 10 项 SFU 订阅端测试。改动经 gemini-4-neon 独立审查，核实的 4 项问题已修复（Codex 审查席因沙箱无法启动命令未完成）。Android 构建产物为签名 APK（ARM64，Android v2 签名）。真机中转播放待验收。安装包见 [2.6.3 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.6.3)。

## 2.6.2 对齐服务端 v5.3.4（2026-11-26）

- 房主在「一起看 → 播放设置 → 内嵌字幕轨道」列轨、取轨时，`WatchTogetherCore.tsx` 从播放地址或影片记录取得当前媒体版本。`useSubtitles.ts` 将版本作为 `ms` 传给两个字幕接口，切换源时取消旧提取。
- 服务端列轨为空时探测当前播放文件。服务端取轨失败时，仅内嵌轨尝试 MKV 回退。`emby-mkv-match.ts` 按内嵌序号、编码、标题和语言等信息匹配。重复选轨复用已载入的轨道。
- `mkv-embedded.ts` 提取时优先读播放位置附近的字幕。CDN 隐藏 Content-Range 时可采用媒体库给出的文件大小，必要时再发有超时的 HEAD 请求。移动端媒体 URL 继续通过现有连接通道处理。
- Piik 仍使用 `piik-v24` 和 `relay-capacity`。服务端更新的首帧就绪判定和中继分配适用于现有客户端。
- 473 项客户端回归通过，包含 5 项 MKV 轨道匹配测试及 Emby、Jellyfin 各一项模拟接口回退测试。Android 构建产物为签名 APK（ARM64，Android v2 签名），包内 30 项网页资源与本轮构建对应。ADB、HDC 均无设备，真机播放待验收。安装包与构建摘要见 [2.6.2 Release](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.6.2)。

## 2.6.1 对齐服务端 v5.3.2（2026-11-24，本地构建）

- 本轮将本地服务端源码由 `v5.3.0`（`3cf39d4e`）更新至上游 `v5.3.2`（`140a8137`），双端版本升至 `2.6.1` / `versionCode 261`；桌面/Linux WebGUI 控制台、爬虫管理端内嵌登录及 Windows CLI 二进制替换均不涉及移动端客户端。
- **B 站候选 CDN 透传与外部 CLI 登记**：`types.ts`、`bilibiliApi.ts`、`cliApi.ts` 新增并透传 `videoBackupUrls` / `audioBackupUrls`；新增 `cliCandidates.ts` 负责向外部 CLI 异步 `POST /candidates`（支持代理 URL 还原、尾斜杠规范化去重、非字符串/空主地址容错与失败回滚重试），覆盖 `wrapResolvedSourceWithCliProxy` 及非内置宿主下的 `movie-source-resolver.ts`、`useBilibiliQuality.ts`、`MovieListPanel.tsx` 房主直链路径，房间状态与广播仍仅保留原始上游 URL。
- **Android 原生代理候选回退**：`src/platform/contracts.ts` 的 `BilibiliHostMedia` 扩展双轨可选候选字段；`BilibiliProxyPlugin.java` 将可选 `JSArray` 序列化传给 `native/bilicore/mobile/mobile.go` 新增的 `RegisterHostMediaWithBackups`（保留原 `RegisterHostMedia` 签名兼容）。Go 侧保持原子校验、会话版本检查、`allowedCDN` 白名单过滤、每轨上限 16 条且去重合并、备用地址不作为顶级键签发，以及 `mcdn.bilivideo.cn` / `mountaintoys.cn` 精确与子域降级，`/proxy` 遇 403/5xx 或网络失败自动切换备用节点。
- **验证与构建**：`npm run typecheck` 零错误；全量 466 项客户端测试（含新增 `v532-alignment.test.mjs` 与鸿蒙代理候选回退用例）及 `native/bilicore` 的 `go test -count=1 ./...` 全部通过；独立代码审查发现并修复 `cliCandidates.ts` 非字符串元素同步抛错、空主地址与尾斜杠去重键 3 处边界问题。Gradle 实际执行 `:app:buildBilibiliCore` 重建 ARM64 `bilicore.aar` 并编译 `BilibiliProxyPlugin.java`，双端本地签名包位于 `release/client-v2.6.1/`（APK 19,339,887 字节，HAP 9,725,874 字节，摘要记录于同目录 `SHA256SUMS.txt`）。该次没有执行真机联机复测。

## 2.6.0 对齐服务端 v5.3.0（2026-11-23，本地构建）

- 本轮将本地服务端源码更新至上游 `v5.3.0`（`3cf39d4e`），双端版本升至 `2.6.0` / `versionCode 260`，继续**不包含 Live2D** 及桌面端/管理台专属能力。
- **房间昵称与权限**：新增 `displayName.ts` / `roomDisplayNameStore.ts` / `useRoomDisplayName.ts`（按逻辑服务端、身份与房间隔离键），入房 `request-join` 与 `set-display-name` 同步 `viewer-renamed`；新增 `moviePermission.ts` / `useRoomMoviePermission.ts`（先订阅广播再拉取快照，防旧 GET/PUT 覆盖），房主面板在 `.zv-toggle-rows` 中统一以 Switch 提供「允许成员添加影片」，在线观众列表及弹窗支持登录用户与游客逐人点片授权与房管管理。
- **全网搜片与爬虫刷新**：新增 `crawler/api.ts`（90s/120s 超时、挑战反代地址经 `connectionUrl` 拼接服务端地址、兼容内置 Go 引擎 `completed: true` 验证响应）、`crawler/playback.ts`（写回前校验房间/会话版本/逻辑服务端，并提供忽略签名直链的 `crawlerAwarePlaybackKey` 防重挂载循环）及 `CrawlerSearchModal.tsx`（柔和圆角 8px 芯片、多站验证队列、安全桥接模式外部打开兜底）。`MoviePushPanel` 在 `betaFeaturesEnabled` 下合并顶层「全网搜片」与二级四库单选；房主在 `useWatchTogether` 公共加载路径统一刷新爬虫直链，覆盖手动点片、房管切片、下一部与自动续播。
- **媒体、全屏与评论打磨**：`apiFetch` 默认 `cache: 'no-store'`；`url-proxy.ts` 识别 `solseed.cn` / `szbdyd.com` / `bilivideo.cn` 并仅对 B 站代理附带 `Referer`；网易云排行榜改为 `playlist`；新增 `portal-host.ts` 与 `isElementFullscreen`，原生全屏下 `Modal` / `RequestNotification` / `message` 自动挂载到全屏宿主；`Slider` 移除宽度/位移过渡消除拖动滞后；`AnnotationToolbar` 新增主题化 `compact` 横排模式；`CommentPanel` 接入房间昵称占位与智能自动滚动（手滚暂停 5 秒恢复 + 统一 Switch）。
- **验证与构建**：`npm run typecheck` 零错误；全量 455 项客户端测试（含 `v530-alignment.test.mjs` 13 项）与 6 项打包测试全部通过；在 393×852 Chromium（ego-browser）完成房间面板、昵称弹窗、在线用户弹窗、全网搜片四库下拉、搜片选集、人机验证浮层及评论区截图核验；已完成独立代码审查并修复全部核实问题。双端本地签名包位于 `release/client-v2.6.0/`（APK 19,337,767 字节，HAP 9,726,916 字节，摘要记录于同目录 `SHA256SUMS.txt`）。设备联机复测范围见对应记录。

## 2.5.5 一起听音乐库导航（2026-11-21）

- 网易云「我的音乐」将主标签放在列表左上角，将对应的筛选项放在同一行右端。布局由 `MusicMyPage.tsx` 和 `src/mobile/design.css` 共同维护。手机和横屏双栏共用此布局，窄列表收紧分段按钮的内边距。
- Chromium 组件检查覆盖 320、393 和 844 px 视口。歌单和收藏两组筛选均贴齐列表右边缘、与主标签等高居中，各项中心均可命中。维护与音乐工具栏测试共 181 项通过，真机布局待验收。
- 发行包含下节的音乐设置页和 B 站栏目调整。签名安装包与构建摘要位于 `release/client-v2.5.5/`。

## 2.5.3 一起听设置与哔哩哔哩栏目（2026-11-21）

下文的签名包路径是构建时的记录。2026-11-30 将 `release/client-v2.5.3-{bili-ui,library-controls,listen-settings,room-ui,vod}` 五组过程包移入回收站。常规包目录 `release/client-v2.5.3/` 和点播恢复验收包 `release/client-v2.5.3-vod-recovery/` 仍可在本地找到。

- 设置页顶栏左侧返回、正中显示「设置」，下方分组使用共享的开关、滑块、选择器和确认弹窗。设置改动即时保存，网易云登录与退出统一由顶栏头像菜单处理。
- B 站页将「音乐分区」「我的收藏」居中排列，选中线紧贴文字。栏目列表支持横向滚动，右侧的添加栏目和全局屏蔽词按钮独立于滚动区。
- 在浏览器中以 320、393、844 像素宽度检查对齐，验证音源直连开关刷新后保留、收藏标签切换和屏蔽词弹窗入口。设置与音乐工具栏等 9 项回归通过。双端本地签名包位于 `release/client-v2.5.3-listen-settings/`，真机显示待验收。

## 2.5.3 房主身份点播的音轨换线（2026-11-21）

- 发布前已完成鸿蒙手机端复测，确认此前无法播放的普通 BV 视频能够播放。

- 房主身份解析优先返回原始线路。移动端通过本机代理并行读取视频和音频的前 64 字节。任一轨道请求失败或超过五秒，客户端按相同影片、身份、分 P 和画质再次请求服务端选择可达 CDN，并登记新的签名地址。账户切换和请求取消会使旧请求失效。
- 本机未绑定 B 站账号时，房主身份模式也能在播放失败后刷新地址。自动画质恢复将降档值传给服务端，手动选择继续使用指定画质。
- 在鸿蒙手机模拟器中用普通 BV 样片验证，默认 1080P+ 的主音轨返回 502，视频轨返回 206。换线后，1080P+ 与 720P 均取得双轨 206、视频帧和音频解码数据。720P 从第 10 秒定位后继续播放超过第 12 秒。签名安装包位于 `release/client-v2.5.3-vod-recovery/`。

## 2.5.3 普通 B 站视频播放修复（2026-11-21）

- 选择房主身份解析时，服务端返回视频与音频的 CDN 签名地址。客户端在解析成功后调用原生桥，将两条地址一起登记到本次代理会话，再交给播放器或离线缓冲。未登记的地址仍返回 403。切换账号会清除旧地址，旧会话返回的解析结果无法重新登记。
- 一起听侧边评论的触控热区和可见竖条分开，点击开合时把手保持原位。Emby、Jellyfin 和 B 站搜索输入框使用原有边框标记焦点。
- 使用普通 BV 样片验证了同一对音视频地址在登记前均返回 403、登记后均返回 206。通过 Android 共用 Go 代理和 Chromium 中的客户端 DASH 引擎验证了音画解码与拖动进度后的续播。鸿蒙代理的回归测试覆盖双轨登记和 Range 转发。两端签名包在 `release/client-v2.5.3-vod/`，真机验收待完成。

## 2.5.3 房间界面修订（2026-11-21）

- Emby 和 Jellyfin 在媒体库浏览窗口内提交影片。外层只选择已保存的挂载和播放方式，浏览按钮打开对应媒体库。保存影片来源时同时匹配挂载类型与编号，兼容两种服务使用相同编号。
- 手机竖屏的紧凑播放栏隐藏时间文字，保留进度条、设置和全屏入口。按钮共用一行，按实际可见的下一集、直播标记及旋转按钮分配宽度。横屏继续显示时间。
- 一起听的网易云、B 站评论使用中文标题、操作和状态提示。去掉评论标题的装饰线和评论、回复输入区的快捷键提示。
- 本轮本地签名包位于 `release/client-v2.5.3-library-controls/`。Chromium 组件检查覆盖 320 / 390 px 竖屏、横屏时间、设置点击、两种测试媒体库各添加一部影片，以及两种评论页文案。设备播放与真实账号评论发送仍待真机验收。

- 最新布局将一起看面板和透明聊天容器设为直角，底部手势避让仍在面板内部。原来透明容器的圆角会裁掉分段标签和发送开关的边缘。B 站视频搜索输入框的焦点线改为内描边。在 320 和 390 px 宽的 Chromium 组件检查中，搜索行均无横向溢出。在 32 px 模拟底部安全区下，面板铺到底边，标签与开关边缘可命中。对应本地签名包位于 `release/client-v2.5.3-bili-ui/`。
- 播放 Hi-Res 视频时，如果错误包含 `.dash.flac.audio` 和 `[]bilibili.rawDashMedia`，来源是 Go 服务端的 playurl 解码。CLI 模式选择房主身份时由服务端解析，本机代理转发媒体。服务端修复与客户端安装包独立交付，见 [ZViewer PR #51](https://github.com/Zero-wyc/ZViewer/pull/51)。

- 一起听的网易云分区和账号菜单沿用顶栏锚点。`design.css` 在弹出时提升 `.music-top-nav` 整个叠层，让带模糊效果的顶栏也能盖住内容卡片。菜单使用主题实底和卡片圆角。网易云与 B 站歌曲评论共用圆角输入框、卡片和操作按钮。
- 一起看的面板背景延伸到底边，`--app-safe-bottom` 由面板内部预留。弹幕轨道和实时弹幕复用上方分段标签，只在有数据时显示数量，空列表使用一行居中提示。投屏房主的在线观众排在房间设置下方。
- 本地 Chromium 组件检查覆盖两个音乐菜单的触点命中与选项跳转、横竖屏模拟 32 px 底部安全区、两个弹幕页的空状态、投屏观众列表及歌曲评论圆角。Android 签名 APK 保持 2.5.3 / 253，保存于 `release/client-v2.5.3-room-ui/`。系统手势区和键盘弹出后的布局仍待真机验收。

## 2.5.2 播放器对齐

- 共用播放器升级 vendored mediabunny 1.66.2 与 playsvideo 的探测、分段和封装逻辑。TrueHD 等音轨先回退到可用轨，只有视频可用时静音出画面并提示原因。
- 纯音频重封装按时长切分，定位进度仍走现有播放器控制器。AVI / WMV 在初次加载和重载前拒绝，TS 保留重封装入口。MKV 内嵌字幕由独立解析器提取。
- 446 项自动测试及 TypeScript/Vite 构建通过。Android 2.5.2 本地签名包为 19,322,487 字节，ARM64，APK v2 签名与 2.5.1 一致，32 项网页资源核对通过。构建记录和 SHA-256 位于 `release/client-v2.5.2/`。
- 桌面 Chromium 实播验证了纯音频 MKV 起播和拖动、TrueHD 兼容轨回退和静音提示、DTS 与 24-bit FLAC 解码。独立 MKV 解析器通过内嵌 SRT 探测与提取检查。Android WebView 实机播放和房间同步待验收。

## 2.5.1 资源精简与压缩

- Android：`useLegacyPackaging true` 压缩 ARM64 原生库；R8 保留 Capacitor 插件、JavaScriptInterface、Go JNI、WebRTC 及 `org.jni_zero` 类。模拟器发现缺失 `JniInit` 会在 JNI_OnLoad 启动时崩溃，因此不能只保留 `org.webrtc`。
- 原生库在安装时展开，下载包体减少不等于安装占用同比减少。
- HarmonyOS：`scripts/sync-web.mjs` 调用 `pack-web.mjs` 生成 `resources.json` 和 zlib 数据；`LocalWebResources.ets` 按原 URL 异步解压，`Index.ets` 完成响应后交给 ArkWeb。字体、JS、CSS、WASM 按实际收益选择压缩，不改变解压后的内容。
- 鸿蒙缓存仅在内存，限 16 MiB；单文件限 32 MiB，解压串行，同路径并发去重。退出页面清理缓存并拒绝过期结果；重启或升级从安装包重读，不依赖遗留磁盘缓存。损坏或缺失资源返回失败。
- 构建、一次 SHA 摘要及测试记录位于忽略目录 `release/client-v2.5.1/`；发布复用构建记录，不重复计算安装包摘要。
- 正式签名包：Android 19,238,523 字节（18.35 MiB），HarmonyOS 9,621,189 字节（9.18 MiB）。相对原 2.5.0 通用 APK/HAP 的 79.89 / 29.06 MiB，分别减少约 77% / 68%；安卓还包含此前移除多余 ABI 的收益。
- 自动验证：TypeScript 检查通过；maintenance 172、Bilibili 79、alignment 102、Piik 60、music toolbar 8、live 11、upstream 5、packaging 6，共 443 项通过。资源测试覆盖损坏重试、并发去重、缓存上限与退出竞态。
- 安装包：APK v2 签名及 HAP verify-app 通过，HAP 证书与上一正式版一致；APK 仅含两个压缩 ARM64 原生库，`JniInit` 保留。APK 33 项、HAP 32 项网页文件与生成资源一致；鸿蒙清单中的压缩数据可完整解压，原始内容与前端输出一致。包内无 Live2D 或私密源文件。
- 模拟器：Android 17 x86_64 的 ARM64 转译环境、HarmonyOS Pura 90 Pro 安装正式签名包，验证本地界面、游客登录、房间列表、入房、合成 MP4 播放及进度推进、评论、音乐歌单与播放器入口。测试服务器从本地 `ec0ac153` 源码构建，媒体和账号为隔离合成数据。
- 语音：权限入口/面板可用；隔离环境中的 Piik 媒体连接未完成，不能据此认定语音通话或投屏收发已通过。B站真实账号/线路、MKV 特殊音轨、蓝牙、后台长时播放及实体设备的跨端同步仍需实机复验；未声称全场景功能验收通过。

## 共享前端与宿主边界

```mermaid
flowchart TD
  Web[共享 React 页面与业务 src/upstream + src/mobile] --> Ports[src/platform 契约与分派]
  Ports --> Android[Android Capacitor / Java]
  Ports --> Harmony[HarmonyOS ArkWeb / ArkTS]
  Android --> Go[native/bilicore Go 解析与代理]
  Ports -. macOS 重构计划 .-> IOS[iOS Capacitor / Swift]
```

Android/HarmonyOS 使用同一 Vite 前端。修改页面、样式、交互和房间逻辑时直接改根目录 `src/`，宿主在构建时同步 `dist/`。

| 层 | 已共享内容 | 必须单独适配的部分 |
| --- | --- | --- |
| 页面、移动交互 | `src/App.tsx`、`src/mobile/`、`src/upstream/components/` 与 CSS | 宿主提供安全区、键盘和窗口尺寸 |
| 房间与业务 | API/Socket.IO、状态 store、成员权限、片单、音乐队列、字幕弹幕、Piik 信令 | 宿主提供连接、凭据和媒体资源 |
| 播放策略 | 来源选择、影片身份、同步、取消/恢复和播放器设置 | WebView 和 ArkWeb 的轨道、解码及事件需分别实测 |
| 平台契约 | `src/platform/contracts.ts` 和各能力适配器 | Android 注册 Capacitor 插件，鸿蒙通过 bootstrap 和 `zviewerHost.request` 转给 ArkTS |
| B站解析/网络 | 前端消费统一的解析结果和媒体身份 | Android 使用 Go 核心和 Keystore，鸿蒙使用 ArkTS Resolver/LocalProxy/Wbi 和系统凭据存储 |
| 屏幕共享 | Piik 信令、会话状态、画质参数和 UI | Android 用 MediaProjection 和随包 WebRTC，鸿蒙用 ArkWeb `getDisplayMedia` / `RTCPeerConnection` 和原生授权 |
| 系统能力 | 双端共用调用接口和大部分生命周期策略 | 权限、后台音频、媒体通知、音频路由、亮度、方向、安全区、系统返回、更新安装按平台实现 |
| 构建发布 | 版本/协议/验收规则可统一 | APK/HAP/IPA、签名、SDK、架构和上架流程独立 |

源码入口：`src/platform/runtime.ts` 选择平台；`src/platform/screenShare.ts` 选择原生共享后端；`ZV-HarmonyOS/scripts/bridge-bootstrap.js` 注入桥；`ZV-Android/app/src/main/java/com/zviewer/mobile/MainActivity.java` 注册插件。`native/bilicore` 不是三端通用原生运行时。

第三个宿主将从这套页面直接接入。能力分派、Go 复用范围和验收步骤见 [iOS 重构计划](ios-rebuild-plan.md)。

## Android 包体积审计与 ARM64 优化

测量对象是本地保存的原 2.5.0 签名 APK/HAP，按 ZIP 条目压缩后占用统计；单位 MiB（1,048,576 字节），不是安装后空间或内存占用。没有重复计算原发行包摘要。

| 原 APK 组成 | MiB | 说明 |
| --- | ---: | --- |
| ARM64 原生库 | 18.95 | WebRTC 11.53 + Go JNI 7.41 |
| x86_64 原生库 | 23.34 | WebRTC + Go JNI |
| 32 位 ARM 原生库 | 6.51 | 仅 WebRTC，无 Go JNI |
| x86 原生库 | 12.03 | 仅 WebRTC，无 Go JNI |
| Web 资源 | 15.39 | 与鸿蒙共用的前端、字体、模型等 |
| DEX、资源与其他 | 3.67 | DEX 本身 2.59 MiB，另含签名/对齐开销 |
| 原 APK 总计 | 79.89 | 83,767,120 字节 |
| 原 HAP 总计 | 29.06 | 30,476,076 字节，无随包 Go/WebRTC .so |

原 APK 的 `.so` 未做 ZIP 压缩；HAP 的 rawfile 也未压缩，而 APK 的多数 Web 文件已压缩，所以不能直接把两平台的资源数字相减当作框架开销。鸿蒙借助 ArkWeb 的采集/RTC 能力和 ArkTS 实现，Android 另带原生 WebRTC 和 Go。

本轮已按 ARM 分发要求实施：`ZV-Android/app/build.gradle` 增加 `ndk.abiFilters 'arm64-v8a'`，`scripts/build-bilicore.mjs` 的 gomobile target 改为 `android/arm64`。只支持完整的 64 位 ARM 组合，不提供 32 位 ARM 或 x86 模拟器安装包。新 APK 不同于 GitHub 上已有的通用包，保留独立本地文件名，不覆盖原发行包。

- 结果：**79.89 → 37.96 MiB，减少 52.49%（41.93 MiB）**；实际大小 39,801,405 字节。
- 文件：`release/client-v2.5.0-arm64-local-20261116/ZViewer-Client-2.5.0-android-arm64.apk`，版本仍为 2.5.0 / 250。
- 构建：Gradle `assembleRelease` 成功；APK 和生成 AAR 均只含 ARM64，APK 内两个必需 .so 完整；61 项 Web 资源与原正式包逐字节一致。
- 签名：apksigner 验证通过（v2），证书与原正式包一致；摘要只在构建完成时生成一次，见同目录 `android-build-record.json`。
- 本地检查没有覆盖实体手机安装、后台播放、B站解析及投屏收发；也没有发布或替换 GitHub Release。

以上 2.5.0 ARM64 数据仅作历史对照。2.5.1 已实施 Live2D 移除、原生库压缩及 R8，以顶部维护基线为准。未裁剪中文字体字集，也未移除仍在使用的播放器。


## 架构与源码入口

| 功能 | 维护入口与约束 |
| --- | --- |
| 首页、房间、移动布局 | `src/App.tsx`、`src/mobile/MobileRoom.tsx`、`src/mobile/mobile.css`；房间状态与权限在 `src/upstream/store/roomStore.ts` 及相关 hooks。 |
| 服务器连接与凭据 | `src/platform/connectionTransport.ts`、`serverConnection.ts` 与 `ZV-Android/app/src/main/java/com/zviewer/mobile/ServerConnectionPlugin.java`；连接证书和私有凭据留在原生侧，不能进入房间广播、网页日志或发布源码。 |
| 媒体播放与同步 | `src/upstream/modules/player/`、`sync-playback/`、`src/platform/playerDisplay.ts`；真实媒体身份与设备本地可播 URL 分离，切片/seek/离房要废弃过期异步任务。 |
| 视频显示、返回与系统媒体 | `src/mobile/PlayerDisplayControls.tsx`、`useNativeBack.ts`、`useSystemMediaSession.ts`；原生实现为 `PlayerDisplayPlugin.java`、`SystemMediaSessionPlugin.java`、`PlaybackService.java`。全屏退出须恢复方向与系统栏。 |
| B 站解析、账号、代理 | `native/bilicore/core/`、`native/bilicore/mobile/`、`scripts/build-bilicore.mjs`、`BilibiliProxyPlugin.java`、`src/platform/bilibiliProxy.ts`；WBI、PGC、UGC、画质与音轨仍需分别回归。Cookie 留在本机原生/Go 层。 |
| 媒体库与番剧 | `src/upstream/modules/emby/`、`jellyfin/`、`kazumi/`、`anisubs/`、`modules/player/services/library-hls-proxy.ts`；HLS 相对路径用选定服务器路由，媒体库版本使用真实 MediaSource ID。 |
| 音乐与语音 | `src/upstream/modules/music/`、`voice-chat/`、`src/mobile/useMusicAudioRouting.ts`、`AudioRoutingPlugin.java`；私人漫游仅房主在片单写入成功确认后推进，双端语音使用 Piik v24 信令及返回的票据/ICE 配置。 |
| 更新入口 | `src/mobile/AboutApp.tsx`、`appUpdates.ts`、`src/platform/appUpdates.ts`、`ExternalLinksPlugin.java`；只识别正式客户端 Release 和 APK，下载链接由系统浏览器打开。 |

`src/upstream` 是按服务端协议移植的共享业务，`src/mobile` 是双端移动 UI，`src/platform` 是可替换平台契约。`public/`、`vendor/mediabunny/` 和 `vendor/playsvideo/` 是运行时资源。playsvideo 本地媒体修复直接维护在 vendored 副本中，依赖升级见 [维护记录](../vendor/MEDIABUNNY-LOCAL-PATCHES.md)。

### 共享层与宿主的调用链

React 页面先调用 `src/platform/contracts.ts` 中定义的能力，再由 `runtime.ts` 选择 Capacitor 插件。`MainActivity.java` 注册插件，Java 宿主负责权限、WebView、系统媒体和到 Go 解析器的连接。新增平台能力时，应先确定请求参数、返回值、失败码和取消语义，再同步 HarmonyOS 的 `zviewerNative` 方法；仅在 Java 增加方法会使鸿蒙共享页面落入不可用状态。

根目录 `npm run build` 的 `dist/` 会在 `android:sync` 后进入 Android `app/src/main/assets/public/`。`src/`、`public/` 和 `vendor/` 是源，生成的网页资源不能手工修复。上游服务端改动需要先确认 REST/Socket DTO 与房间权限，再将差异定向移植到 `src/upstream`，不要覆盖 `src/platform`、原生插件、本机连接通道、主题和本地媒体补丁。

## 服务器连接与凭据

### HTTP、HTTPS与原生通道

修复“地址探测成功，但游客/账号登录提示无法连接服务器”。旧版 `probe()` 在 WebView 请求失败后可由原生探测判定地址可用，而登录与后续 REST/Socket 仍直接访问内网 HTTP；两条请求路径可能产生不同结果。`native/bilicore/mobile/server_connection.go` 现在为 HTTP 地址也创建仅绑定当前服务器的随机回环通道，统一承载公开设置、登录 POST、Cookie、REST、Socket.IO/WebSocket 与流式/Range 请求；HTTPS 仍按既有证书策略处理。`connectionTransport.ts` 补齐明文 `ws:` 映射，保存与广播继续使用逻辑服务器地址。空地址且关闭证书例外表示关闭原生通道，切服、断开会清理连接与 Cookie。

共享 `serverConnection.ts` 对证书例外通道返回的 502 追加原始地址的无凭据原生诊断，仅在确认 TLS/端口不可用时继续 HTTP 候选；真实后端 502、401/403、证书错误，以及没有有效 HTTP 公开接口证据的网络错误，不会触发自动降级。`App.tsx` 登录复用刚确认的地址和通道，修改地址、模式或证书选项时清除选择，避免登录时重新探测协议和重开通道。问题证据、双端运行验证及本地安装包见 [内网连接修复验证](#历史验证与待验边界)。本次统一版本为 2.1.10 / 220，正式安装包已发布，构建记录位于 `release/client-v2.1.10/`。

探测不带账号凭据；证书例外仅绑定当前服务器origin，外部媒体CDN及独立语音服务器继续严格校验证书。退出、换账号、切服、关闭例外时清理Cookie、回环通道及旧代次。持久化和广播使用逻辑服务器URL，随机127.0.0.1端口及能力路径只在本机使用。账号密码、Cookie、token、二维码、原始日志和签名材料不得纳入源码。

## 影片、播放策略与跨来源同步

### 片级播放设置与媒体应用事务

本轮基线为服务端 `e3af086c7bd98ee0d4697386b69678f92ea54d81`。新增 `PlaybackOptionButton.tsx` 与 `MovieRuntimeSettings.tsx`：非 B站影片卡使用图标＋粗体中文的独立胶囊按钮，保留服务器中转与浏览器转码两个布尔值；添加面板按用户后续要求恢复 `PlaybackOptionToggle.tsx` 的说明卡＋滑动开关，沿用原草稿默认值与来源可见性。按用户后续反馈将可见胶囊缩为 32px、文字 12–13px、图标约 13–14px；`PlaybackOptionButton.css` 通过所在面板容器宽度（cqw/clamp）和字体比例适配窄屏/分屏，允许整按钮换行。外层触摸高度保留 44px，展开标题图标缩为 14px，不全局缩放其他控件。胶囊开启时使用 primary 实心填充、on-primary 对比色和勾选图标，关闭为表面色描边；勾选位预留宽度避免状态变化时跳动。影片卡默认折叠；屏幕共享隐藏，观众只读，写入要求当前分享端且具 root/持久房间所有者权限，REST 鉴权仍由服务器执行。

最终对齐由 `.playback-option-content` 对称预留半个勾号区域：左侧图标固定，文字与图标垂直居中；关闭时文字在图标右侧剩余区域居中，开启时文字左移半个勾号区域并显示右侧勾号，按钮宽高和图标边界不变。普通状态过渡 160ms，减少动态效果时接近即时切换。320/393/768px、100%/130% 字体、深浅主题、系统字体与实际载入的华文行楷共 24 组实测通过；字体行框与图标垂直中心误差小于 0.004px。该结果为实际组件浏览器几何验证，不能替代原生宿主或真机验收。

`roomStore.saveMoviePlaybackSettings` 只 PUT 改动字段，确认响应 Movie（兼容旧响应时 GET），按房间会话、逻辑服务器、事务令牌保护。`setMovies` 暂存保存中的策略，已确认值与无版本广播冲突时 GET 权威片单；GET 请求代次和 saving 阶段快照拒绝迟到结果。保存与媒体应用状态分开，当前影片交给 `useWatchTogether` 的完整源标识重载；非当前影片只保存。应用保留时间、倍速、暂停意图，成功 attach 后才写入可广播播放状态。失败保留新设置，停止失败管线、广播上次成功源的暂停态并显示重试；换片、离房、身份变化和旧回调失效，不反向 PUT 自动回滚。

ani-subs 返回明确片级转码值；Kazumi 采用元数据解析并兼容旧 HTTP(S)/代理记录，拒绝 `kazumi://` 占位地址作为回退媒体，保留必要源站头并剥离添加者的服务端凭据。Kazumi/CMS 代理使用相对地址，经本机所选服务器、路径前缀与原生连接通道完成鉴权，避免固定到添加者入口。观众以广播 `noProxyFallback` 对中转双向协调，保留片级 false、清理旧音轨/编码。

B站 JSON/NDJSON/CLI 接收 `isHdr/hdrType/videoCodecid`，按真实 codec/profile 做三态能力预检；明确不支持时保留旧引擎与档位，缺字段或探测不可用按未知处理。手动本机选档先解析预检再确认，旧会话结果不提交。仍保留普通 SDR/AVC/AAC 策略与原有 HDR/Dolby 过滤；手动 HDR 和音乐背景 HDR 按执行文档 B01 后置，未获得真实设备显示验收。`desktopManaged` 类型项 B02 本轮未实施。

语音 `transport.ts` 监看实际活动 publisher/subscriber PC/ICE，加入、重连与中断开启约 10 秒媒体窗口；等待麦克风授权不计入超时。每轮提示一次，恢复后清除；SDK 私有诊断不可用显示待确认，不直接断开通话。PC 替换、离房、重试均清理监听与计时器；线路仅采用当前 selected candidate pair。客户端不设置 UDP/TCP/TURN 固定端口，不修改 NAS 网络。

Android `native/bilicore/core/resolver.go/quality.go/pgc.go` 的实际 UGC/PGC 请求统一 `buildFnval`，修正会员、8K、AV1 位组合，MP4 保持 fnval=1；历史回归曾截获真实请求验证。修改后重建 ARM64 Go AAR，再同步网页资源和构建 APK。

### 串行切源、预览与失败重试

依据 [双端检查报告](#历史验证与待验边界)，对齐固定服务端源码 `fe55ddebedb91a4834d6752c5619ea75efec0bbd`。广播、请求状态 ACK 与网页房主预览统一交给 `useViewerStateSync` 串行应用，只在实际 attach 成功后记录源、转码与中转策略；同 URL 改策略也重新加载，同策略只同步播放字段。队列保留最新状态，取消旧下载，失败可重试；订阅独占队列，离房/换片/切房后的迟到任务不能写回。请求期间收到新广播时忽略旧 ACK，服务器心跳继续只校正当前媒体。

`usePlayerSource` 在串行队列内按已成功加载的 PlayerSource 与 video 元素去重，比较地址、音轨、格式、编解码、headers、Blob 和两项策略；移除只按 URL 的提前返回，避免加载中策略切回被丢弃。失败清空已应用标记，不把已销毁的旧引擎记为可复用。观众重新解析 anime/Kazumi/CMS 时保留广播中的明确策略，禁止旧片单强制覆盖直连；预览不重新解析上一影片。HLS 传入恢复起点，并等待首帧数据（readyState ≥ 2）后才返回，避免 ArkWeb 连续重载后过早 seek。

访问统计使用 `movie-source/media-policy.ts`：数据源取 serverProxy、挂载取 directLink，已解析的服务端媒体代理 URL 优先判为中转，预览可由 noProxyFallback 判断；显示与复制共用该结果。WebDAV/OpenList 字幕仍使用原挂载标记。删除当前选择器未使用的单集预览回调与失效属性，保留多选/批量加入片单；其他预览入口与专用事件完整透传中转/转码策略。直连错误指引覆盖数据源与挂载，保留原生 HTTP/证书通道。

本次不覆盖 Android Go/HarmonyOS ArkTS 的 B站内置解析、账号边界或 CLI-only 规则；不修改 iOS、不构建 IPA。模拟器、正式签名包与未覆盖的真机范围分别见 [2.1.5 验证记录](#历史验证与待验边界)。

### 跨来源完整快照

双端共用 `src/upstream/modules/sync-playback/services/state-merge.ts` 的 `restoreStateSnapshot`。房主消息中的完整 state 为权威快照；显式清空旧状态中已不存在的音轨、CID、格式、编解码与清晰度字段，避免 JSON 省略 undefined 后由 diff 浅合并保留 B站音轨，令 Kazumi HLS 误入 DASH。`useViewerStateSync` 与 `usePlaybackStateRequest` 使用该恢复函数；心跳仍只校正同一媒体的播放进度，不恢复迟到旧源。

### 房间权限、媒体库和字幕

房间状态以服务端当前影片、片单和角色广播为权威。`roomStore.ts` 记录的影片 ID、CID、剧集和服务器逻辑 URL 跨设备一致；Go 本机代理的随机回环 URL 只能在当前设备解析/播放时产生，不能写进片单、缓存的逻辑身份或 Socket 广播。观众拿到播放状态早于片单元数据时，`useVideoSource` 应等待匹配影片资料；切 P/集、离房、切服或新请求开始后，旧解析结果必须失效。

`MovieListPanel.tsx`、`MoviePushPanel.tsx` 和 `playlistOrder.ts` 管理片单展示、添加、排序。完整排列与 root/房主权限由共享层先校验，服务端仍作最终鉴权。清空片单使用单次服务端删除请求并等待权威广播；响应失败不能先清 UI。自动续播位于 `room/watch-together/autoContinue.ts`，只从最新片单选下一部；房间/角色/模式变更需取消等待中的推进。`src/upstream/modules/sync-playback/` 负责房主/观众心跳、seek 抑制和状态合并，播放控制改动必须联测媒体换源与自然结束。

`src/upstream/modules/player/engines/` 根据媒体格式选择 MP4、HLS、DASH、FLV 或浏览器转码路径。`library-hls-proxy.ts` 处理媒体库主/子清单、相对分片与鉴权，`vendor/playsvideo/` 保留 MKV cue 与 AAC 时间轴修复，`modules/subtitles/pgs-decoder.ts` 负责 PGS 位图。HEVC/Opus、ASS/PGS 与多音轨的设备兼容性以实播、拖动和字幕切换结果为准。

2026-10-14 HLS 连接核查：HTTPS 登录与游客登录都将服务端返回的 token 保存到本机，主清单、分片与密钥的服务端代理请求使用 URL token 鉴权，不能因 hls.js 未启用 Cookie 凭证就推断请求必然 401。修复共享 `getApiUrl()` 在证书例外回环通道下的尾斜杠，避免无路径前缀的服务器被拼成 `//api/...`；HLS loader 的 API 判定统一使用逻辑服务器地址，避免把本机通道对应的 API 再重建为代理请求。历史HLS鉴权回归使用实际 token 存储和 URL 构造函数覆盖双端来源、HTTP/HTTPS、路径前缀、证书例外通道、相对密钥与分片；这是自动化验证，不等于真机或线上故障复现。截图错误 URL 只展示前 80 字符，不能用它判断末尾是否带 token。

## B站账号、解析与设备能力

### 短链、分P、竖屏与账号路由

`modules/bilibili/input.ts` 提取分享文本里的 B站地址，保留查询参数；`MoviePushPanel.tsx` 的首次解析、切画质与切分 P，以及 `movie-source-resolver.ts` 的历史短链恢复，统一使用展开后的逻辑地址。`native/bilicore/core/mobile_input.go` 跟随受限重定向，不发送账号凭据；规范化时保留 `?p=N`。`quality.go` 在显式 CID/分 P 缺失时从 URL 选择分 P，返回规范地址保留实际分 P。服务器已有“先展开再识别 BV/ep/ss”的实现，本次只对齐客户端，不修改或部署服务器。

`nativeQualityPolicy.ts` 对横竖两组宽高分别执行 MediaCapabilities 检测，继续核对 codec、smooth、帧率及账号真实权限。Android `quality.go` 仍按实测能力逐轴筛选；无能力参数的 AVC 1080P30 保守默认补齐竖屏尺寸，不将空能力列表当成支持。实际反馈视频的 720P=720×1280、1080P=1080×1920，旧横屏能力 1920×1080 会误排除两档；480×852 则可通过。

`PlayerControlBar.tsx → PlayerDisplayControls.tsx → playerDisplay.ts` 读取当前 videoWidth/videoHeight，竖屏全屏请求 portrait，横屏和未知尺寸沿用 landscape。监听 loadedmetadata/resize 处理迟到元数据与全屏换源；相同比例的尺寸事件不反复覆盖手动解锁。方向请求保留串行代次保护，退出、卸载、离房解除锁定并退出沉浸模式。投屏与其他播放器沿用已有方向规则。

后续根据用户确认修复“仅登录服务端无法添加”：`getActiveCliProxyUrl` 在两端均要求 ready 且 loggedIn，普通内容无本机登录时进入服务端解析；`getBilibiliInputResolvePolicy` 为添加、切画质与分 P 统一检查 PGC CLI-only 条件。已登录本机的解析失败继续抛出，不静默切账号；CLI-only 不能走服务端。服务端 DASH 使用共享画质选择器，本机登录并启用 CLI 时保留 NativeQualitySelect。账号卡片分别显示服务端与本机状态，试看提示引用“当前解析账号”。

### B站双实现与质量规则

Android 的 `native/bilicore/core/wbi.go`、`pgc.go`、`resolver.go`、`quality.go` 与 `mobile/mobile.go` 构成 WBI、UGC/PGC、画质和本机 HTTP 代理链。根前端 `src/upstream/modules/bilibili/` 展示质量与解析状态。HarmonyOS 的 ArkTS WBI/Resolver 是独立实现：改签名、重排表、特殊字符编码、会员错误、分 P/集、DASH 音轨或业务 `result` 解析时，两边都要用同一固定输入向量与真实请求核对。普通画质自动选择要排除设备不兼容的 HDR/Dolby 档位；手选画质失败不能悄悄报告更高或不同轨道。

账号登录且本机代理可用时，默认“自动最高”只在账号权限、真实轨道与设备解码能力允许的普通画质中选择；HDR/杜比档位不能只按 qn 数值自动选入。没有可播的 1080p 以上画质，或高画质恢复预算耗尽时，优先尝试真实可用的 720p；若源站不提供 720p，继续尝试实际可播的更低档位并显示真实画质。会员/地域/影片删除等权限错误不能靠降画质掩盖。用户手选画质后以手选为准，登录回调或代理重连不能擅自升档；切 P 与换片须重新核对当前媒体身份、实际轨道和音视频同步。

`cliOnly` 影片必须先保持原有逻辑身份，只允许本机 CLI/本机账号路径解析。房主的桌面 `127.0.0.1` 地址不可能供观众设备使用，服务器代理兜底也不能突破 `cliOnly` 约束。Android 的服务器连接例外只作用于明确选择的 origin；随机私有通道供 HTTP、Range 与 WebSocket 使用，撤销时关闭在途请求。普通外域仍按系统 TLS 校验，不要全局关闭证书验证。

## 界面、选集与显示偏好

### 完整名称与列表网格

共享前端新增 `src/upstream/hooks/useFullMediaNames.ts` 与 `components/FullMediaNameToggle.tsx`。标题区的“完整显示”滑动开关默认打开，偏好以 `zviewer-show-full-media-names` 保存在当前设备的 localStorage，并即时同步同一应用中的浏览器和选集入口；存储不可用时保留本次运行的内存偏好。开启时列表与海报卡片的影片、剧集和分集名称按可用宽度自动换行，无行数截断，连续英文或文件名也可断行；关闭后恢复列表单行省略、海报标题两行省略。标题与操作按自然宽度优先同排，空间不足才换行；目录导航独立保持单行，各级名称以相同宽度分配空间，超长省略，不受完整显示开关影响。剧集整部添加按钮单独留出操作行，多选和批量添加沿用原逻辑。

实际番剧入口为 `AnimeSourceBrowser.tsx → EmbyBrowser.tsx`，覆盖 Kazumi、ani-subs 与 CMS 的搜索结果和进入后的选集；Emby/Jellyfin 媒体库复用同一浏览器。B站搜索入口 `BiliSearchModal.tsx` 的搜索卡片、详情标题和分 P 名称，以及 `MoviePushPanel.tsx` 解析影片后的“选择分集”弹窗，都读取相同完整名称偏好。已添加影片的实际切集入口位于 `MovieListPanel.tsx`，仅为该处 `Select` 启用 `wrapLabels={showFullNames}`，使选中项与展开选项均可换行；普通来源、画质等下拉框保持原来的紧凑规则。`AnimeEpisodePicker.tsx` 当前未作为实际选集组件挂载。

共享 `hooks/useEpisodeViewMode.ts` 与 `components/EpisodeViewToggle.tsx` 提供显式“列表 / 网格”按钮，默认列表，按 `zviewer-episode-view-mode` 保存本机偏好并在各实际选集入口间共享。2026-10-23 将网格下限从 120px 调整为 5.5rem（默认字号约 88px），由实际选集区域宽度计算列数，常规手机可排三列，窄屏或大字号自动减少，平板/横屏继续增加且无四列上限。列表仍每集一行，完整名称偏好继续控制换行，搜索结果的列表/海报墙偏好保持独立。

分集统一使用 `components/EpisodeCard.tsx` 与 `EpisodeCard.css`：主题色描边、至少 44px 触摸高度，选中为 primary 实心、对比文字和勾号；没有封面或图片最终加载失败时收起图片区，只显示集名，不显示 Film/Play 占位图标。自定义源使用已有封面及原图片代理回退，Emby/Jellyfin 使用各自挂载图片代理，B站搜索分 P 使用已取得的视频封面；解析结果没有封面字段时不额外请求。保留多选、全选、批量添加、失败项保留和原页面切换行为。覆盖 Kazumi、ani-subs、CMS、Emby、Jellyfin、B站搜索分 P 和解析分集，也同步备用 `AnimeEpisodePicker`；WebDAV/OpenList/FTP 和服务器文件页仍采用其文件浏览布局。

房间设置、外观与本机B站入口保持独立。Portal使用当前主题，视频画布保持黑色；主题或字体变化不重建播放器。完整名称、网格偏好只保存在本机。添加影片保留说明卡加滑动Switch，运行期片级设置使用图标、粗体中文、实心选中态和勾号；两处不能混成同一界面。窄屏、横屏短高度、130%字体、安全区、键盘及返回键须单独检查。更多菜单使用实际按钮位置和菜单高度定位，操作不穿透到视频手势。

### 2026-11-21 界面统一与动效

一起看、一起听和大厅改用同一套视觉规则，安卓和鸿蒙共用这套网页实现。视觉方案先用对比稿确认（对比稿不在仓库内），再按以下约定实现：

- **设计层**：`src/mobile/design.css` 在 `mobile.css`、`appearance.css` 之后加载，只做视觉覆盖。以后的界面调整优先写在这里，不要回头改上游组件里的 Tailwind 颜色和圆角。
- **圆角阶梯**：`MobileAppearance.tsx` 按外观设置的圆角档位写入 `--zv-r-chip / --zv-r-ctl / --zv-r-card / --zv-r-sheet` 四个变量。"中"档为 8 / 12 / 16 / 24px，"无/小/大"同比缩放。`--md-sys-radius-small/medium/large` 和 Tailwind 的 `rounded-*` 都映射到这四档，原来的 4px 小圆角不再出现。头像、圆形按钮、开关保持胶囊形。贴着屏幕边的面板不做圆角：竖屏一起看的视频和下方面板直接相接，面板铺到屏幕底。
- **层级**：L1 是顶栏和内容区整块玻璃（`--appearance-glass`），L2 是内嵌卡片和按下态（`--appearance-field`），最多套两层。一起听的歌单、详情、B站分区和私人漫游，文字都落在玻璃上，不再直接压在壁纸上。强调色统一用 `--appearance-accent`，`mobile.css` 里遗留的绿色已被设计层覆盖。
- **标签**：一级标签（聊天/片单、网易云/哔哩哔哩、歌单/收藏、音乐分区/我的收藏）统一用会滑动的 20×3px 短指示条。二级分段（评论区/弹幕轨道/实时弹幕、我创建的/我收藏的、一起看/一起听）统一用底槽加滑动高亮块。`MobileRoom.tsx` 通过 `--zv-tab-count / --zv-tab-index` 告诉 CSS 指示条该停在哪里。
- **底部抽屉**：`Modal` 新增 `variant="sheet"`，只在 `useIsMobile()`（宽度小于 768px）时生效，横屏和平板仍是居中对话框。拖动逻辑在 `components/ui/useSheetDrag.ts`：拉过面板高度的 35% 或向下快速甩动就关闭，否则回弹。目前"添加影片"和"房间设置"用抽屉；离开确认这类短对话框保持居中。抽屉里的添加影片卡片不再显示重复的标题头。
- **房间设置**：`RoomInfoPanel.tsx` 里的"自动通过申请""入房需要审批"由文字按钮改为开关行，逻辑不变。
- **一起听**：
  - 网易云/哔哩哔哩两个标签居中靠拢。
  - 歌单详情去掉"全部歌曲"装饰文字，"播放全部"改为主按钮。
  - B站分区右下的翻页、随机、刷新按钮默认收成一个按钮（`MusicBilibiliPage.tsx` 的 `toolsOpen`，收起时加 `inert`），点开后依次弹出。
  - 竖屏全屏播放器的封面区按剩余高度自适应（`container-type: size`），控件下方不再留大片空白。
- **动效**：
  - 按钮按下会缩小。规则用 `:where` 写成零特异性，组件自己写了 transform 时以组件为准。
  - 标签内容按切换方向滑入；页面和列表首屏依次浮现，只错开前 7 项。
  - 抽屉升起和下沉；片单删除时由 `hooks/usePresenceList.ts` 把被删的项保留 260ms 收起。
  - 入场动画一律用 `backwards`，不用 `both`。原因是动画结束后残留的 transform 会让 `.mobile-room` 变成 fixed 子元素的定位参照，导致悬浮层错位。
  - 动效只改 transform 和 opacity。"精简动画"开关和系统的减少动态效果设置都会关掉这些动画。
- **验证**：TypeScript 检查和 Vite 构建通过；maintenance 172 项、music toolbar 8 项、packaging 6 项、alignment 102 项测试通过。在浏览器里按鸿蒙外观检查了 360×740、400×860、412×915 竖屏和 860×400 横屏，深浅两种主题都看过，抽屉拖动关闭也试过。真机 WebView 的模糊性能和片单删除动画的实际效果，还要在真机上确认。

## 音乐、队列与语音

### 2026-10-23 播放页配色与大屏布局修复

横屏将播放内容和原竖向工具栏合并到同一张卡片，工具顺序及业务回调保留。卡片提供稳定的亮/暗背板，卡内按钮跟随播放页 UI 深浅色，避免应用主题与视频背景造成图标失配；开关选中使用主题容器色，红心保留语义色。工具按钮保持 44px 触摸区域，矮窗口可独立滚动，队列溢出时继续使用视口内的 sheet。高窗口中，播放内容和工具组各自垂直居中；内容超高时从起点滚动，避免首项不可达。歌手行去掉偏移装饰并与迷你三键居中对齐，横屏播放按钮继续使用主题色背景。

完整播放器的竖屏判断改为视口方向，不再限制 768px 以下；平板竖屏沿用手机单列、歌词/卡片切换、五键主控制与水平辅助工具。大屏竖屏使用可用宽度的 82%（最大 900px），封面随剩余高度伸缩，歌曲信息、播放控制和底部工具同宽铺开，避免把手机尺寸卡片缩在屏幕中部。方形封面、原按钮功能、长歌名循环滚动保留。模式和列表按钮明确使用卡片文字色：浅色背板黑色，深色背板白色；竖屏顶部状态文字同样跟随深浅色。歌词面板四角定位方框按要求全部删除，保留歌词滚动、点击定位及音质文字。

浏览器真实组件检查覆盖 320–1280px 宽、375–1440px 高、16/22/24px 字号与深浅 UI/相反应用主题，另覆盖 26px 顶部和 28px 底部安全区。检查通过：无横向溢出、方形封面、音量可达、横屏两栏互不重叠、大屏上下留白均衡；网易云 11 项和 B站 12 项工具均保留 44px 区域；队列弹出不被工具栏裁剪；切歌/播放、主题色开关状态、UI 深浅翻转、平板歌词视图与横竖方向切换通过。这些是隔离模拟数据的浏览器组件证据，不代表原生系统栏、联网播放或真机后台音频验收。

TypeScript/Vite 生产构建、双端网页资源同步、Android Debug APK 和 HarmonyOS Debug HAP 构建通过。测试包位于 `release/music-adaptive-20261023/`：`ZViewer-Android-2.1.10-music-adaptive-debug.apk`（78,383,029 字节）与 `ZViewer-HarmonyOS-2.1.10-music-adaptive-debug-unsigned.hap`（14,463,491 字节），最终包各计算一次 SHA256 并保存同目录摘要。保持 2.1.10 / 220；Android 为独立 `.debug` 包，鸿蒙为未签名包。未安装设备，未构建 iOS。

### 2026-10-23 一起听沉浸播放器与自适应布局

本轮最终 TypeScript/Vite、网页资源同步、Android Debug APK 与 HarmonyOS Debug HAP 构建通过。安装包位于 `release/music-immersive-20261023/`：`ZViewer-Android-2.1.10-music-ui-debug.apk`（79,615,712 字节）和 `ZViewer-HarmonyOS-2.1.10-music-ui-debug-unsigned.hap`（14,461,623 字节）。版本保持 2.1.10 / 220；Android 为独立 `.debug` 应用，鸿蒙包未签名；最终包各计算一次 SHA256，记录在同目录 `SHA256SUMS.txt`。未安装设备。

完整播放器展开后，移动端覆盖整个视口并隐藏房间顶栏；Android/HarmonyOS 通过 `useMusicOverlayImmersive` 申请系统栏沉浸显示，收起动画结束或组件卸载时恢复。该显示租约与一起看的显示队列共用代次，旧清理不能覆盖新播放器的全屏状态；不旋转或解锁用户当前方向。右上收起按钮固定 44px 并避让安全区，系统返回在离房确认前先收起播放器。

竖屏采用方形封面、歌曲信息、细进度条、主播放控制、音量和辅助工具的布局；播放卡按内容收缩，封面先让出控制区高度，极小屏可在卡内滚动。主控制行按“播放模式 / 上一首 / 播放暂停 / 下一首 / 队列”排列，实心图标与主题色中央按钮配合；模式仍限房主。红心与评论移到歌名旁；歌词/评论视图由工具栏接回入口，避免功能丢失或重复。长歌名仅在溢出时无缝循环，字体加载后的宽度变化会重新测量。无封面歌曲也能从小播放器打开完整播放器。未增加下载、分享、音质等功能。

收起态使用紧凑悬浮播放条：方形封面、溢出循环歌名、播放/暂停和列表；移除收起态的切歌按键，改由歌名/歌词文字区域左右滑动切歌（左滑下一首、右滑上一首）。`useMusicTrackSwipe` 复用原权限回调，过滤轻点、纵向/斜向滑动、长时间拖动、取消和非主指针；支持方向键等价操作。桌面宽屏维持原有控制。播放条同时避让原生底部与横屏侧边安全区。5 项手势回归通过；浏览器合成触摸实测左右滑动各切一次、纵向不切歌，播放与列表点击通过，320/393/667px 三种宽度均无横向溢出。


组件回归覆盖 393×852、393×700、320×568、320×480、667×375 与 16/22/24px 字号，包含 26px 顶部和 28px 底部安全区、横/方/竖封面及无封面；无横向溢出，主按钮/音量/辅助入口可达。实点切歌、播放暂停、模式切换、队列和评论入口；长歌名循环动画已确认。模拟原生桥展开/收起调用依次为 true/false，8 项显示租约行为测试通过；这些是浏览器与代码证据，系统栏和锁屏后台音频仍待真机验收。


### 2026-10-23 手机反馈修复

验证完成：一起听覆盖 393×852、393×700、320×568 及两组矮横屏；320px/22px 字号的 11 个工具按钮均在 28px 安全区上方，实点播放/暂停和队列成功；320×480 大字体下卡内滚动可达音量。19 项音轨/解析回退/生命周期回归通过，命令为 `node --experimental-strip-types --experimental-vm-modules --test scripts/music-background-audio.test.mjs`。TypeScript/Vite、双端资源同步、Android Debug APK 和 HarmonyOS Debug HAP 构建通过，测试包在 `release/ui-fixes-20261023/`；Android 为 `.debug` 应用，HarmonyOS 未签名，各最终包仅计算一次 SHA256。维持 2.1.10 / 220，未安装、未发布；无连接设备，后台/锁屏续播仍待真机验收。

- 分集卡选中前后保留相同文字空间；网格无封面卡两侧等宽预留勾选位置，有封面卡的勾选留在封面上。`Select` 内容宽度改为测量不参与 flex-grow 的文字，并为所有项保留相同勾选宽度，避免 RAF 定位时不断扩大菜单；长来源名受视口约束。
- `PlayerControlBar` 按实际横竖屏方向切换：横屏直接显示倍速、发送弹幕、同步、重载和隐藏控制栏，倍速通过 portal 向上展开，窄横屏可换行；竖屏保持原控制栏布局。选中及展开状态使用主题色，横屏倍速选项至少 40px。
- 一起听完整播放器让封面先为控制区和底部工具栏让出高度，进度、播放三键、音量保留 12–18px 间距；极端大字体/矮窗口可在卡内滚动，工具栏单独保留高度与原生安全区。
- B站音频解析优先独立 DASH 音轨，不再把无音轨的 DASH 视频流交给 `<audio>`；`audioOnly` 仅在确有音轨时跳过无关的视频编码检查，普通一起看调用保持原检查。旧服务端仅返回音视频合一 MP4 时仍兼容，其后台行为须按系统实测。

回归记录：使用真实共享组件的本机模拟数据，确认选集选中前后文字居中、短来源菜单连续测量宽度稳定、长来源在 320px/22px 字号下不越界；横屏 852×393、667×375、568×320 及竖屏 393×852、768×1024 的控制按钮在视口内，验证向上选速到 1.5x、同步与重载回调。浏览器组件与音轨解析回归不能代替手机锁屏/退后台播放验收；本次 adb/hdc 检查均无设备。

Android 后台路径：`useAppVisibility` 使用 `App.appStateChange` 区分应用后台与保持活动的 PlaybackWebView；后台只暂停静音 MV 和画面校正，主音频、媒体会话与原前台播放服务继续工作，返回前台恢复画面并对齐主音频。没有修改 Android 原生服务注册或房间播放权限。

2026-10-23 一起听视觉统一：`modules/music/music-ui.css` 仅作用于 `.music-app-shell` 内的显式组件类，导航改主题胶囊，搜索/账户入口、首页推荐卡、歌曲行、登录卡、底部播放条和侧坞统一圆角与描边；完整播放器更新封面、歌词外框及工具栏，去除方块/括号装饰。顶部导航、底部播放键和侧边工具位置保持原结构，轮播下一张保留在右下角。286 个 JSX 事件及回调经 AST 对比保持一致；store、音频引擎、房间同步、播放权限、队列与背景偏好均不改。

本次验证：TypeScript/Vite 生产构建、双端网页资源同步、Android Debug APK 与 HarmonyOS Debug HAP 编译通过。真实共享组件使用本机模拟数据检查，选集覆盖 320/393/768px、深浅主题和 100%/130% 根字号共 12 组，均无横向溢出且触摸高度不小于 44px；393px 默认三列、320px 默认两列，极窄大字可降为一列。另检查有封面、无封面、图片最终失败收起、列表/网格切换及全选 45 集确认回调。一起听首页/底栏覆盖三个宽度与深浅主题共 6 组，另打开队列、完整播放器并检查按钮可达。上述为浏览器组件与编译证据，不是联网播放或真机验收；当时 adb/hdc 无设备连接。安装包位于忽略目录 `release/ui-refresh-20261023/`：Android 为独立 `.debug` 包，鸿蒙为未签名 HAP；维持版本 2.1.10 / 220，未发布 GitHub Release。

音乐协议区分服务器权威时钟、房主存活和本机播放意图。`music:sync-heartbeat` 的 position 已由服务器外推，客户端不能重复加上旧 updatedAt 的同一段时间；0 秒有效。迟到 get-state、切曲、切服和旧连接 ACK 不能覆盖新媒体。队列写入权限与播放控制权限独立，失败不先切歌；服务器确认排序后才更新权威片单。

小播放器和完整播放器的队列弹层只有一个所有者；旧关闭回调不能关闭另一所有者的新弹层。界面主题切换、队列展开和全屏不可重建主音频/视频。房间评论、歌曲评论、B站原视频评论分别绑定自身媒体与会话。

语音走 LiveKit 的 `/api/voice/token` 与实际 publisher/subscriber PC/ICE。SDK joined 和 token 成功不代表音频已通；加入、重连、PC 替换后开启约 10 秒媒体窗口，等待麦克风授权不计入。每轮提示一次，恢复后清除；诊断不可用时显示待确认，不主动断开。显示实际 selected candidate pair 的 UDP/TCP，不在客户端硬编码 TURN 端口或修改 NAS 网络。用户闭麦、管理员禁言、收听音量和麦克风增益分开维护，离房释放资源。


## 手机屏幕共享与观看

### 共享会话、画质和旋转

`src/upstream/modules/screen-sharing/` 维护房间信令，`src/platform/screenShare.ts` 分派 Android 与 HarmonyOS。每次采集带独立 sessionId；早到 ICE 有界缓存，旧 offer/answer、方向事件和停止回调不得改变新会话。拒绝权限、取消、系统停止、切房、离房和断网都必须释放采集、轨道、PeerConnection、音频图和后台任务。

共享画质通过 `screenShareQuality.ts` 选择，宽高是上限且不放大。`screenShareFrameMeter.ts` 记录实际帧与实际尺寸；配置帧率、track.getSettings().frameRate 与实测帧率必须分开。旋转继续使用同一采集和发送轨道，不重新授权、不重建 PeerConnection；物理屏幕比例改变后按实际内容裁去系统采集画布补边，保留视频/应用自身黑边。

系统音频与麦克风分别开关，房间语音和屏幕共享通过 `microphoneCapture.ts`、`roomMicrophoneCoordination.ts` 协调；管理员禁言不能被共享入口绕过。暂停时关闭发送音视频，恢复沿用当前选择。无系统音轨时提示停止后重新授权，不假造支持。


### Android采集与观看

`ScreenSharePlugin.java`、`ScreenShareService.java`、`ScreenShareAudioCapture.java` 负责MediaProjection、前台服务和系统/麦克风音频，`AudioRoutingPlugin.java` 与房间语音协调；仅在显式系统授权后采集。`MediaProjection.Callback.onStop` 与应用主动停止都需清掉虚拟屏幕、编码资源、音频录制和通知。观看端保留Activity系统PiP与应用内兜底；测试时按Home后仍需实际画面持续推进，进入事件本身不足以通过。

Android共享旋转依据真实捕获方向更新发送尺寸，帧率、内容比例和系统/麦克风切换分别验收。后台共享、蓝牙与系统中断需要实体设备验证；旧模拟器或合成回环结果不可外推。


## 历史验证与待验边界

| 范围 | 已有记录 | 边界或后续动作 |
| --- | --- | --- |
| 2.1.10 内网连接 | 249 项适配、4 项媒体及 Go core/mobile 历史通过；最终220 Debug 双端通过真实本地 HTTP、自签名HTTPS登录、Socket握手与实际进房，Android房主/HarmonyOS观众同房。 | 属于 WebView/ArkWeb 模拟器结果；未覆盖所有实体手机或 HarmonyOS API23 真机。 |
| HTTP 登录补测 | 用户提供的 LAN 目标上，两端自动/完整HTTP、证书开关与账号/游客组合共10/10通过。 | LAN 地址、账号和隔离服务数据不写入维护文档。证书异常不得以普通网络失败为由静默降级。 |
| 2.1.9 播放设置 | 240 项适配、4 项媒体、6 项vendor及Go历史通过；320/393/768px、100%/130%字体、主题及两类字体共24组组件几何验证。 | 浏览器几何结果独立于原生宿主和真机。历史误填4.1.9/419的播放证据不改称219重测。 |
| 220 正式 APK | 76,761,865字节；历史apksigner v2、aapt 2.1.10/220与33个网页资源一致性通过。 | 本次未重建或重算安装包SHA。 |
| 220 正式 HAP | 14,303,171字节；历史verify-app、2.1.10/220、debug=false与31个网页资源一致性通过。 | Debug运行、Release静态检查与用户真机反馈分别记载。 |
| 屏幕共享旋转 | HarmonyOS API26实体手机同一会话五轮横竖切换，592×1280 / 1260×582持续解码；签名214交付后用户反馈“验收通过”。 | 开发时临时模块加载与最终签名HAP证据分开；不能外推API23、后台、蓝牙或所有设备。 |
| HDR/杜比 | 已透传HDR/codec元数据并做真实设备能力三态预检。 | 手动HDR、音乐背景HDR与真实显示验收继续后置，旧执行项B01未全部关闭；desktopManaged类型项B02未实施。 |
| 新服务端main | 2026-10-23已同步源码。 | 本次不自动宣告对齐，不修改NAS部署；后续按实际REST/Socket差异单独评估。 |

回归时至少覆盖：账号/游客、自动/完整URL与路径前缀、审批/进退房、房主/观众、短链/分P/PGC、媒体库HLS密钥与Range、MKV/字幕、两种片级策略四组合、暂停/1.5倍速保留、跨源清理、音乐队列/失败恢复、语音权限、共享停止/旋转/后台与主题安全区。截图、HTTP200、签令连接成功和单次起播不能替代持续帧推进及真实听音。

历史细节可在Git中查询清理前提交 `fdf6bb664348268116f5f8e2b0e74d371b2b579b` 的原始文档和测试；本次整合后不再依赖已移走的 `.ui-validation/`、`docs/evidence/` 或测试夹具。历史通过数只记录当时范围，当前维护与验证状态以文首为准。


## 故障定位

| 现象 | 优先核对 |
| --- | --- |
| 网页已修复但 APK 仍旧 | `npm run android:sync` 是否重建并复制最新 `dist`；包内资源摘要是否与输出一致。 |
| B站能解析却黑屏/无声 | 实际选中的视频/音频轨道、CDN Range、WebView 解码器和原生代理请求；区分 WBI/权限、CDN 和编解码失败。 |
| 观众反复换源或跳回旧进度 | current-movie 与片单到达顺序、movieId/CID、请求代次、主动 seek 抑制及旧心跳。 |
| 自签服务器 API 可用但媒体/Socket 失败 | selected origin、原生私有通道、Range/WS Upgrade、路径前缀与撤销后的连接清理。 |
| 后台系统控件失效 | `SystemMediaSessionPlugin`、`PlaybackService`、媒体 sessionId、权限与前后台生命周期；构建通过不等于锁屏实测。 |
| 浅色弹窗文字或模糊异常 | 根 CSS 变量、Portal 边界、播放器黑色画布和内部面板叠加的 blur/文字阴影。 |

## 构建、发布与清理

工具链按仓库锁定版本准备：Node24、JDK21、Android SDK36/NDK r30、Go模块要求见 `native/bilicore/go.mod`；配置本机ANDROID_HOME、ANDROID_NDK_HOME与JAVA_HOME。签名只通过环境变量提供。

```powershell
npm ci
npm run typecheck
npm run android:sync
Set-Location ZV-Android
.\gradlew.bat assembleDebug
```

Gradle的 `buildBilibiliCore` 调用 `scripts/build-bilicore.mjs` 生成ARM64 AAR。改Go后重建AAR，再同步网页，再构建APK；不能复用旧AAR冒充修复进入包体。Debug包名带 `.debug`，可与正式包并存。正式签名由 `ZVIEWER_KEYSTORE`、`ZVIEWER_STORE_PASSWORD`、`ZVIEWER_KEY_ALIAS`、`ZVIEWER_KEY_PASSWORD` 提供，禁止写进源码或日志。

检查版本、签名、最低系统与网页资源；每个最终安装包仅构建后计算一次SHA，发布复用保存摘要。完成可交付版本后在指定客户端仓库本地commit。GitHub Release标题为 `ZViewer-Client V版本号`，发行说明保留 Features、Bug Fixes、Breaking Changes、Performance Improvements、Documentation & Dependencies及完整变更链接；未特别安排时发布Android/HarmonyOS，源码从main获取，不另打源码包。当前Android/HarmonyOS为2.3.5 / 235；iOS保留2.1.10 / build31及其原发行附件，完整源码见main。

维护回归脚本及其依赖夹具继续保留，日常运行 `npm run typecheck`、相关 `test:*` 和按需的 `npm run build`。一次性预览、散落日志和可重建缓存可移入回收站；先验证仓库边界、重解析点与回收站容量，再核对实际可恢复的数据。保留构建工具、依赖、Go AAR、签名源材料、正式 `release/` 与iOS的 `release-assets/`。`dist/`、平台build、Gradle/Hvigor/Vite缓存可重新生成；同步到宿主的网页资源由同步脚本维护，不能手改。


## 本次整理与后续记录

2026-11-03：回收19份阶段文档、一次性UI验证目录、2份未引用OBS预览夹具、7个构建输出/缓存目录及12份散落日志/截图，共约567MiB，已核对回收站记录及数据。三端指南保留；维护回归161项、TypeScript和指南/项目入口链接检查通过。旧本地分支、stash及macOS同步引用先保留为本地 `archive/*` tag，再清理旧引用；本地仅保留main、无stash。正式包、依赖、签名和有效测试保留，或构建新包。

2026-10-23仅做上游源码同步、客户端测试/缓存清理、文档整合及命令入口维护。未构建APK/HAP/IPA，未启动或修改NAS服务。清理前的版本/测试历史可通过Git查询；后续功能修复同时维护Android和HarmonyOS两份文档，具体设备型号、OS、角色、网络、版本与未通过项必须据实填写。

清理复核：2026-10-23的95项清理中，94项已确认在回收站；`.ui-validation/` 约3.88GiB超过E盘回收站1GiB限额，Windows未将其保留在回收站，目录已直接清除，未满足该项目的可回收要求。该目录为历史测试产物，正式release、已安装依赖和签名源材料保留。今后先查容量再回收，不能只凭API的SendToRecycleBin参数判定已回收。

本次整理后检查：共享前端TypeScript与Vite生产构建、Go `go build ./...`、iOS VLC持久补丁检查/ESLint/TypeScript及12个共享Go来源核验均通过。文档链接按保留文档与项目入口复核；这些结果不包含已移走的历史测试，也不新增APK/HAP/IPA或设备验收。

## 本轮清理与验证（2026-11-16）

- 已将 350 项目录/文件（内含 10,894 个文件，约 9.844 GiB）移入 Windows 回收站；逐项核对原路径、回收站元数据、有效载荷、文件数与字节数，均可恢复。这是工作区整理，不表示磁盘空间已释放。
- 包括旧 UI/服务端诊断产物、下载中间目录、临时测试数据库、旧测试模拟器、构建输出、散落日志和 6 份阶段文档。正式发行包、iOS 交接/历史同步材料、Go/OBS 工具、依赖、签名源材料及维护测试保留；跳过目录链接及其目标。
- E 盘回收站原限额 1 GiB，现调至 16 GiB，以容纳本轮约 9.84 GiB 及已有回收内容；没有清空回收站。清理清单与恢复映射存于本地 `.git/maintenance-20261116/`，不进入发布源码。
- `docs/` 仅保留 Android、HarmonyOS、iOS 三份维护指南。6 份阶段文档的链接固定到清理前提交 `83cf464b8a3badd1bfe3c5876714fa3f0c1478dc`，可从 Git 恢复；本轮检查 35 个本地 Markdown 链接和 18 个不同的历史 Git 目标通过。
- TypeScript 检查与维护回归 172/172 通过；Android ARM64 签名构建、ABI/版本/签名及 Web 资源一致性检查通过。iOS Go 基线检查失败已在文首明确登记，不计为通过；没有实体设备验收。
- 本轮未启用 R8、未替换字体/模型、未实施跨 iOS 业务抽取，也未发布 GitHub Release。共享改造与进一步减重是经过源码和包内容审计的后续建议。

## 2027-01-01 全局字体与图标风格审计

- 共享字体基础设施集中在 `src/font.css`，通过 `--zv-font-family` 为启动页、全局根节点、Miuix 令牌、上游 Material 变量和投屏诊断统一使用 `HarmonyOS Sans SC`。Android 继续使用 `public/fonts/harmonyos-sans.css` 内置字体，HarmonyOS 继续使用系统提供的同名字体。
- 弹幕默认字体改为单一的 `HarmonyOS Sans SC`，旧存档中的旧默认字体仍按迁移规则切换，用户主动选择的字体保持原值。字幕默认回到共享 `--md-sys-font-family`，避免播放器局部重新继承设备字体。
- Miuix 图标统一复用 `ICON_VIEWBOX`、共享尺寸和几何策略。Lucide 图标统一线宽、线帽、线连接和溢出规则。一起看控制栏的弹幕图标移除文字节点，改用共享字幕矢量路径；聊天弹幕按钮继续由共享 CSS 绘制矢量图形。
- 本轮只做字体、图标和测试契约调整，没有改动音乐、房间协议、播放器控制行为或音量状态逻辑。未推送远程，也未进行 Android/HarmonyOS 真机视觉验收。

### 本轮验证

- `npm run typecheck`：通过。
- `npm run build`：通过。仍有上游 dash.js CommonJS、chunk 体积和 playsvideo 动态导入提示，未阻断构建。
- `node --test scripts/font-icon-audit.test.mjs scripts/miuix-round7-ui.test.mjs`：6/6 通过。
- `npm run test:maintenance`：309/309 通过。
## 历史版本记录

<details>
<summary>展开历次版本、功能和验收记录（按当时状态保留）</summary>

## 2.5.0 / 250 服务端、CLI 与角色对齐（2026-11-16）

本节替代 2.4.0 中直播“浏览器直链失败自动转中转”的旧语义。服务端固定到 `ec0ac1530b6790e85b17936efc31d266bb6c2997`，与旧基线相差 57 个提交；文件映射及验证结果见 [本次交付记录](https://github.com/Zero-wyc/ZViewerAPP/blob/83cf464b8a3badd1bfe3c5876714fa3f0c1478dc/docs/server-alignment-2026-11-16.md)。

- 内置解析器继续使用 `native/bilicore` Go 源码生成 Android ARM64 / x86_64 AAR，重新编译后随 APK 分发。新版 CLI 对齐应以源码合同为准，保留移动输入、画质 / 编码能力选择、取消、已授权 CDN 白名单和 Keystore Cookie 保护，不移入桌面自动注册、启动器和配置页。
- B站点播新增房主身份与本机账号两种解析来源。房主身份通过服务端 `cliHost` / `movieId` 与 `skipCdnCheck` 解析，内置 CLI 负责媒体转发；管理员许可、房主绑定状态和房间准入由服务端判定，错误码必须保留。`cliOnly` 仍强制本机账号，不能用房主资格代替成员授权。
- 直播的本地线路由各端内置 CLI 加 Referer / Origin 拉流，服务器中转与本机转发按新版合同处理；`isLive` / `liveDirect` 随状态同步并影响重挂载，直播不进入点播缓存与 seek / 倍速策略。FLV 追帧使用实际缓冲位置实现，切源和销毁清理计时器。
- `modules/live2d` 与 `MobileRoom` 接入角色、模型库、表情 / 动作 / 戳一戳和房间策略。`live2dEnabled` 关闭时不加载渲染器；位置与大小是本机偏好。手机通过触摸入口打开设置，弹窗保留原生返回、视口适配和全屏容器。
- Cubism Core、MediaPipe WASM 与人脸任务模型随包分发；`scripts/prepare-live2d-face.mjs` 在 predev / prebuild 复制固定依赖的运行时，生成目录不入源码。服务器模型 JSON / 纹理 / 缩略图经过所选服务器连接通道；不得广播带私密 loopback capability 的地址。
- 语音口型复用 Piik 当前麦克风 Analyser，静音和退出即撤回读数；摄像头动捕由用户主动启用，画面只在本机处理，上传仅含姿态数值。关闭角色、退房和换服清理采集与监听。Android 继续使用现有 CAMERA 声明与宿主权限流程。
- AniSubs 默认使用服务端全站聚合接口，同名结果合并并保留站点来源、分集入口；CMS / Kazumi 解析与服务端系统出口代理修复由最新服务端生效。

最终网页资源使用同一生产构建同步 Android / HarmonyOS；正式包各在构建时计算一次 SHA256，发布复用记录。签名、包内资源、自动回归和设备边界在交付记录中单独登记，不继承旧版实体手机验收结论。

### 2.5.0 构建与验证结果

- 正式 APK：`release/client-v2.5.0/ZViewer-Client-2.5.0-android.apk`，83,767,120 字节；SHA256 `2eb5c061ca73fcc9d6682d8e6bfc726ca24fb7f5a123fbfbf9cb7593bd9cd702`。
- `apksigner verify --verbose --print-certs` 通过，APK Signature Scheme v2 为 `true`；证书 SHA-256 `51b892a049a1650a03dc0a3baf9406db85b9fb91267851f15ee697df2d2ccc9b`，与上一正式包一致。版本为 `2.5.0 / 250`，应用 ID 为 `com.zviewer.mobile`。
- APK 内 `assets/public/` 逐项匹配最终网页输出 61 个文件；包体和源码审计未发现账号、密码、私钥或 `AGENTS.md`。本次回归共 550 项通过：Piik 60、维护 172、对齐 102、B站 79、工具栏 8、直播 11、上游角色 / 聚合 118；TypeScript、Vite、双端网页同步、原生 Go 与 HarmonyOS 编译均通过。
- 本轮未连接实体 Android 设备；上述结果不替代通知栏、后台播放、摄像头、直播 CDN 和长时间弱网的真机验收。iOS 未构建，NAS 未部署。

## 2.4.0 / 240 直播与服务端增量对齐（2026-11-12）

服务端合同固定到 main `ebddfb990552b2971bbdd37b53747ce5728db9da`（从 `130ca3fb` 快进 18 个提交），文件级映射和范围见 [适配与验收记录](https://github.com/Zero-wyc/ZViewerAPP/blob/83cf464b8a3badd1bfe3c5876714fa3f0c1478dc/docs/server-alignment-2026-11-12.md)。本版发布 Android / HarmonyOS，iOS 不参与；共享和语音继续要求 Piik v24。

- `bilibili/live.ts` 识别标准、blanc、h5、blackboard 直播间链接并生成规范链接；`bilibiliApi.ts` 通过既有 apiFetch 调用 `/api/stream/resolve-bilibili-live`，携带 qn / movieId，处理 15 秒超时与父级取消。无效主机、非 HTTP(S) 和含凭据链接不会被当作直播间。
- `MoviePushPanel.tsx` 支持直播清晰度、封面和未开播添加；公共添加封装保留 serverProxy，新增直播默认中转，不写入 CLI/DASH 点播偏好。`MovieListPanel.tsx` 使用直播接口返回的画质，绕过原生点播选择器及点播 VIP 筛选；观众跟随房主直播画质。
- `BilibiliLiveSettings.tsx` 用图标与加粗中文按钮提供“优先直连 / 服务器中转”。房主保存、刷新影片并确认目标路线后，才重载当前直播；REST 与推送先后均可，换房、换服务器或会话过期不执行旧回调，观众不可修改。
- `movie-source-resolver.ts` 每次重新获取直播签名地址，绕过点播缓存、旧 URL 恢复和本机点播代理。`isLive / liveDirect` 贯穿状态合并、广播与播放器来源标识；同 URL 改路线也重挂载。FLV / HLS 保留移动端传输映射、取消和清理；FLV 直连持续失败后有界切换代理，不形成直连 / 代理循环。
- `useWatchTogether`、`useVideoSource`、`useViewerStateSync`、视频事件和心跳跳过直播进度 / 倍速校正；进入直播归一到 1 倍。控制栏隐藏时轴、倍速和手动同步，手势、键盘、审批与系统媒体入口阻止直播 seek，保留播放 / 暂停、亮度、音量和全屏。`WatchTogetherCore` 内嵌字幕在 canplay 后 800ms 探测，8 秒兜底，切源清理计时器和监听；`Dropdown` 修复向上展开定位。

Android 的 Capacitor / Go 原生传输仍负责连接映射与授权；直播不调用点播解析、原生画质策略或点播故障恢复。APK 的 Go 库包含 ARM64 和 x86_64，系统最低 Android 7.0 / API 24。

构建：`npm run android:sync` 后在 `ZV-Android` 执行 `gradlew.bat assembleRelease`。签名凭据从本机私有环境提供，Go 构建沿用 Go 1.26.8。 安装包在 `release/client-v2.4.0/`，最终包仅在构建时计算一次 SHA256，发布复用记录。发行说明为 [client-2.4.0.md](https://github.com/Zero-wyc/ZViewerAPP/blob/83cf464b8a3badd1bfe3c5876714fa3f0c1478dc/docs/releases/client-2.4.0.md)。每次完成版本构建后在指定客户端仓库本地提交。

验证：`npm run test:alignment` 101、`test:bilibili` 77、`test:maintenance` 172、`test:piik` 60、`test:music:toolbar` 8、`test:live` 7，共 425 项；TypeScript、生产前端和双端签名构建通过。服务端 B站 / API / mediaapi / Emby / Jellyfin / FTP / WebDAV / proxy / NMS Go 测试及独立后端构建通过。隔离本地真实服务验证 HTTP 登录、Socket 建房、直播添加、两种线路回读、401 鉴权和 400 参数 / 影片归属校验；真实直播间接口验证 liveStatus=0 时无流地址。

浏览器以实际添加面板、直播线路、控制栏和 API 传输配合模拟接口，验证开播 / 未开播添加的真实请求、推送先后两种时序、观众禁用和 320 / 393 / 760 / 852 宽 DOM 无溢出。鸿蒙模拟器完成签名 HAP 安装、启动、2.4.0 / 240 回读及 ArkWeb / 原生桥接加载。双端签名延续与包内网页资源逐项比对通过；源码及包内私有文件审计无命中。当前 ADB 仅离线模拟器，HDC 为模拟器；这些证据不等于实体手机、真实开播 CDN、声音、后台或长时弱网验收。NAS 未连接或部署。

排障：404 先核对服务端是否包含直播解析端点；401 / 403 检查登录和房间准入；“未开播”允许先添加，开播后重载重新取流。直连失败可切服务器中转；清晰度和可用流受房主服务端 B站账号及上游状态约束，不能用本机点播登录代替服务端 Cookie。Jellyfin、挂载首播和 OBS 序列头修复位于服务端，客户端 REST 路径保持兼容。

## 2.3.9 / 239 Piik P1 与正式发行（2026-11-07）

本节取代下节历史构建状态中的 P1 待办。用户已确认 2.3.8 核心适配的真机与移动网验收通过；本次 2.3.9 在该基线上补全画质与恢复控制，源码和 Android / HarmonyOS 签名包一并发布。共享和语音仅支持 v5.2.1 的 Piik v24，旧服务端不回退。iOS 未修改或构建。

- `src/mobile/screenShareSession.ts` 每两秒按 connectionId 采样，复用 `ShareHealthMonitor`。连续两个有效窗口确认编码不足才自动降一档，每次采集最多一次；先降高帧率到 30，再降分辨率。暂停、重连、手动更新和换流清观察基线，不补降档额度；静止画面、数据缺失、单纯 bandwidth 受限不误降档。没有采集帧计数时只接受明确 CPU 证据；失败不循环重试，原因在界面保留。
- `MobileScreenShareHost.tsx` 允许输入整数 FPS。Android 上限取当前显示刷新率与 90 fps 的较小值，最低 1；编码实际能力和当前内容由回读及实测确认，不宣称支持网页 240 fps 或任意 4K 高刷。手动和自动更新共用队列，界面等待实际接受结果。
- `ScreenSharePlugin.java` 原生工作线程更新采集与全部出边，getParameters 回读帧率、码率上限、缩放、启用状态和退化策略。拒绝或覆盖关键参数时恢复原配置；恢复失败结束捕获，避免半更新却显示成功。新连接应答后重应用当前参数，暂停时通过保留的 sender 更新。原生采集 API 没有配置 FPS 回读，明确显示未知，不能把请求目标冒充采集实测。
- `ScreenShareDiagnostics.tsx` 提供可折叠的房主和观众诊断：逐连接方向、状态、尺寸、codec、区间 FPS / Mbps、RTT、丢包和编码耗时。房主累加真实发送带宽，接收兼转发时汇总优先入边，避免同一流重复计数；没有远端 RTCP 时不伪报零丢包。不输出票据、Cookie、地址或 SDP。
- `piik-share/session.ts` 在宽限期重连保留仍有效的观众媒体边，按 authenticated 的 routeAssignment 对齐；缺失/失效边主动报告重选路，修复“信令恢复但画面不回”。观众协商等待 20 秒、持续 disconnected 等待 12 秒后失败上报；当前会话累计三次媒体失败后停止并提示手动重连。WS 保留最多 30 次预算。统计请求四秒超时、串行轮询，并丢弃关闭/过期会话的结果。

验证：416 项客户端回归（Piik 60、维护 171、对齐 100、B站 77、工具栏 8）、TypeScript / Vite、Go `test ./mobile` / `vet ./mobile` 通过。隔离本地 v5.2.1 服务端和真实 PC，使用 HarmonyOS 实际 JS port 加合成显示流验证 45→24 FPS 参数回读、拒绝后恢复 24、暂停摘轨、暂停中改 15 后恢复出帧；观众连续三次 WS 断线后原媒体边保持且帧数增加。320 / 393 / 760 宽容器 DOM 检查无横向溢出；不是设备截图或真实系统捕获验收。

双端 2.3.9 / 239 签名构建、版本、签名连续性及包内网页资源检查通过；最终包只在构建时计算一次 SHA256，发布复用记录。安装包位于 `release/client-v2.3.9/`，发行说明在 `docs/releases/client-2.3.9.md`。用户的既有真机/移动网结论仅归属于 2.3.8；本次新增 P1 的实体设备长时弱网与高负载性能未另行实测，不扩大验收结论。NAS 未部署。

## 2.3.8 / 238 Piik 适配（2026-11-07，本地构建）

按 [执行文档](https://github.com/Zero-wyc/ZViewerAPP/blob/83cf464b8a3badd1bfe3c5876714fa3f0c1478dc/docs/server-5.2.1-screen-share-adaptation-2026-11-07.md) 实施，服务端合同固定为本地 `130ca3fb` / v5.2.1。用户明确选择不支持旧服务端：2.3.8 的共享和语音只使用 `piik-v24`，不再调用 LiveKit token/install/mute/kick 接口，`livekit-client` 已移除。一起看、一起听和 OBS 的原有分支继续保留。版本号为 2.3.8 / 238，安装包在 `release/client-v2.3.8/`，

### 合同与源码

- `src/upstream/modules/piik-signal/credentials.ts`：入房后 POST `/api/share/piik/session` 或 `/api/voice/piik/session`；验证 protocol、角色、映射房间码、凭证、ICE 和 signalPath。从逻辑服务器地址保留前缀、端口与 IPv6，再映射一次原生通道。只有已确认的“房主未开始共享 / 未进入语音”409 可以等待重试；403、503、未知协议均明确拒绝。
- `piik-signal/client.ts` / `link.ts`：裸 WS，一次 JSON 编码，认证/连接超时、最多 30 次有界退避；每次重连重新领取凭证。连接按逻辑/物理服务器、认证代次、ZViewer 房间和房间生命周期隔离。共享与语音引用计数复用，释放订阅者不遗留回调；关房、离房、换服、换号和 SESSION_REPLACED 会终止旧连接。
- `src/mobile/screenShareSession.ts`：提前完成房主认证，再由用户点击直接进入 MediaProjection 授权。采集成功后发送新 shareGeneration 的 `start-sharing`，等待 `sharing-started` 才显示正在共享。普通停止只发送 `stop-sharing`，不 DELETE 房间；重连会重建路由边和开播代际。
- `ScreenSharePlugin.java`：PC 以 connectionId 管理，并校验 sessionId、remotePeerId、revision 和当前 PC 实例。每次新边使用最新认证 ICE，原生帧不经过 JS。最多 3 条本机出边是复制预算，不是房间观众上限。暂停时摘除每条出边的音视频 sender，恢复挂回当前轨；保留系统采集、前台服务、旋转和现有混音。
- `piik-share/session.ts` / `endpoint.ts` / `usePiikShareViewer.ts`：按 route-update 接收、结算、转发和换父，预留媒体槽位，首轨晚到时使用 replaceTrack；忽略过时路由与旧 PC 回调。观众保守声明 1 条转发容量，房间协议上限 20 位；实际成员数来自房间快照，房主直连数单独展示。播放器、小窗、横竖屏、亮度与本机音量手势保留，退出旧 DataChannel/P2P 信令。
- `piik-voice/usePiikVoice.ts` / `endpoint.ts`：复用相同 WS，按 publication 的收发授权协商；应答方在 answer 前挂麦克风，单人语音没有边时视为就绪。继续使用 `microphoneCapture` 租约、共享麦克风让出策略、电平、音量、监听及自动播放恢复。远端暂显示短成员标识，不冒充已验证的 ZViewer 用户映射。
- `useVoiceComponent.ts` 读取顶层 available/backend，只接受可用 Piik；SFU、旧 status 和未知结构不启用加入。Piik 尚无房主强制禁言/移出合同，面板隐藏这些操作，本机成员音量仍可调节。

### 原生网络与排障

`native/bilicore/mobile/server_connection.go` 现在对 HTTP、严格 HTTPS 和用户授权的证书例外统一使用单服务器 Cookie jar。严格 HTTPS 的 InsecureSkipVerify 仍为 false；仅显式例外才跳过。REST 的 HttpOnly 站点票据留在原生仓库，Upgrade 按真实远端路径发送，Origin 与目标一致；反代前缀下专门映射 `zv_piik_site` 的 `/signal` Path。换服销毁旧通道；不记录凭证、Cookie、SDP 或能力 token。

共享按钮等待服务端认证是正常状态；403 检查房间准入，409 等待房主，503 检查 Piik 是否启用，PROTOCOL 要核对服务器版本。直连失败不能宣称已回退 SFU/TURN。中间节点离线存在服务端默认 20 秒宽限，换父应按新 connectionId 的帧增量检查，不能跨流比较重置的累计帧数。

### 构建、验证与边界

命令：`npm run test:piik`、`npm run test:maintenance`、`npm run test:alignment`、`npm run test:bilibili`、`npm run test:music:toolbar`；原生连接执行 `cd native/bilicore; go test ./mobile`。`npm run android:sync` 重建前端并同步 Capacitor，Gradle assembleRelease 会重建修改后的 Go AAR；本机 gomobile 生成工具显式选用 Go 1.26.8。正式签名仍通过环境提供，构建后本地提交，不写入源码。

403 项脚本回归（Piik 47、维护 171、对齐 100、B站 77、工具栏 8）、类型检查和生产构建通过。Go 通道实测 HTTP、严格 HTTPS 的未信任拒绝/受信任成功、证书例外、Cookie Path、Upgrade 双向数据及 IPv6；鸿蒙 ETS 同类合同由接口替身验证，含票据前缀/Path、Secure 与 Max-Age 删除优先级。隔离本地新服务端和真实浏览器 PC 验证四观众解码、实际中转、暂停/恢复、约 22 秒换父恢复、双向语音包与非零电平，以及停共享保留语音、退出语音保留画面。浏览器房主使用合成流和原生 port 替身，不能记作 Android MediaProjection 真机验收。浏览器窗口最小化，截图不可用，未计入截图或跨视口视觉验收。

已新增双端 `setVideoOptions` 和结构化 `getConnectionStats`，支持共享中调画质，Android 数值范围 1–90fps、HarmonyOS 1–60fps，现有 UI 仍提供 30/60/90 离散目标。采集实测与请求目标分开，无固定视频码率硬上限。自动降档监控尚未接入手机控制器；逐边统计可视化、完整编码参数回读与覆盖原因、自定义 FPS 输入列入后续 P1。

双端 Release 包签名、版本及宿主网页资源比对通过，沿用既有签名；每个最终包只在对应构建时计算一次 SHA256。ADB/HDC 无在线实体设备，系统授权取消/终止、真实音频路由、H.264/VP8 双向互通、后台、旋转、蜂窝跨网和长时弱网恢复仍待真机。iOS 未修改或构建，NAS 未部署。

## 2.3.7 / 237 正式发行（2026-11-06）

用户授权将下节本地验证版的源码推送到 `Zero-wyc/ZViewerAPP` 的 main，并发布 `client-v2.3.7`，标题为 **ZViewer-Client V2.3.7**。发行包含 Android APK、HarmonyOS HAP 与 `SHA256SUMS.txt`，复用下节最终签名包及构建记录，不重新构建或计算包摘要；GitHub 自动源码归档对应发行标签，不另打 Source Code 附件。

README、更新记录和双端维护文档同步到正式发行状态。下节记录构建验证，本节记录发行结果。354 项客户端回归、Go 全量测试、go vet、加速续期与成员同步验证沿用下节证据；本轮未新增设备验收，iOS 仍为 2.3.6 / build 40，NAS 未部署。

## 2.3.7 / 237 服务端对齐（2026-11-06，本地验证版）

指定服务端目录已同步到 GitHub `upstream/main` 的 `7b504728`，包含 v5.1.8；相对上轮合同基线 `e1ed57c3` 共 31 个提交。主要变化是长会话续期、成员全量快照、B站 CDN/代理请求优化，以及网页端多语言和发布流程调整。语音组件恢复随服务端内嵌，手机沿用现有 status/install 合同即可。

- `lib/authTransport.ts` 的 Socket 握手在原地址保留 access/refresh 凭据，服务端可在原连接内续期。组网通道的握手只携带 access token，访问令牌过期时客户端先经原地址续签，再重连组网 Socket。原有到期通知、有限刷新重连及踢出/关房取消机制保留。令牌仍只发给签发它的原地址。
- `MobileRoom` 在所有房间模式挂载 `useViewerList(roomId)`。加入推送、重连、回前台与每 30 秒的 `get-room-members` 快照同步观众、房管和禁言列表；事件代次与 socket ID 隔离迟到查询。房管/禁言事件不再依赖设置面板打开，任免增加断连与 ACK 超时提示。
- `url-expiry.ts` 展开最多四层代理 URL，严格读取真实 deadline。一起看同时检查视频、音频，在到期前一分钟刷新并保留位置、倍速和暂停意图；重渲染不重置三次续期上限，稳定推进后归还预算。观众不会仅因房主旧 URL 的 deadline 而忽略在线房主的播放状态；原生卡顿恢复、稳定心跳和手动清晰度流程继续使用既有实现。
- 一起听新增 `biliAudioCache.ts` 和 `musicStreamRecovery.ts`：缓存绑定服务器、App 用户和本机 B站会话；提前 15 分钟准备备用地址，到期/出错共用单一恢复流程。优先保留独立音轨，瞬时错误先重载，备用源优先，重复失效后才尝试 MP4 兼容路径。最多三次退避，稳定推进后恢复预算；换曲、换服、离房、断连和迟到解析不能自动复播，恢复期间的本地/审批暂停仍写入真实播放意图。预载先取 metadata，临近结尾再升为 auto。
- 背景视频增加十分钟短缓存并检查音视频 deadline，解析保留 CID。一起看按发送者、内容和十秒窗口消费自己的弹幕回显，避免误吞其他人的同文弹幕。音乐菜单文字跟随玻璃层配色，禁用悬停位移时保留布局居中。移动端队列继续采用既有底部面板。

本轮对齐服务端协议与上述播放/交互行为；网页端中英语言切换未移植，双端保留现有中文移动界面。iOS 仍为 2.3.6 / build 40，本轮未修改或构建。

验证：354 项客户端回归（维护 168、B站 77、工具栏 8、对齐 101，其中新增长会话 23）及 TypeScript/Vite 通过；最新服务端 Go 全量测试、`go vet` 和生产后端构建通过。隔离数据库与真实 Socket.IO 使用客户端实际握手函数，六秒 access TTL 连续两轮到期保持连接，验证准入拒绝、成员查询、房管任免和重连身份。真实客户端页面在一起听模式、未开设置面板时同步房管，并在清空测试页面成员状态后由定时快照修复，期间断连次数为零。默认视口 DOM/样式检查验证菜单玻璃文字和悬停居中；Ego 窗口最小化，未取得截图，跨视口模拟结果未计入验收。

Android / HarmonyOS 2.3.7 / 237 最终签名安装包位于 `release/client-v2.3.7/`，双端构建、版本与签名校验通过，每个最终包仅在构建时计算一次 SHA256。Android 沿用 `com.zviewer.mobile`、API 24 / target 36、ARM64 / x86_64 及既有发布签名，原生连接和音频桥未改写。NAS 未部署。ADB/HDC 无在线设备，未新增实体设备播放、长时间后台或双实体设备同步验收。

## 2.3.6 / 236 IPv6 服务器连接（2026-11-03）

输入格式使用 `https://[2001:db8::10]:3333/edge`，IPv6 字面量必须保留方括号。`src/mobile/serverUrl.ts` 负责规范化与显式 HTTPS 选择，`src/platform/connectionTransport.ts` 负责当前服务端的 API、媒体与 WS 地址映射；`useSocket.ts` 通过 `URL.origin` 与独立 path 保留端口、服务前缀及 Socket.IO 参数。媒体 token 仍只附加到同源 API，逻辑地址回写仍剥离会话私有通道。

Android `ServerConnectionPlugin` 调用 `native/bilicore/mobile/server_connection.go`，远端连接由 Go `net/http` 与 `httputil.ReverseProxy` 处理，HTTP Host 使用含方括号的 `target.Host`，无需单独拆分 IPv6。严格 HTTPS 沿用系统证书校验；用户选择的证书例外仅限当前不可变目标源，不产生全局跳过。鸿蒙的同等原生通道已同步修复 `NetAddress.family` 缺省回落 IPv4 的问题，见另一端维护指南。

新增 `scripts/ipv6-server-connection.test.mjs` 并纳入 `test:maintenance`，执行实际共享 TS 与鸿蒙 ETS 源码，覆盖 IPv6 输入、API/媒体/WS 往返、同源限制、HTTP/TLS 地址族、IPv4/域名兼容及严格 HTTPS；修复前可复现鸿蒙 IPv6 通道 502，修复后新增 7 项通过，完整维护回归 168 / 168 通过，`npm run typecheck` 与前端生产构建通过。`cd native/bilicore` 后执行 `go test ./mobile -run TestIPv6ServerConnection -count=1 -v`，HTTP 与 HTTPS 证书例外两组均在真实 `::1` 监听端口验证了 Range 206、Host/Origin、服务前缀、Upgrade 双向数据及严格证书探测。Android 生产 Go 通道未改写。

Android / HarmonyOS 已完成 2.3.6 / 236 签名构建。Android 正式 APK 在隔离 API 37 x86_64 模拟器中，通过原生 UI 完成 `https://[::1]:14589` 的严格自签证书拒绝、仅当前服务器证书例外登录、大厅、房主入房及聊天回显；`http://[::1]:14590` 同样通过登录、入房与聊天。鸿蒙正式 HAP 也完成相同业务检查。每个最终安装包仅在构建时计算一次 SHA256，发布复用该记录；iOS 保持 2.1.10 / build 31，未修改或构建。

本轮使用本地最新 Go 服务端 `26039c05` 的隔离数据库。客户端第一跳和服务端最后一跳均实际使用 IPv6，中间通过 ADB / HDC 原始字节桥跨越模拟器与 Windows 主机，保留 TLS 与 WebSocket；这不是公网端到端 IPv6 路由验收。用户提供的公网地址、实体设备网络、媒体播放、长时间后台与双实体设备同步仍需分别验收。

## 稳定维护规则（2026-11-03）

`docs/` 仅保留三端维护指南。功能合同、源码入口、构建方法、故障定位及验收边界写入对应指南；版本摘要保留在根目录 `CHANGELOG.md`。阶段方案、发布附件和一次性验证不再单独积累文档。以下带日期的记录描述当时状态，不能作为当前设备验收结论。

本节记录 Android / HarmonyOS 2.3.5 / 235 时的文档整理，未修改功能或构建安装包；当前版本见上方 2.3.6 记录，iOS 保持 2.1.10 / build 31。被移走的阶段文档可通过 `git show d9852ce:docs/原文件名.md` 查询；正式包和发布记录仍保留在本地 `release/`。

现有 `test:maintenance`、`test:bilibili`、`test:music:toolbar`、`test:alignment` 为 CI 使用的有效回归，连同依赖的夹具继续保留。仅将一次性 `.ui-validation/` 预览、截图、媒体样本和过程日志送入回收站；下文 2026-10-23 的“测试已清理”仅指当时历史测试。

### 最新功能的维护入口

| 范围 | 入口与检查重点 |
| --- | --- |
| 语音组件与公开入口 | `src/upstream/modules/voice-chat/hooks/useVoiceComponent.ts`、`VoiceChatPanel`、`systemSettingsStore`；旧服 404、外置 LiveKit、安装失败重试、请求代次及隐藏入口保留既有会话。 |
| 令牌与直播恢复 | `src/upstream/hooks/useSocket.ts`、`socketRecovery.ts`、`FlvPlayer`；仅明确到期刷新、三次上限，踢出/关房/退出取消；FLV 错误和 EOF 持续重试，冷流不使用点播 metadata 超时。 |
| B站恢复与稳定同步 | `useVideoSource.ts`、`usePlayerSource.ts`、`native-stall-recovery.ts` 及 host 同步 hooks；每轮预算、60 秒截止、旧任务取消、显式暂停与稳定心跳。 |
| 原生代理与 DASH | `ZV-HarmonyOS/entry/src/main/ets/services/BilibiliLocalProxy.ets`、`src/upstream/modules/player/engines/dash/mpd-builder.ts`；上游请求销毁、下游断连、多 SIDX 与 EOF。 |
| 分P与一起听 | `src/upstream/modules/bilibili/`、`src/upstream/modules/music/`；page/CID、每P名称和时长、迟到推荐取消、歌词页脚与横屏安全区。 |
| 播放器手势 | `watchVideoGestures`、`useScreenShareLevelGestures`、`playerBrightness`；左亮度/右本机音量、窗口亮度恢复、直播不 seek、观众权限。 |

2.3.5 的 324 项回归、受控语音面板交互、本地服务/RTMP 检查和签名包检查为历史结果；未新增 Android/HarmonyOS 实体设备、长时后台或 NAS 部署验收。语音组件实际二进制下载未在该轮执行。后续修复必须重新运行相关检查并分别记录设备结果。

## 2.3.5 / 235 服务端对齐（2026-10-31）

客户端对齐服务端 main `e1ed57c31662e5920130af0ca93d89f5cd419720`，本地服务端指定目录受管源码与上游一致。共享实现补齐 `/api/voice/status`、`/api/voice/install` 的状态、下载、安装和失败重试；组件安装在服务器，旧服务端 404 与外置 LiveKit 保留原加入流程。公开设置 `showVoiceChatButton` / `showTrafficPanel` 默认显示、尊重显式 false；隐藏语音入口不卸载既有连接。查询按服务器、用户、房间代次取消，轮询不重叠，旧结果不能覆盖安装完成状态。

Socket 优先消费 `auth-expired(TOKEN_EXPIRED)`，兼容旧服务端本地 JWT 已过期的断连；最多三次刷新，踢出、关房、登出或换身份停止恢复。FLV 错误和 EOF 持续重连，冷启动不受点播 30 秒 metadata 超时影响，仍未起播时显示连接中；卸载和取消释放监听及重试。B站指定分P和画质切换保留 page/CID，音乐推荐、续播、观众申请共用每P元数据，保留 2.3.4 原生恢复、暂停意图、代理和 DASH 修复。

324 项客户端回归及服务端本地验证通过，Android/HarmonyOS 版本统一 2.3.5 / 235。详细证据、签名构建与验收边界见 [对齐记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/server-client-alignment-2026-10-31.md)及 [发行说明](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/releases/client-2.3.5.md)。本轮没有 Android 实体设备在线，不将本地服务和浏览器结果记为设备后台播放验收；iOS 未修改或构建，NAS 未部署。

## 2.3.4 / 234 正式发行（2026-10-30）

用户已确认本轮“测试通过”，并授权提交源码及发布 Android / HarmonyOS 2.3.4。客户端源码更新至 main，正式版本统一为 2.3.4 / 234，发行见 [ZViewer-Client V2.3.4](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.3.4)及 [发行说明](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/releases/client-2.3.4.md)。本版包含下节全部 B站恢复、暂停意图、稳定同步、地址有效期和 DASH 索引修复。用户反馈未指定设备型号、系统版本或时长，不扩展为所有实体设备通过。

正式 APK 位于 `release/client-v2.3.4/ZViewer-Client-2.3.4-android.apk`，同目录提供鸿蒙 HAP、构建日志和最终构建时各一次 SHA256；发布复用对应校验记录。系统要求、发布签名与依赖不变。修复阶段已通过 246 项回归、类型检查、双端签名构建及鸿蒙模拟器中断与暂停补测，详见 [B站恢复修复记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/bilibili-watch-recovery-2026-10-30.md)。下文 2.3.3 / 233 保留当时验证证据。本轮 iOS 未改动或构建，NAS 与服务端未修改。

## B站一起看恢复修复（2026-10-30，本地验证版）

版本保持 2.3.3 / 233。本轮同步共享播放器修复：原生 B站连续正常播放 15 秒后重置恢复预算，恢复全过程最多 60 秒，解析、队列和挂载可取消；静默卡顿 20 秒触发恢复，手动画质同档刷新、自动画质逐档回退。音视频过期地址同时检查，切房间、切账号、切影片或画质后旧任务不能污染新状态。恢复期间心跳和新观众完整状态沿用稳定进度与用户暂停意图，完成后立即同步便携源；多 SIDX 分段及整数/EOF 字节区间同时修复。

控制栏与中间双击按用户看到的播放意图操作，恢复时临时暂停不会把“暂停”反转成播放，显式操作立即同步。246 项回归、类型检查与双端签名构建通过，鸿蒙模拟器三轮中断及最终包的手动 720P 恢复暂停补测通过；Android 本轮未做实体机验收。安装包在 `release/bilibili-recovery-20261030/`，每包一次 SHA256；实施入口及证据边界见 [B站恢复修复记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/bilibili-watch-recovery-2026-10-30.md)。Android 原生代理未单独改写，鸿蒙请求生命周期修复位于 ArkTS。iOS 未构建，NAS 与服务端未修改。

## 2.3.3 / 233 正式发行（2026-10-29）

本轮授权将全部 2.3.3 源码更新至客户端仓库 main，并发布 [ZViewer-Client V2.3.3](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.3.3)。正式 APK 复用下节 `release/client-v2.3.3-portrait-lyrics-20261029/` 的最终签名包，包含全部横屏与竖屏修订；发布阶段复用构建时的 SHA256 记录。源码使用 GitHub 自动归档，发行说明见 [client-2.3.3.md](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/releases/client-2.3.3.md)。下文的本地、未构建和未发布表述记录各次迭代当时的状态，最终行为以本节及 [最终布局记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/listen-ui-2.3.3.md) 为准。169 项回归与双端构建已通过，本次没有新增真机验收。

## 2.3.3 竖屏歌词按钮与本地构建（2026-10-29）

竖屏罗马音、翻译图标移入歌词面板右下角，与音质标识共用 `PlayerLyricPanelShell` 页脚。移除面板上方独立按钮行及其样式，歌词面板向上扩展填满原按钮行占用的空间；图标继承歌词面板色调，页脚独立占位，不覆盖滚动歌词。歌曲信息与播放控制保留在下方。

本次安装包包含下节此前未构建的横屏、封面、图标和歌词渐隐修订，版本保持 2.3.3（233）。TypeScript/Vite 构建、161 项维护回归和 8 项工具栏/音质回归通过；受控真实组件验证 393×852、320×568、852×393、720×320 的页脚位置、歌词填充、按钮唯一性与无溢出，实际点击确认罗马音和翻译行能显示、隐藏并恢复。393×852 与 320×568 的歌词面板顶部均等于内容区起点 84 CSS px，下方歌曲信息无重叠。检查记录位于仓库外 `tools/portrait-lyric-footer-20261029/checks.json`；截图接口超时，回退捕获也未获得有效画面，本次不计入截图或真机验收。

Android 签名 Release APK 已构建，交付路径 `release/client-v2.3.3-portrait-lyrics-20261029/ZViewer-Client-2.3.3-android.apk`；同目录提供鸿蒙签名 HAP 与构建日志。每个最终安装包仅计算一次 SHA256，记录在 `SHA256SUMS.txt`。

## 2.3.3 横屏与图标补充修订（2026-10-29，未构建）

低于 520 CSS px 的横屏顶栏由 76px 压到 52px，内容区顶部留白随之缩减（约多出 22px 给歌词和左卡），左右/底部内边距接入 `--app-safe-left/right/bottom`，避开挖孔、刘海与手势条；提示条位置随顶栏下移，卡片与歌词间距 20px→12px。播放页图标统一只保留图标：竖屏歌词模式的“罗马音/翻译”文字按钮改为与横屏一致的 CaseSensitive/Languages 图标，播放页各图标按钮移除 `title` 悬浮/长按名称，原信息并入 `aria-label`（含观众“申请”语义）。横屏歌词页脚补齐歌词层同款 45% surface 底色，消除页脚处的灰色色带。TypeScript 通过；受控 ListenTogetherPanel 在 852×393、720×320、915×412（模拟左 32px 挖孔与 16px 手势条）验证顶栏 52px、内容自 56px 起、安全区避让、无横向溢出，明暗两种外观及 393×852 竖屏歌词图标均检查；截图在仓库外 tools/listen-landscape-20261029/。未构建安装包、未真机验收。

小屏横屏恢复封面（取代 2.3.3 复核版“低于 520px 隐藏封面”）：有歌词时左卡改为网格，标题左侧显示 clamp(56px,20dvh,80px) 方形缩略图（cover 裁切），进度与五键仍占整宽，保持信息/进度/五键上中下三段；无歌词或手动收起歌词时左卡加宽至 min(760px,100%)，左列为整高方形封面（宽取 100dvh 减上下留白与 45% 卡宽中较小者），右列为信息、进度、五键。点缩略图收起歌词显示大封面，点大封面重新展开歌词。852×393、720×320、915×412（模拟挖孔）两态均无卡内滚动和横向溢出，1280×720 宽屏与 393×852 竖屏截图无变化。

按截图反馈，小屏横屏左卡（含无歌词大封面右列）不再把信息/进度/五键拉到上中下，改为一组固定间距（--lt-compact-gap：有歌词 clamp(6px,3dvh,16px)、无歌词 clamp(8px,4dvh,22px)）整体垂直居中，上下 1fr 空行吸收余量；间距用 margin 而非 row-gap，避免空行额外计间距导致 720×320 卡内溢出。歌词滚动层（`.music-lyric-scroll`）加上下渐隐遮罩（顶 20px、底 clamp(32px,14%,72px)），行在面板边缘与页脚处淡出而非硬切。852×393、720×320、915×412 两态均无卡内滚动。

## 2.3.3 界面复核修订（2026-10-28，未发布）

最终小屏横屏采用歌曲信息/进度/五键三段等间距分布；纯净视频恢复 MonitorPlay 图标。歌词增加顶部留白与内容尺寸观察，旋转和页脚变化后继续校正高亮行位置。

按截图反馈继续调整一起听：歌名独占整行并在溢出时滚动；下一行左侧歌手、右侧红心/歌词/评论，仅显示图标，歌词/评论页也保留。删除底部工具栏；更多仅由右上角控制，隐藏当前布局已展示的功能，加入底部滑入/退出与遮罩淡入淡出，并尊重减少动态效果偏好。低于 520 CSS px 的横屏隐藏封面，左侧显示歌曲信息与五键，右侧歌词/评论面板上下对齐；横屏纯净视频固定在更多左侧，无背景视频时禁用；罗马音/翻译图标与音质同处歌词框内右下角独立页脚。高度足够的横屏恢复封面。

TypeScript/Vite、161 项维护测试及 8 项工具栏测试通过；双端签名构建通过。受控真实 ListenTogetherPanel 在 393×852、320×568、852×393、720×320、1280×720 检查两行信息、溢出、封面阈值、横屏对齐、菜单去重与歌词/评论切换，明暗两种外观均检查。浏览器截图保存在仓库外 tools/listen-ui-refinement-20261028/，安装包在忽略目录 release/client-v2.3.3-ui-refined/；每包最终构建只记录一次 SHA256。本轮保留 2.3.3/233 版本号，本地提交，未发布、未改 NAS、未做真机验收，iOS 未构建。

## 2.3.3 / 233 一起听触屏界面改版（2026-10-28，本地验证版）

本轮按 P0 / P1 / P2 一起实施，详见 [一起听改版与验证记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/listen-ui-2.3.3.md)。歌词页保留进度与播放控制，小播放条整条点开/上滑展开且进度只读；歌曲行单击播放并提供显式菜单；队列改为贴底面板，清空需确认，支持拖动排序、键盘排序和左滑显示删除。常驻评论及队列入口各一个，按用户截图反馈去除重复；横屏同样采用精简工具栏。

三种常用播放模式轮换，兼容旧房间的按顺序播放/B站推荐连播并移入更多菜单；观众保留只读模式图标、控制权说明和申请回执，审批改为大按钮卡片。成员入口合并房主/本人/在线观众，展示同步回执；服务端未提供的其他用户头像或房主姓名使用文字头像/房主占位，不推断个人资料。设置分为外观与默认折叠的高级，歌词改为文字加粗淡化，音质移至独立页脚，网易云喜欢状态统一缓存并保护迟到响应。

TypeScript/Vite、161 项维护回归与 8 项工具栏回归通过。浏览器在 393×852 和 852×393 检查真实页面；受控真实组件另验证观众申请、审批、清空取消/确认、完整队列排序载荷和管理权限。Android/HarmonyOS Release 签名构建通过，安装包及一次 SHA256 在忽略目录 release/client-v2.3.3/。这些是浏览器、受控组件和构建结果，不等于真机触摸/后台播放或双实体设备同步验收。iOS 未修改或构建。

## 2.3.2 / 232 音量均衡与B站分P（2026-10-27）

用户已确认本地网页验收通过，并授权提交服务端PR、更新客户端main及发布Android/HarmonyOS。此前暂停发布的记录已由本条更新；2.3.1的Emby/Jellyfin界面适配一并进入本版。iOS未修改/构建，NAS未操作。

一起听设置页新增音量均衡，默认关闭；偏好和响度缓存每设备独立，不参与房间同步。19项设置与服务端逐项对照。使用上游K加权、-14LUFS目标，仅衰减最多12dB；用户音量独立保存，主播放与无缝预载使用相同增益。captureStream仅作静音分析支路，不接管媒体元素输出；捕获/建图失败回退，换曲、关闭及离房释放资源。真实设置组件验证开关、刷新保留、静音起播、关闭/卸载清理，数学及生命周期分支由回归覆盖；未做原生设备扬声器听感或后台响度采样结论。

B站多P按CID、每P名称与实际时长逐首导入队列，现有上一首、下一首及播完切换均可使用；房主/房管按顺序导入，离房/断线/失败停止批次。共享请求正确传入安卓Go/鸿蒙ArkTS本地解析器已支持的CID。服务端解析模式需要包含本轮PR的服务端，旧队列请删除旧整段条目后重新添加。详见 [分P修复与静音验收](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/bilibili-multipart-listen-2026-10-27.md)。

网页端补齐客户端已有的两项白屏修复：工具栏按正常流子项测高，防止侧挂队列触发side/sheet布局循环；空歌曲音质状态统一空值并以Object.is比较。展开播放器不再重复挂载底栏弹窗，竖屏不挂载桌面弹窗。两端实际组件在1280×900、1180×520、393×852、852×393各开关4轮；空队列、网易云3首、B站150首均无异常。示例150P真实本地API、Socket、CDN静音验证入队、上下首与片尾切P；依用户要求未做长单P长时间测试。

156项维护回归、8项工具栏/空歌曲回归、TypeScript/Vite、双端签名构建及签名验证通过；服务端Go全量、音乐22项和媒体17项通过。版本2.3.2/232，安装包在忽略目录release/client-v2.3.2/，各包仅在最终构建时计算一次SHA256，发布复用该记录。两端维护文档均已更新；无在线adb/hdc设备，浏览器和包验证不能替代WebView/ArkWeb实体设备实测。

## 2.3.1 / 231 Emby/Jellyfin 播放设置对齐（2026-10-27）

服务端指定目录最终同步至上游 `6d3c64b`，PR #36 已合入；收尾相对测试基线 `067b0fd` 仅新增 GitCode 发布脚本。按用户提供的「浏览器转码」截图，在影片「播放设置」内复用同一个 PlaybackOptionButton 胶囊组件增加 Emby/Jellyfin「服务器中转」，仅内网挂载隐藏。切换保存 directLink、稳定条目/版本 URL、格式及音轨，兼容 ms / MediaSourceId；最终 CDN 地址仅用于起播，不持久化。起播及观众重载刷新 movie-source，修复旧 HLS 格式和过期地址路径；复用已有保存/应用、播放位置和迟到请求保护，失败重试保留原模式。

详见 [最新服务端对齐记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/server-client-alignment-latest-2026-10-27.md)。120 项回归、TypeScript/Vite、双端签名 Release 构建及签名验证通过；浏览器真实片单检查同款样式、320/420px 容器、双向保存与失败重试、版本保留、内网隐藏和观众禁用。安装包及各一次 SHA256 在忽略目录 release/client-v2.3.1/。本轮未部署 NAS、未新增实体设备听音验收，iOS 未修改或构建。音量均衡仍为可选未移植功能。

## 2.3.0 / 230 亮度与投屏音量手势（2026-10-27）

用户已确认 2.2.8 一起看手势通过，本版合并发布。一起看与投屏（WebRTC / OBS-FLV）新增左侧上下滑调当前 App 窗口亮度；投屏新增右侧上下滑调本机播放器音量。亮度 5%–100%、音量 0–100%，手势显示百分比；不改变发布端或房间音量。窗口亮度在全屏切换时保留，离开播放器后恢复原值；不修改系统亮度设置。一起看原有进度/双击及观众申请流程、投屏直播不跳进度和全屏双击暂停均保留。

按 [实现与验收记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/player-level-gestures-2.3.0.md)，Android / HarmonyOS 原生亮度桥、串行更新与播放器所有者恢复已接入，取消/退出不继续应用迟到读取。106 项回归、TypeScript/Vite、双端 Release 签名构建通过；真实播放器浏览器夹具验证了 MP4、MediaStream、HTTP-FLV 解码及手势，并记录亮度恢复、全屏保持和音量同步。原生亮度为受控桥边界，adb / hdc 无设备，没有新增背光/真机触摸/听音验收。安装包和各一次 SHA256 在忽略目录 release/client-v2.3.0/，发布复用该摘要。iOS 未修改或构建，NAS 未部署。

## 2.2.8 / 229 一起看手势与新服务端兼容（2026-10-27，本地签名验证版）

本地服务端已从 GitHub upstream/main 快进至 9e62237。按 [增量检查与实现记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/server-client-alignment-2026-10-27.md)，44 个网易云调用路径均保留；共享 musicApi 兼容 message / msg、隔离云盘上传的网易云账号 401，并将普通 503 与旧服务器明确的 NCM_UNAVAILABLE 区分。桌面组件按需下载不需要手机适配；非音乐 HTTP / 一起看 Socket 合同未见本轮变更。

一起看移除控制栏及“更多”菜单的隐藏按钮与旧隐藏模式。单击视频显隐控制栏；左侧双击后退 15 秒、右侧前进 15 秒、中部播放/暂停，普通窗口和全屏均适用。横向拖动预览进度、松手提交一次；右半边纵向滑动调本机播放器音量。观众仍申请控制，房主沿用同步链；多指、取消、换源、权限变化与卸载不提交迟到跳转。关闭 ArtPlayer 默认触摸跳转，touch-action 仅作用于视频表面，保留设置面板滚动；一起听手势未改。

97 项维护回归、TypeScript/Vite、Android 与 HarmonyOS Release 签名构建通过，版本统一 2.2.8 / 229；签名验证通过，鸿蒙临时配置已恢复。实际播放器组件在浏览器中解码 180 秒合成视频并完成显隐、双击、拖动、音量、控制按钮、全屏与观众本地不越权检查。原生桥和房间请求为受控边界；adb / hdc 无设备，没有新增真机触摸/听音或实际多端同步验收。安装包及各一次 SHA256 在忽略目录 release/watch-gestures-20261027/。未部署 NAS、未修改或构建 iOS。

## 2.2.7 / 228 OBS 观众兼容修复（2026-10-26，正式发布）

旧客户端以发布码拼接 FLV 地址，服务端停止向观众下发发布码后会显示“推流密钥未获取”。发布码长度调整本身不影响观看；新版继续使用房间准入后的独立观看票据，MobileRoom 与 StreamPushViewer 移除遗留 streamKey 参数，观看不获取 OBS 发布配置。失败展示服务端原因和“重新连接”，重试废弃旧请求，切房/切服/禁用或退出后旧响应不能恢复播放；观看地址校验目标房间和非空票据，绑定请求开始时的连接及路径前缀。FLV 不降级到通用代理或发布码地址。

83 项维护回归、类型检查/Vite、Android 与 HarmonyOS Release 签名构建通过，统一为 2.2.7 / 228。真实本地 Go 服务与 Socket.IO 验证无发布码观众的准入拒绝及批准；ego-browser 操作实际 StreamPushViewer 的重试按钮后解码 H.264/AAC 直播，640×360、readyState=4，帧数和播放时间持续增加。用户先确认 OBS 发布端通过，随后确认 2.2.7 客户端复测通过并授权发布；该反馈不扩展为所有设备、公网或后台场景验收。iOS 未修改或构建。

签名与 31 项网页资源逐项比对通过，沿用既有签名、非 Debug、无 Agents.md/私有签名源文件。安装包与各一次 SHA256 在忽略目录 release/client-obs-viewer-20261026/；正式发行见 [ZViewer-Client V2.2.7](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.2.7)，源码同步 main。

## 2.2.6 / 227 资源权限与图片合同修复（2026-10-26，本地验证版）

按 [客户端实施记录](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/resource-remediation-2026-10-26.md) 同步服务端 S01～S15：Emby/Jellyfin 相对封面与签名能力、当前原生取图通道及有界续签；网易云剩余头像/弹窗图片统一规范化；推流观众领取独立观看票据，拒绝后不回退发布密钥；本地影片按 movieId 播放；字幕 413/超限与权限失败在选轨前处理并保留旧字幕。服务端同址挂载按明确 sourceMountId 绑定，删除/改密不静默换账号。原有 B站封面、NCM 错误分流、退出保留输入及播放策略继续保留。

81 项共享维护回归、类型检查/Vite、Android/HarmonyOS Release 签名构建通过；版本统一 2.2.6 / 227。APK/HAP 各 31 个网页资源匹配，签名校验通过、非 Debug、签名身份沿用；临时鸿蒙签名配置已恢复。安装包与一次 SHA256 记录在忽略目录 release/resource-remediation-20261026/。仅本地构建，未发布 GitHub Release；iOS 未修改或构建，Android/HarmonyOS 实体设备通知栏/锁屏/穿透仍待验收。

## 2.2.5 / 226 正式发布与退出登录输入保留（2026-10-26）

共享入口 src/App.tsx 登录成功后保留账号/密码字段；退出时删除活动会话及令牌、断开连接和清理房间状态，字段留在当前 App 内存，密码显示恢复隐藏。再次登录须主动提交，不自动重新认证。恢复上次会话时从用户信息回填已知用户名；密码不新增落盘保存，重启后未知密码仍为空。

scripts/login-session.test.mjs 执行实际 App 的登录/退出处理器，覆盖保留输入、清令牌与会话、隐藏密码、退出不自动重登、显式重登，以及恢复会话后保留用户名。与既有维护回归共 76 项通过；TypeScript/Vite、Android/HarmonyOS 2.2.5 / 226 正式签名构建和包内容检查通过，沿用既有签名。最终包各只计算一次 SHA256，发布复用构建记录。构建证据在忽略目录 release/client-v2.2.5/。

用户已确认此前一起听、一起看、投屏整体测试及 2.2.3 的 B站封面修复测试通过。新增登录修改使用共享处理器回归与构建验证，没有将其记为新增实体设备验收。本轮不修改或构建 iOS。2.2.2/2.2.3 为本地测试构建，统一随 2.2.5 发布。

更新日期：2026-10-26（Asia/Shanghai）。本文是日常维护入口，已整合原发布、连接修复、服务端对齐与屏幕共享文档。历史运行证据和当前源码检查分开记录。

## 2.2.3 / 224 一起听 B站封面跨设备修复（2026-10-26，本地测试版）

用户反馈上一版整体播放的一起听、一起看、投屏等均通过；本次单独修复 B站选曲页有封面、展开播放器与系统控件无封面的问题，不将上一版验收算作本修复的实体设备验收。

- 本机 GUI 数据库只读检查确认，B站队列保存了 localhost 的图片代理 URL；手机收到后请求的是手机自身。网页选曲页临时代理化正常，入队后地址失去跨设备可用性。服务端原样持久化/下发，客户端也未重绑当前连接，双方共同修复。
- shared music/utils/neteaseImage.ts 新增 portableMusicCoverUrl：从历史 localhost、私有通道、相对或嵌套 proxy-image 中取出合法 B站原图；入队、推荐、控制申请及试听使用原图。store 不再把本机代理地址存入队列。
- 展开播放器、底栏、SongRow 和 systemArtworkUrl 在展示/系统媒体更新时按当前 getApiUrl 代理化，保留路径前缀和图片裁剪参数，重连不复用旧端口/通道。网易云 HTTPS/尺寸规则保留，其他来源不擅自改写。
- Go 服务端写队列与构造广播/get-state DTO 同步规范化；历史记录读取时修复应答，不批量覆写用户数据库。图片接口与白名单、音频解析/同步规则保留。服务端仍只本地修改，未提交 PR。

验证：74 项客户端维护回归通过（封面 10 项）；含队列身份保留、旧代理、路径前缀、本机连接通道变更和系统媒体地址。隔离 Go 服务与两个 Socket.IO 客户端验证入队、广播/get-state、新落库，图片代理实测 200 image/jpeg、53,737 字节。浏览器真实 PlayerCardFace 解码 781×439；真实 useSystemMediaSession 在受控原生桥边界传出相同 URL，独立 HTTP 读取成功；尚未新增 Android/HarmonyOS 实体设备通知栏/锁屏验收。

TypeScript/Vite、Android Debug APK 与 HarmonyOS 未签名 Debug HAP 构建通过，版本统一 2.2.3 / 224。安装包在忽略目录 release/music-artwork-20261026/，每个最终包仅计算一次 SHA256。GUI 同步位置 zviewer-windows-x64-GUI；保留配置、数据库与证书。未发布、未操作 NAS、未修改或构建 iOS。一次性验证文件在仓库外 tools/music-artwork-20261026/。

## 2.2.2 / 223 服务端 Go 合同对齐（2026-10-26，本地验证版）

本轮按 [对齐方案](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/server-client-alignment-2026-10-26.md) 实施 S01/S02 配合与 A01/A02/A03/A05；服务端修改保留在本地，暂不提交 PR。GUI 音乐故障根因是 Go 迁移把 NCM 外部化后，打包和启动链路漏带组件，默认扫码接口 503。已记入服务端仓库的修复说明和后续 PR 待办。

- music/musicApi.ts 统一保留音乐 HTTP/业务错误，服务不可用时显示提示与重试；重试重建内容页，首页一次加载门控可重新执行。503 不清 App/网易云登录，第三方音乐 401/403 不刷新 App 会话。扫码错误停止动画并提供重试，异步取消、轮询并发和有限失败保护生效。
- 直链解析保留 status/code/message，失败停止，不使用固化旧签名或切服务器代理；上游挂载 AUTH_FAILED 不刷新 App 登录。保留 noProxyFallback。
- 广播状态构建传递 epId/seasonId/seasonTitle/preview；观众以影片 DTO 明确策略兜底。服务端 Playback 指针布尔与可空 metadata JSON 列保证显式 false、心跳/ACK/恢复及换源清理；旧库只增列，不重建旧行。
- 影片转预览时不执行 currentMovieId:null 的媒体清理；预览取消旧下载，迟到完成不播放/广播，删片清完整源快照。
- Android ResolveMobile 与 HarmonyOS PGC MP4 默认请求 64，手动/恢复低档仍受尊重；本机 UGC 与 DASH 的账号/设备规则不一概改成 64。界面说明改为默认请求 720P，实际以片源返回为准。
- 管理设置补 updateUseGitCode 可选类型；未新增移动后台或音量均衡，iOS 未修改/构建。

验证：TypeScript/Vite、既有 66 项维护与新增 3 项对齐回归通过；Android Debug APK（独立 .debug）和 HarmonyOS 未签名 Debug HAP 编译通过。浏览器受控接口确认离线提示、账号保留、恢复后二维码图像加载；真实 useWatchTogether 配合受控媒体加载器确认影片转预览清理次数为 0。Ego 窗口最小化导致截图不可用，未登记截图验收。服务端 Go 全套测试、权限矩阵、旧库增量迁移、26 组合同检查通过；189 条路由探测只证明路径存在。随包 NCM 实际取得 key/PNG、轮询 801，未扫码登录。

安装包位于忽略目录 release/alignment-20261026/，每个最终包仅计算一次 SHA256。没有设备安装/实体设备媒体验收，没有发布 Release、推送源码、提交服务端 PR 或连接 NAS。GUI 更新位置为 zviewer-windows-x64-GUI，保留原数据库、配置与证书。

## 2026-10-26 服务端接口增量检查

已完成 [服务端增量检查与客户端对齐方案](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/server-client-alignment-2026-10-26.md)：从上次完整适配的 v4.7.4 `e3af086` 检查至上游 main `a34db94`，并区分 2.2.1 已同步的后续功能。旧 HTTP/Socket 路径和事件名保留；隔离检查确认 Go 权威播放快照丢策略字段，以及继承自 Node 的 B站 movieId 代房主解析缺少房间准入校验。NCM 外部依赖、音乐不可用提示、直链错误分流、MP4 本机策略和预览清理列有后续方案。

本次仅检查与文档更新，Android/HarmonyOS 仍为 2.2.1 / 222，未实施适配、构建安装包或增加设备验收。当前本地服务端在 `56eb51c`，比上游目标多两条桌面 Cloudflare 提交，`backend-go/` 与 `frontend/src/` 和审计目标一致；不代表 NAS 已更新。

## 2.2.1 歌单布局、自动起播与封面修复（2026-10-25）

用户已反馈上一轮维护功能“经播放测试无问题”，并授权由助手自行验收界面后发布。本次 Android / HarmonyOS 统一为 **2.2.1 / 222**，目标 Release 为 [ZViewer-Client V2.2.1](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.2.1)，发行说明见 [2.2.1](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/releases/client-2.2.1.md)。不将浏览器检查记为实体设备验收；iOS 保持 2.1.10 / build 31，没有启动构建。

- `music/pages/MusicMyPage.tsx` 删除详情历史栈和前进／后退箭头，保留“返回列表”。封面信息区不再保留收藏／下载占位，手机端缩短播放全部区和列表的上间距；触摸按钮最小 44px。返回列表、重新选歌单、长标题、列表滚动和歌曲操作继续可用。
- `music/hooks/usePlaylistPlayback.ts` 与 `music/playlistPlayback.ts` 共用歌单／每日推荐的播放全部链路：每首按顺序发送 `music:queue-upsert`，首曲收到成功 ACK 后调用既有 `playSong`，其余歌曲继续加入。首曲只入队一次，首次确认前不抢播；8 秒 ACK 超时或拒绝时停止并报告已加入数量。连续点击受 busy 锁保护，换歌单、换推荐日期、身份/房间/socket 变化、卸载或断连时不再开始后续操作。每日推荐不再调用可能暂停当前曲且重复入队的 `handlePlayRow`。
- 封面诊断：每日推荐 `mapSong` 原样保留了网易云的 HTTP 图片，而 SongRow 在列表展示时自行改为 HTTPS；完整播放器与底部条直接读队列原值，导致安全资源页的加载路径不一致。公开歌曲元数据查询确认截图对应歌曲返回 HTTP CDN 地址；同一图片 HTTPS 响应 200，浏览器实际解码尺寸 600×600。
- `music/utils/neteaseImage.ts` 的 `musicCoverUrl` 只规范网易云 CDN，升级 HTTPS 并替换已有 `param`，保留其他查询参数。每日推荐映射、队列入口、完整播放器、底部条与 SongRow 共用；B站图片代理、鉴权查询和本地资源不改写。`MusicCoverImage.tsx` 在失败后显示音乐占位，按封面 key 重挂载，避免破图与旧错误污染新曲；仅网易云图片使用 no-referrer，不放宽宿主混合内容或证书策略。

验证记录：`npm run test:maintenance` **66/66**，TypeScript/Vite 与双端资源同步通过。真实 MusicMyPage 在 320 / 393 / 768 / 1024px 视口下无横向溢出，历史切换箭头为零；播放全部按钮至少 44px，普通手机布局中封面底至按钮顶约 14px。夹具 ACK 验证 54 首按序入队、首曲起播一次；每日推荐夹具也验证了实际 HTTP 元数据经映射、入队、起播回调到 HTTPS 封面组件的链路，以及破图占位和重新加载。远端队列 ACK 由夹具模拟，浏览器图片请求为真实 CDN 请求；这些结果不证明新增功能已在实体设备听音验收。

正式构建：Android `assembleRelease`、HarmonyOS Release `assembleHap` 均通过，APK/HAP 签名检查成功并与 2.2.0 保持相同身份。Android 为 `com.zviewer.mobile` / API 24 / target 36；鸿蒙 debug=false、最低 6.1.0(23)。两包分别为 **76,769,577 / 14,335,026 字节**，各 31 项 Vite 资源核对一致（鸿蒙按注入桥接后的 HTML）；源码及包内未发现账户凭据、Agents.md 或私有签名源文件。临时鸿蒙签名配置已恢复，每包仅构建后计算一次 SHA256，后续上传复用摘要。安装包及本机检查输出保存在忽略目录 `release/client-v2.2.1/`。

## 2026-10-25 日常维护与上游更新

相邻服务端源码已从 `0af85d0954bb5a71bd0b6225b5a1322c1f8815fb` 快进更新至上游 main `6f1e092920f4826e6296b25e42e5296d1379a53c`，共 17 个提交。原工作区干净，通过指定服务端目录中的 `git fetch --no-tags upstream main` 与 `git merge --ff-only upstream/main` 更新；本地配置、数据库及运行数据未替换，未创建旧版本备份。此记录只代表本地源码，不代表 NAS 部署。

### 双端共用修复与入口

- 私人漫游：`src/upstream/modules/music/personal-fm.ts` 改为回避最近 12 首历史，而非整个历史；候选耗尽时额外补拉一次，允许历史重复，仍排除当前曲和池内重复。`MusicFmPage.tsx` 的手动下一首也采用该兜底，并保留每次异步后的会话代次校验。
- 恢复与取消：`music/fm-recovery.ts` 与 `hooks/useListenTogether.ts` 在补拉或入队确认失败后按 2 / 5 / 10 秒重试，用尽后显示失败。仅当前房间、当前曲、当前房主和有效代次可恢复；暂停、seek、换曲、换模式、离房或换 socket 后的旧任务不能恢复播放。入队必须先收到成功 ACK，失败不提前消耗候选。媒体加载错误可自动跳过，滚动一分钟最多 4 次；连续坏源达到上限后退出自动续播。用户播放意图单独保存，手动暂停后的迟到媒体错误不会跳歌或重新起播。
- 屏幕共享观众：`screen-sharing/components/WebrtcWatchPage.tsx` 监听真实 video 的 `volumechange`，把自动播放回退和播放器静音变化同步到控制栏；存在远端音轨且静音时显示“点击开启声音”。按钮在用户手势内取消静音并尝试播放，失败时提示重试。挂载、换 video 与换流时重新订阅，清理旧监听。Android 原生 MediaProjection/系统音频采集仍由既有平台桥管理。
- 房间分享：`room/roomShareLink.ts` 先经 `logicalConnectionUrl` 还原真实服务器，再拼接房间路径；保留服务器路径前缀，编码房间 ID，移除账号、查询参数和 hash。`RoomInfoPanel.tsx` 以这个地址检测内网，并保留“仍然复制”选项。不得直接复制 `getApiUrl()` 的原生回环端口或私有能力路径，也不能用移动端资源页的 `window.location.hostname` 判断服务器地址。
- 地址提示：`lib/netAddress.ts` 覆盖 IPv4 私网、回环、链路本地、CGNAT、IPv6 ULA/链路本地/IPv4-mapped 和常见本地域名。URL 规范化同时覆盖展开写法和十六进制 IPv4-mapped。此分类只提示字面地址范围，不做 DNS 查询，也不保证域名公网可达。

上游的 B站 CLI 决策去重、Anime 浏览器目录搬迁和桌面组网改造本轮未机械覆盖移动端定制代码。后端 CMS 缓存及 URL 辅助重构未改变所查 REST/Socket 请求合同；移除的 `embeddedSubtitleEnabled` / `voiceTransportMode` 历史字段未被当前双端源码读取。上游新“音量均衡”依赖 captureStream 旁路测量与元素音量增益，双端本轮尚未接入；后续须分别验证 WebView/ArkWeb 支持、锁屏后台、用户音量和实际听感，不能标为全量功能对齐。

### 本轮验证、安装包与后续验收

| 检查 | 实际结果与边界 |
| --- | --- |
| 服务端本地隔离回归 | backend TypeScript 编译、15 项媒体、10 项音乐回归通过；临时数据库下 89 项基础、16 项边界、23 项额外同步检查全部通过，代理及持久化服务测试通过。测试脚本已结束本地服务，不连接 NAS。 |
| 客户端回归 | `npm run test:maintenance` 54/54 通过，覆盖 FM 候选与 ACK、恢复上限及取消、暂停后的迟到错误、逻辑分享地址、B站独立音轨、后台可见性、沉浸租约和滑动切歌；TypeScript/Vite 生产构建通过。 |
| Android 构建 | `npm run android:sync` 后 `ZV-Android/gradlew.bat assembleDebug` 通过。2.2.0-debug / 221，应用 ID `com.zviewer.mobile.debug`，最低 API 24、目标 API 36，APK v2 签名验证通过；不是正式 Release 包。 |
| HarmonyOS 构建 | 同一 Vite 输出经 `ZV-HarmonyOS/scripts/sync-web.mjs` 同步，Hvigor Debug assembleHap 通过；2.2.0 / 221，debug=true，最低 6.1.0(23)，本次未配置签名，HAP 为 unsigned。 |
| 浏览器组件检查 | 本机夹具使用真实共享组件，验证内网提示及确认复制、公网服务器经原生回环映射后仍复制逻辑地址、外部 video 静音变化更新控制栏和开声提示。远端轨道由夹具模拟，未验证真实媒体解码或听音。 |
| 设备与发布 | 本次 adb / hdc 均无设备；没有新增真机验收，没有部署 NAS、推送源码、发布 Release 或构建 iOS。2.2.0 发布时的历史用户验收不覆盖本轮新增修复。 |

本轮本地包集中在忽略目录 `release/daily-maintenance-20261025/`：`ZViewer-Android-2.2.0-maintenance-debug.apk` 与 `ZViewer-HarmonyOS-2.2.0-maintenance-debug-unsigned.hap`。包内网页资源按本轮生成目录逐字节比对，鸿蒙以同步后 HTML 为准；每个最终包仅构建后计算一次 SHA256，摘要保存在同目录，不在后续发布时重复计算。维护代码完成后在指定客户端仓库本地提交。

真机补验顺序：房主启动漫游并离开漫游页，持续播放至补拉；模拟短暂网络失败和坏曲；在重试前暂停、seek、换曲、切房，确认不自动复活。随后验证锁屏后台与通知栏操作、共享观看自动静音及开声、HTTP/HTTPS 和带路径前缀服务器的跨设备分享。鸿蒙 unsigned 包需本机有效签名后才能安装；API 26 模拟器不能替代 API 23 实体验收。

## 2.2.0 发布与真机验收记录

2026-10-23 用户明确反馈“真机验证通过”，并要求提交源码及发布 2.2.0。该反馈登记为本轮双端界面与播放修复的用户验收；未补写具体设备型号、系统版本或测试时长。此前各轮“待真机验证”属于当时状态，历史记录保留。本次正式包与已验收代码保持相同业务逻辑，统一版本为 2.2.0 / versionCode 221。

发布目标为 [ZViewer-Client V2.2.0](https://github.com/Zero-wyc/ZViewerAPP/releases/tag/client-v2.2.0)，源码提交至 main，标签为 `client-v2.2.0`；仅发布 Android / HarmonyOS，iOS 保持 2.1.10 / build 31，未启动 IPA 构建。发行说明见 [2.2.0](https://github.com/Zero-wyc/ZViewerAPP/blob/d9852ce453f37c06048a91026cf2d22357fa7bac/docs/releases/client-2.2.0.md)，源码使用 GitHub 自动归档，不另附手工源码压缩包。

正式构建及检查：TypeScript/Vite、双端资源同步、32 项音轨/后台可见性/显示租约/滑动切歌回归、Android assembleRelease 与 HarmonyOS Release assembleHap 均通过。APK 版本 2.2.0 / 221、正式包名 `com.zviewer.mobile`、最低 API 24，v2 签名与上一正式版一致且非 Debug；HAP 为 2.2.0 / 221、debug=false、最低 HarmonyOS 6.1 / API 23，verify-app 与上一版证书链一致性通过。两包各 31 个前端资源与本次输出一致；鸿蒙 HTML 按同步脚本注入原生桥后比对。公开源码及包体未包含账户凭据、Agents.md 或私有签名源文件，临时鸿蒙签名配置已恢复。

最终安装包保存在 `release/client-v2.2.0/`：`ZViewer-Android-2.2.0-release.apk` 为 76,767,409 字节，`ZViewer-HarmonyOS-2.2.0-release.hap` 为 14,330,925 字节。每包仅构建后计算一次 SHA256，后续上传复用 `package-metadata.json` 与 `SHA256SUMS.txt`，不重新计算。正式包检查独立于此前 Debug 包及用户真机反馈。

## 第 5 批“一起听”Miuix 页面迁移（2027-01-01，本地 Debug 验证）

本轮基于 `dev/miuix-ui` 的 `008837f`，工作仅在 `.clawbench/worktrees/batch5-listen` 的 `codex/feat-batch5` 完成，范围限定为“一起听”正式页面迁移和现有入口接线。首页、搜索、私人漫游、我的音乐、云盘、B站音乐、设置、播放页、歌词、评论和聊天均接入统一 Miuix 页面壳。聊天支持顶栏和播放页入口、底部弹层、他人消息未读累计、进入房间清零和 `99+` 显示。音乐设置保留原有 19 项 `SettingOption` 顺序，仅补充 Miuix 分组标题。原有播放、队列、评论、房间、歌词、解析和设置业务路径未改写。

- 新增 `scripts/music-miuix-page.test.mjs`，并注册 `npm run test:music:miuix`，覆盖正式页面接入、聊天未读规则和设置项契约。
- `CommentPanel`、`MusicSideDock`、`MusicTopNav`、`MusicAppShell`、`ListenTogetherPanel` 和 `PlayerCardFace` 完成聊天状态与入口接线。
- 各音乐正式页面增加 Miuix 页面根标记，`music-ui.css` 补充统一壳、列表、播放页、歌词、评论、设置和聊天弹层样式。

### 本轮验证与构建

| 检查 | 结果与边界 |
| --- | --- |
| TypeScript 与 Web | `npm run typecheck`、`npm run build`、`npm run android:sync`、`npm run harmony:web` 均通过。 |
| 本批页面检查 | `npm run test:music:miuix` 3/3 通过。 |
| 现有脚本回归 | `test:maintenance` 302/302，`test:music:toolbar` 8/8，`test:connection` 18/18，`test:alignment` 203/204 通过且 1 项既有跳过，`test:packaging` 9/9，`test:upstream` 6/6。 |
| Android | `ZV-Android/gradlew.bat assembleDebug --no-daemon` 通过，版本 2.7.9 / versionCode 279，包名 `com.zviewer.mobile.debug`，最低 API 24。 |
| HarmonyOS | Hvigor Debug `assembleHap` 通过，版本 2.7.9 / versionCode 279，最低 API 23，未配置签名，HAP 为 unsigned。 |
| 安装包 | `release/batch5-listen-20270101/ZViewer-Android-2.7.9-batch5-listen-debug.apk`，59,241,046 字节，SHA-256 `D938A6D2D6E9B66DD7D46177BE782395653D6D9D54F3F7FE7D2EC9C8E7A1C9BD`。`release/batch5-listen-20270101/ZViewer-HarmonyOS-2.7.9-batch5-listen-debug-unsigned.hap`，20,135,567 字节，SHA-256 `67CC28D94DFF8DE5A26452609C989A27F857852327D21E84EB7353511A0D2E76`。 |

本轮未连接 Android 或 HarmonyOS 设备，未完成实体设备 UI、真实多人房间聊天、真实网络播放、锁屏后台和系统音频路由验收。未构建 iOS，未做第 3 批返工、鸿蒙组网或第 6 批投屏、语音、横屏和平板改动。HarmonyOS 包仍需有效签名后才能安装。


## 2027-01-01 Miuix 第 6 批界面维护

本地分支 `codex/feat-batch6` 基于 `008837f` 完成投屏房主页、投屏观众控制栏、语音面板、横屏一起看控制栏和房间平板两栏布局迁移。直接相关入口使用 `src/mobile/miuix/ui.tsx` 与 `icons.ts`，保留投屏协议、语音连接状态机、画中画/全屏回调以及竖屏 `PlayerControlBar` 的 `data-landscape`、`.rm-ctl-row` 入口契约。房间平板规则位于 `src/mobile/miuix/room.css`，覆盖 720px 至 1199.98px 宽度。

本批将 `MIUIX_UI` 保留为兼容导出并移除 `VITE_ZVIEWER_UI` 环境回退逻辑。`ClassicHome`、`appearance.css`、`design.css`、`mobile.css` 仍保留，因为仓库中仍有引用。未清理仍在使用的旧样式。`THIRD-PARTY-NOTICES.md` 已记录 `lucide-react@0.544.0` 的 ISC 许可，依赖继续供未迁移模块使用。

### 回归与构建

- 基线静态/行为回归：目标旧结构失败，7 项中 5 项失败，证明测试能识别旧入口。
- 迁移后第 6 批回归：7/7 通过。
- `npm run typecheck`：通过。
- `npm run test:piik`：80/80 通过。
- `npm run test:alignment`：203 通过，1 项既有跳过，无失败。
- `npm run test:maintenance`：309/309 通过。
- `npm run test:packaging`：9/9 通过。
- `npm run build`：TypeScript 与 Vite 生产构建通过。构建仍报告上游 dash.js CommonJS 警告、chunk 体积提示和 playsvideo 动态导入提示，未阻断构建。

本轮未启动 iOS、未连接 NAS、未推送远端。安卓和鸿蒙维护文档仅记录源码、测试和构建结果，尚未宣称实体设备视觉验收完成。需要在 Android WebView 109 和 HarmonyOS ArkWeb 上分别检查浅色、深色、背景图、横屏控制栏、投屏房主表单、语音成员列表、720px 左右平板两栏比例，以及 360px 宽和 1.3 倍系统字体下的溢出风险。

## 2027-01-01 最终门禁与当前 Debug 安装包

- 当前本地分支 `dev/miuix-ui` 的 HEAD 为 `b00d2b1`。`test:batch3` 9/9、`test:music:miuix` 3/3、`test:harmony` 16/16、`test:packaging` 12/12、`test:connection` 19/19、`test:maintenance` 309/309、`test:alignment` 204/204、`test:piik` 80/80、`test:upstream` 6/6、`test:music:toolbar` 8/8、`test:bilibili` 98/98、`test:playsvideo` 3/3 全部通过。`npm run typecheck`、`npm run build`、`npm run android:sync`、`npm run harmony:web` 也通过。
- Android Debug APK 由 `ZV-Android/gradlew.bat assembleDebug --no-daemon` 生成：`ZV-Android/app/build/outputs/apk/debug/app-debug.apk`，62,487,039 字节，SHA-256 `44019E093C98A2A004060197310DEAAC8A33D29EB6F7A9D64694857702F1072B`。
- 当前无 Android ADB 设备，未完成 Android 安装和界面验收。未启动 iOS、未连接 NAS、未推送远端。
</details>

## 2027-01-01 Miuix 第 7 批界面收尾与 Debug 包

本轮在 `dev/miuix-ui` 完成用户反馈对应的播放器、字幕、弹幕、音乐页和房间图标收尾。音量键只保留静音与取消静音，移除独立音量弹层。全局界面字体统一使用项目内置的 HarmonyOS Sans SC，弹幕按钮改用共享矢量图标。全屏控制栏继续使用统一的 Miuix 图标和固定按钮尺寸。B站区域标签补足选中背景和操作按钮的覆盖范围，音乐页顶部留白与导航图标尺寸重新调整。

字幕播放中使用 `requestAnimationFrame` 更新，暂停与 seek 保留事件更新，字幕位置为字形和描边预留安全边缘。弹幕密度根据显示区域和容器宽度动态降低，画面缩小时不会继续维持过密布局。房间顶栏连接状态使用麦克风图标，静音时切换为 `mic_off`，未连接时使用耳机图标。屏幕共享等待系统授权时使用盾牌图标，房间设置使用齿轮图标。

### 本轮验证与包体

| 检查 | 结果与边界 |
| --- | --- |
| TypeScript | `npm run typecheck` 通过 |
| UI 回归 | `npm run test:miuix:round7` 4/4 通过，字体、字幕和音乐页面组合专项 12/12 通过 |
| 维护回归 | `npm run test:maintenance` 309/309 通过 |
| Web 与 Android 同步 | `npm run android:sync` 通过，包内网页资源来自本轮最新 Vite 输出 |
| HarmonyOS Web 同步 | `npm run harmony:web` 通过，42/48 个网页资源完成压缩同步 |
| Android Debug APK | `release/miuix-ui-20270101/ZViewer-Android-2.7.9-miuix-ui-debug.apk`，62,487,039 字节，`com.zviewer.mobile.debug`，versionCode 279，SHA-256 见同目录 `SHA256SUMS.txt` |
| HarmonyOS Debug HAP | `release/miuix-ui-20270101/ZViewer-HarmonyOS-2.7.9-miuix-ui-debug-unsigned.hap`，35,597,260 字节，versionCode 279，unsigned，SHA-256 见同目录 `SHA256SUMS.txt` |
| 发布安全扫描 | 已确认跟踪源码和两个安装包均不包含 `Agents.md` 或本轮已知账户凭据 |

本轮未启动 iOS，未连接 NAS，未推送远端，也未发布 GitHub Release。当前没有 Android ADB 或 HarmonyOS ARM64 真机视觉证据。HarmonyOS HAP 未签名，需要有效签名后才能安装。Android 和 HarmonyOS 的布局、全屏图标边缘、系统字体回退、字幕裁切与低分辨率弹幕密度仍需在实体设备上确认。

## 2027-01-01 Miuix 第 8 批：实机截图问题返修

按用户手机截图逐条返修，并复查了第 7 批的改动。本节与前文冲突时以本节为准。

### 改动与原因

- **服务器行高亮**：按下和选中的底色改由 `.mx-split` 里的行按钮 `::before` 铺满整行（含右侧编辑按钮），不再只盖住左半边。见 `src/mobile/miuix/pages.css`。
- **一起听顶部**：房间内的 `.music-app-shell` 把 `--safe-top` 归零，状态栏高度只由房间顶栏让一次。导航固定 56px 高，图标统一为 40px 圆形。44px 最小高度不再作用于自带高度的小按钮，避免圆形被拉成竖椭圆。
- **手机横屏歌单**：歌单头部压成一行，“播放全部”并到右侧，播放条贴底，列表用滚动内边距避让播放条。歌曲列表必须继续自己滚动，因为分页哨兵以它为 `IntersectionObserver` 的根；改成外层滚动会一次加载完所有分页。`.song-search-box` 需要 `position: relative`，否则放大镜会跑到屏幕左边。
- **图标**：`src/mobile/miuix/icons.ts` 里 13 个手绘路径全部换成官方 Material Symbols Rounded（wght 500，`_f` 为实心）。`lucide-react` 已移除，`vite.config.ts` 和 `tsconfig.app.json` 把该名字指向 `src/mobile/miuix/lucide.tsx`，上游代码的导入不用改。新增上游图标时要在这个文件补映射，否则类型检查报错。弹幕开关使用矢量“弹”字。
- **音量键**：只切换静音。音量已经是 0 时取消静音会恢复到 1，否则点了没有声音。
- **字体**：`src/upstream/lib/app-fonts.ts` 的 `resolveFontChoice` 统一处理界面、字幕和弹幕字体。客户端只提供内置字体，旧存档里的系统字体会回到默认。Tailwind 的 sans、serif、mono 都指向 `--zv-font-family`。
- **弹幕**：`danmakuPolicy.ts` 的 `DanmakuLanes` 在发射前分配轨道，没有空位的弹幕直接丢弃，不再叠放。显示区域越小，同一轨道的间隔越大（100%、75%、50%、25% 对应屏宽的 5%、27%、49%、70%）。描边改用 `text-shadow`（`text-outline.ts`），行高 1.4，避免字形上下被裁。旋转或全屏后按当前进度重新排布。
- **字幕**：`layoutCues` 按实际行高排布，描边与弹幕共用同一实现。
- **语音面板**：禁言按钮使用麦克风图标，去掉重复的错误文字。
- **安卓字体**：沿用包内未修改的 `HarmonyOS_Sans_SC.ttf`，没有变化。

### 本轮验证

| 检查 | 结果与边界 |
| --- | --- |
| 类型检查与测试 | `npm run typecheck` 通过；14 组测试全部通过，其中维护回归 309/309、对齐 204/204、B站 98/98、piik 80/80 |
| 无头 Chrome（模拟数据） | 竖屏、横屏、深浅色截图检查；10 个页面未发现系统字体；旋转并全屏后 6 次采样最多 50 条弹幕，无重叠 |
| Android Debug APK | `release/miuix-ui-20270101-r2/ZViewer-Android-2.7.9-miuix-ui-r2-debug.apk`，62,487,039 字节，versionCode 279，SHA-256 见同目录 `SHA256SUMS.txt` |
| HarmonyOS Debug HAP | `release/miuix-ui-20270101-r2/ZViewer-HarmonyOS-2.7.9-miuix-ui-r2-debug-unsigned.hap`，56,231,488 字节，未签名，SHA-256 见同目录 `SHA256SUMS.txt` |

`login-session.test.mjs` 里有等待真实超时的用例，单文件约需 100 秒，不要因为久而判定卡死。

本轮没有在模拟器或实体设备上验收，未启动 iOS，未连接 NAS，未推送，也未发布 Release。弹幕流畅度、字体加载和全屏图标边缘仍需在手机上确认。

## 2027-01-01 Miuix 第 9 批：一起听全面屏、网易云页面与返回键

按用户手机截图返修一起听，并把网易云各页改成现有风格。本节与前文冲突时以本节为准。样式都在 `src/upstream/modules/music/music-ui.css`。

### 改动与原因

- **分区菜单点不开**：`.music-nav-tabs` 原来是 `overflow-x: auto`，菜单其实已经打开，只是被裁掉了。该容器必须保持 `overflow: visible`，`scripts/music-miuix-page.test.mjs` 有检查。
- **全面屏**：一起听房间不再留外边距，底色从状态栏铺到手势条。顶部安全区由 `.mobile-room-header` 让出，左右由 `.music-app-shell` 让出，底部由列表内边距和播放条让出。完整播放器打开时不走这套规则。
- **返回列表**：去掉黑框，改成平铺按钮。每日推荐在手机上也有这个按钮，原来进去后没有返回列表的入口。
- **网易云页面**：首页、私人漫游、每日推荐、云盘、我的音乐、搜索结果和轮播图详情共用 `.music-page-title`、`.music-chip`、`.music-primary-button`、`.music-round-button` 等类，不再使用网页端的英文标题、斜切和角标。切换分区时 `<main>` 按页面重新挂载，从顶部开始显示。
- **返回键**：弹层用 `hooks/useOverlayBack.ts` 登记到 `overlayBack` 返回栈。聊天、播放队列、更多操作、分区和账户菜单、搜索层、登录与视频弹窗都先关自己；音乐设置页回到首页，歌单详情回到列表；都关完后才询问离开房间。以后新增弹层要调用这个 hook，不要自己监听 `zviewer:native-back` 或 `mobile-room-back`。
- **音乐设置页**：原来正文只占半屏，横屏几乎看不到内容。现在由正文自己滚动并从播放条下方经过，每组一张卡片。
- **聊天弹层**：高度跟内容走，输入框下面不再有大块空白；底色用纯色档。
- **搜索层**：打开时隐藏下面的导航按钮，不再垫色带。

### 本轮验证

| 检查 | 结果与边界 |
| --- | --- |
| 类型检查与测试 | 类型检查通过；各组测试全部通过，其中维护回归 309/309、对齐 204/204、B站 98/98、piik 80/80 |
| 无头 Chrome（模拟数据） | 竖屏、横屏、深浅色截图；四个分区都能从菜单进入，无越界和控制台错误；9 种弹层或页面按返回键只关自己，最外层才询问离开房间 |
| Android Debug APK | `release/miuix-ui-20270101-r3/ZViewer-Android-2.7.9-miuix-ui-r3-debug.apk`，62,487,039 字节，versionCode 279 |
| HarmonyOS Debug HAP | `release/miuix-ui-20270101-r3/ZViewer-HarmonyOS-2.7.9-miuix-ui-r3-debug-unsigned.hap`，56,225,898 字节，未签名 |

SHA-256 见同目录 `SHA256SUMS.txt`。本轮没有在模拟器或实体设备上验收，未启动 iOS，未连接 NAS，未推送，也未发布 Release。EasyTier 组网代码本轮没有改动；鸿蒙 ARM64 包的真实组网仍需在手机上确认后才能发布。

## 2.8.0 发布（2027-01-01）

- 版本 2.8.0 / versionCode 280，包含第 1 至第 9 批 Miuix 界面、EasyTier 自动组网和登录修复。
- **一起听逐级返回**：`store.ts` 的 `returnStack` 记录离开时的页面、详情、搜索词和滚动位置。打开歌单、专辑、歌手、每日推荐用 `openMyDetail`，进入搜索和设置用 `pushPage`，两者都会留下返回记录；从菜单选分区用 `setPage`，会清空记录。返回统一走 `goBack`，没有记录时歌单详情退回列表，再往外才询问离开房间。不要再用“先写目标再 `setPage('mymusic')`”的旧写法，否则返回会落到歌单列表。
- 系统返回键由 `MusicAppShell` 登记；播放器盖在上面时先关播放器，弹层始终先于页面返回。回归在 `scripts/music-return-stack.test.mjs`。
- 验证：类型检查和各组测试通过；无头 Chrome 竖屏、横屏检查了首页→每日推荐、首页→歌单→专辑、设置、搜索的返回路径，首页滚动位置能恢复。界面由用户在 HarmonyOS 手机上查看过，返回改动之后没有再做真机验收；HarmonyOS 真机组网验收未完成。
- Android 正式包 52,872,240 字节，HarmonyOS 正式 HAP 56,206,626 字节，均已签名，SHA-256 见 `release/client-v2.8.0/SHA256SUMS.txt`。
