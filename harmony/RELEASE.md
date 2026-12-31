# DeepSeek Harness HarmonyOS v0.4.1 发布说明

**独立运行、手机优先的 DeepSeek Harness 鸿蒙移植版。**

## 基线

- 上游：`deepseek-ai/deepseek-harness` **v0.4.1-alpha.1**
- 提交：`c66d0951286d8351e85186dc50d660ae2703ba4c`
- 运行时：Node.js **v24.2.0**（`@fellow99/node-runtime@24.2.0`，arm64-v8a）
- 包名：`io.github.jackpengcoder.deepseekharness`
- 版本：`0.4.1`（`versionCode 401`）
- 设备类型：`phone, tablet, 2in1`（手机优先）

## 亮点

- 进程内完整 DSH 服务端 + Agent 核心 + 官方 Web UI（ArkWeb 同源加载），不依赖电脑或外部服务器。
- 默认 compat 形态（`--jitless --expose-internals` + 纯 JS fetch 垫片），不申请受限 JIT ACL。
- 默认直调工具模式 `standard`：`write` / `read` / `edit` / `apply_patch` / `web_fetch` 等进程内工具可用；`bash` / `pwsh` / PTC 子进程模式不可用，已禁用/隐藏。
- 进程内 `glob` / `grep` 工具替代外部 ripgrep 二进制。
- 默认工作区固定在应用沙箱 `Documents/deepseek-harness/default-workspace`。
- 一次性 launch token 仅保存在沙箱 marker；stdout 与 `server.log` 全程脱敏；Cookie 为 `HttpOnly; SameSite=Strict`。
- 390×844 手机视口验证：主页、侧边栏、对话、`write` 工具、进程内 `glob` + `grep`、会话持久化。

## 产物

- `deepseek-harness-harmonyos-unsigned.hap` — 未签名 HAP（约 182 MiB，bundleName `io.github.jackpengcoder.deepseekharness`）
- `deepseek-harness-harmonyos-unsigned.hap.sha256` — HAP SHA-256

> 附带的 HAP 为**未签名包**。安装前请在 DevEco Studio 中为 `io.github.jackpengcoder.deepseekharness` 勾选 **Automatically generate signature** 后重新构建并签名，详见 `harmony/README.md`。

## 验证

- 运行时哈希锁：`@fellow99/node-bridge@0.1.0` + `@fellow99/node-runtime@24.2.0`。
- 宿主载荷冒烟：Node v24.2.0 compat（`--jitless`）17/17 通过；JIT 形态 17/17 通过。
- 手机视口浏览器冒烟（390×844，Node v24.2.0 + Edge）：19/19 通过，截图见 `harmony/docs/screenshots/`。
- HAP 构建：`BUILD SUCCESSFUL`；HAP 静态校验通过（manifest、无受限 ACL、arm64 原生库哈希、载荷关键文件 SHA-256、变换与裁剪检查）。

## 已知限制

- 未连接实体鸿蒙手机/模拟器，真机 ArkWeb 行为待装机复验。
- 无 fork/exec / PTY / Shell；无 CUA / Office 原生转换 / 本地语音；图片附件归一化（sharp）不可用；不支持代理；仅 arm64-v8a。
