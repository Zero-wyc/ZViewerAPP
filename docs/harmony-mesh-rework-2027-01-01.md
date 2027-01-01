# HarmonyOS 自动组网返工测试记录

## 范围

- 工作树 `login-fix`
- 分支 `feat/harmony-mesh`
- 基线 `30fcd6d`
- 未修改主仓库、`batch3-fix` 或 `batch5-listen`
- 未推送

## 会话存储结论

可复现的仓库证据如下。

1. `git show 30fcd6d^:src/main.tsx` 没有原生会话快照恢复。
2. 返工计划记录该轮 A4a、A6a、A6b 通过，只有 A1 失败。
3. 当前 `30fcd6d` 的历史验收记录仍显示 A4a、A6a、A6b 通过，A1 失败。
4. 初次执行 `hdc list targets` 返回 `[Empty]`。启动本机模拟器后目标为 `127.0.0.1:5555`，但最终 arm64 HAP 安装被设备原始拒绝，错误是 `install parse native so failed` 和 `Abi type supported by the device does not match the Abi type configured in the C++ project`。

结论是没有证据证明第二份登录令牌能修复 A1。已移除 `MobileSessionStore`、原生桥动作和启动等待，保持网页 `localStorage` 为单一会话源。真实鸿蒙设备上的 A1 `ZV_FLUSH_MS=0` 与 `ZV_FLUSH_MS=8000` 对照仍未覆盖。

## 纯逻辑运行时检查

`scripts/harmony-mesh-runtime.test.mjs` 直接加载并执行 `EasyTierPolicy.ets`，覆盖以下行为。

- 方括号 IPv6 节点接受
- 缺少协议的节点补 `tcp://`
- 无效节点逐个丢弃并去重
- 网络名转小写
- 网络名和密钥去首尾空格
- TOML 生成和本机转发 ACL
- dispose、reopen、start 的状态迁移
- 缺少 native 导出时返回不支持

## ABI 与压缩

`test:packaging` 调用 `scripts/harmony-abi.mjs`。正式源码必须有
`ZV-HarmonyOS/entry/libs/arm64-v8a/libzvmesh.so`，并且不能有
`ZV-HarmonyOS/entry/libs/x86_64`。测试夹具真实创建 x86_64 库后，检查必须失败。

当前 HAP 中的 `libzvmesh.so` 是 ZIP method 0，大小约 15.4 MB。将该条目离线改为 deflate 的估算约 5.9 MB，但没有 API 26 目标设备上的加载、重启和后台恢复证据，因此 `compressNativeLibs` 显式保持 `false`。

## 最终原始结果

以下命令均在最终工作树代码上执行。

```text
npm run test:harmony
16 tests, 16 pass, 0 fail, exit 0

npm run test:packaging
12 tests, 12 pass, 0 fail, exit 0

npm run typecheck
exit 0

npm run test:maintenance
306 tests, 306 pass, 0 fail, exit 0

go test ./...  [native/bilicore]
core [no test files], mobile ok (cached), exit 0

ZV-Android\gradlew.bat :app:compileDebugJavaWithJavac
BUILD SUCCESSFUL, 57 actionable tasks, exit 0

ZV-HarmonyOS hvigorw assembleApp -p product=default -p buildMode=release --no-daemon
BUILD SUCCESSFUL in 9 s 753 ms, 42 tasks, exit 0

git diff --check
no output, exit 0
```

HAP 检查结果如下。

- 文件：`ZV-HarmonyOS/entry/build/default/outputs/default/entry-default-unsigned.hap`
- 大小：`35409654` bytes
- SHA-256：`097920D8D39EBA89ADBF15F5E5EBC0F45E5188CBF6FD7F99EECC9EA67CE45671`
- 包内 ABI：`libs/arm64-v8a/libzvmesh.so`
- `libs/x86_64`：不存在
- `libzvmesh.so` ZIP 条目：未压缩，`15419792` bytes

## auto-login 原文与未覆盖风险

在最终代码上执行了计划命令：

```text
ZV_MESH=1 node auto-login.mjs harmony 127.0.0.1:5555
```

第一次因环境没有注入测试账号，原始输出为 `Error: 缺少 ZV_USER / ZV_PASS`。注入工作区已有测试账号后，原始输出为 `Error: 没有调试端口`。启动本机 HarmonyOS Emulator 后，`hdc list targets` 返回 `127.0.0.1:5555`，重新安装最终 HAP 的原始输出为：

```text
error: failed to install bundle. code:9568347
error: install parse native so failed.
In the module named entry, the Abi type supported by the device does not match
the Abi type configured in the C++ project.
```

因此 A1、A7a、A7b 和切后台回前台没有在真实最终 HAP 上运行，也没有生成新的验收截图。为尝试完成模拟器流程，在同一最终源码上执行了临时 x86_64 bridge 构建。脚本先发现 Windows `bsdtar` 无法展开 EasyTier tarball 内的符号链接，已改为 ZIP 解压。随后又验证并修正了 GNU Rust wrapper、独立 Cargo workspace 和 EasyTier 路径。最后一次构建停在 `Updating crates.io index`，长时间无进展后按要求停止，未把临时 x86_64 库放入正式源码。

未覆盖风险是 API 26 目标设备上的真实自动登录、A1 两种写盘等待对照、A7a、A7b 和切后台回前台，以及压缩原生库后的加载与恢复。旧截图未作为本次证据。
