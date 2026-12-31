# DeepSeek Harness HarmonyOS（手机优先独立版）

[![harmonyos-hap](https://github.com/JackPeng-Coder/deepseek-harness-harmonyos/actions/workflows/harmonyos.yml/badge.svg?branch=harmonyos)](https://github.com/JackPeng-Coder/deepseek-harness-harmonyos/actions/workflows/harmonyos.yml)

把 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 移植到 HarmonyOS 的**独立运行版本**：不依赖电脑、不依赖外部服务器、不使用 Electron/Chromium。应用进程内加载真实的 Node.js v24.2.0（`@fellow99/node-bridge` + `@fellow99/node-runtime`），运行完整的 `dsh web` 服务端、Agent 循环、工具与会话持久化，再用系统 **ArkWeb** 同源加载官方 Web UI。

- 上游基线：`deepseek-ai/deepseek-harness` **v0.4.1-alpha.1**，提交 `c66d0951286d8351e85186dc50d660ae2703ba4c`
- 本仓库 fork：`JackPeng-Coder/deepseek-harness-harmonyos`，分支 **`harmonyos`**（默认分支）
- 目标设备：**phone → tablet → 2in1**（`deviceTypes: ["phone", "tablet", "2in1"]`，ABI `arm64-v8a`）
- 最低 / 目标 API：HarmonyOS 5.0.5 (17) / 6.1.1 (24)
- 包名：`io.github.jackpengcoder.deepseekharness`
- 应用版本：`0.4.1`（`versionCode 401`）
- 运行形态：默认 `compat`（Node `--jitless --expose-internals` + 纯 JS fetch 垫片），**不申请**受限 ACL `ohos.permission.kernel.ALLOW_WRITABLE_CODE_MEMORY`
- 发布产物（未签名 HAP，CI 构建）：[harmonyos-v0.4.1 Release](https://github.com/JackPeng-Coder/deepseek-harness-harmonyos/releases/tag/harmonyos-v0.4.1)（约 182 MiB，安装前需用 DevEco 签名）

> 这是第三方社区移植，与 DeepSeek AI 上游团队无关。许可证与第三方归属见 [NOTICE.md](NOTICE.md)。

| 手机主页 390×844 | 侧边栏 | 对话 | 工具调用（write + 进程内 glob/grep） |
| --- | --- | --- | --- |
| ![手机主页](docs/screenshots/mobile-home.png) | ![侧边栏](docs/screenshots/mobile-sidebar.png) | ![对话](docs/screenshots/mobile-chat.png) | ![工具调用](docs/screenshots/mobile-tool.png) |

## 手机优先改了什么

DeepSeek Harness 的 Web UI 本身已经具备窄屏布局（抽屉侧边栏、单列对话、底部输入框），因此移植重点在**让完整的 DSH 运行时在鸿蒙应用沙箱里真正跑起来**，并补齐手机端交互：

| 能力 | 说明 |
| --- | --- |
| 进程内 Node 运行时 | `@fellow99/node-runtime@24.2.0`（`libnode.so`，ABI 137）+ `@fellow99/node-bridge@0.1.0`，由 ArkTS `NodeRuntime.start()` 在应用进程内启动；服务只监听 `127.0.0.1` 的随机端口 |
| 无 JIT 权限的 compat 形态 | HarmonyOS 沙箱默认没有可写可执行页；`--jitless` 下 `WebAssembly` 不存在，Node 24.2 自带 undici 的 WASM llhttp 会报 `WebAssembly is not defined`。载荷内的 `jitless/` 在导入 DSH 前封印 `node:http/https` 的惰性 undici getter，并用 `node:http/https` 实现纯 JS 的 `fetch` / `Headers` / `Request` / `Response` / `FormData` / `Blob` / `File` 垫片 |
| 无原生插件依赖 | 上游 `dsh-app-boot` 通过原生 N-API 插件 `node-addon-require-builtin` 访问 Node 内部 ESM/CJS 加载器，会话持久化又通过 `@deepseek-ai/node-addon-system/flock` 加载 POSIX 原生 `flock`。鸿蒙无法加载 glibc/musl 原生插件：前者替换为纯 JS 实现并让 Node 以 `--expose-internals` 启动；后者替换为单进程 no-op（每个鸿蒙应用只有一个进程内 DSH 运行时，进程内写声明已互斥） |
| 默认 Agent 模式改为直调工具 | 上游默认 preset 是 `ptc`，其 `run_code` 工具会为每个会话**启动子 Node 进程**；鸿蒙应用沙箱不能 fork/exec 外部二进制。`harmony.patch.yml` 把默认模式改为 `standard`，模型直接调用 `write` / `read` / `edit` / `apply_patch` / `glob` / `grep` 等进程内工具；PTC preset 在载荷中标记为 `availability: hidden` |
| 禁用不可用的 Shell 工具 | `standard` preset 中 `bash` / `pwsh` 在鸿蒙载荷里被禁用，避免模型调用必然失败的 PTY/子进程能力 |
| 进程内 `glob` / `grep` | 上游搜索依赖随包的 `ripgrep` 外部二进制。本移植附带 `@deepseek-ai/dsh-harmonyos-tools`（`harmony/plugins/dsh-harmonyos-tools`），用 Node `fs` 实现同名 `glob`、`grep` 工具（跳过 `.git` / `node_modules`，有界遍历与结果上限），无需任何子进程 |
| 沙箱内默认工作区 | 上游通过 `xdg-user-dir` / PowerShell / osascript 查找系统“文档”目录，这些外部命令在鸿蒙沙箱不可用。overlay 把 `workspace-controller.documentsDirectory` 设为 `$HOME/Documents`，默认工作区落在 `<filesDir>/Documents/deepseek-harness/default-workspace`，完全位于应用沙箱 |
| 文件权限模式 | 上游 `workspace-write` 通过 bwrap / Landlock 启动器限制文件写入，这些机制在鸿蒙应用沙箱内不可用。overlay 与启动环境把 DSH 权限设为 `danger-full-access` / `approval: never`：**鸿蒙应用沙箱本身**就是隔离边界，文件工具被限制在应用私有目录内（且 Shell 已禁用） |
| 本机服务安全边界 | 仅监听 `127.0.0.1` 随机端口；`dsh web` 每次启动生成一次性 launch token，Node 宿主入口把它写入沙箱内的 `ready` marker，并对 stdout / `server.log` 中的 token 做脱敏；ArkWeb 打开带 token 的 URL 后，服务端换取 `HttpOnly; SameSite=Strict` Cookie 并 303 跳转到 `./`，地址栏不保留 token |
| 手机交互 | ArkWeb `KeyboardAvoidMode.RESIZE`（键盘弹出时压缩 WebView，输入框不被遮挡）；系统返回手势优先回退 WebView 历史；`<input type=file>` 通过 `onShowFileSelector` 桥接到系统 `DocumentViewPicker`；非本机 http(s) 主框架跳转交给系统浏览器；`metaViewport` 关闭桌面概览缩放；跟随系统深浅色 |
| 构建期裁剪 | 从 npm 生产安装的 650 MB 依赖中移除 Windows/macOS 原生包（LibreOffice、CUA、node-pty、sherpa-onnx、sharp、ripgrep 二进制、koffi 等）、source map、类型声明与源码目录，载荷约 **135.0 MB**（13,751 个文件）；HAP 约 **182 MiB** |

## 架构

```text
┌───────────────────────── HarmonyOS 应用进程 ─────────────────────────┐
│ ArkTS (EntryAbility / Index / DshRuntime / Payload / HostCaps)       │
│   ├─ NodeRuntime.start()       系统返回 / 文件选择 / 外链 → 系统浏览器 │
│   ├─ 文件邮箱 host-mailbox（可选宿主能力）                             │
│   └─ 读取 <filesDir>/payload/server.ready.json（port + 一次性 URL）    │
│                              │                                       │
│ @fellow99/node-bridge (libnode_bridge.so) ── dlopen ──► libnode.so    │
│   └─ Node v24.2.0 (--jitless --expose-internals)                     │
│        └─ payload/dsh-server.js（Node 宿主入口）                       │
│             ├─ 沙箱环境（HOME / DSH_HOME / TMPDIR / NO_PROXY）         │
│             ├─ 删除惰性 fetch 全局 → 安装 jitless 纯 JS 垫片           │
│             ├─ stdout 嗅探 "dsh web: http://127.0.0.1:<port>/..."     │
│             │    → 写 marker、脱敏 token、打印 ARK_SERVER_READY        │
│             └─ import @deepseek-ai/dsh/lib/bin.js → runCli()         │
│                  └─ dsh web --patch harmony.patch.yml                 │
│                       --no-open --host 127.0.0.1 --port 0             │
│                              │ 同源 loopback + 一次性 token/Cookie     │
│                              ▼                                       │
│ ArkWeb <Web> ── 官方 DeepSeek Harness Web UI（390px 手机宽度可用）      │
│   ├─ 对话 / 会话历史 / 模型选择 / 设置 / 插件页面                       │
│   ├─ 默认 standard preset：write / read / edit / glob / grep / ...    │
│   └─ 会话 JSONL、工作区、凭据、缓存全部位于 <filesDir>/dsh             │
└──────────────────────────────────────────────────────────────────────┘
```

### 沙箱数据目录

- `<filesDir>/dsh/profiles/web/`：DSH `web` profile 配置（含 `cordis.patch.yml`）
- `<filesDir>/dsh/sessions/`：压缩的会话日志（`session.v4.jsonl.zstd`）
- `<filesDir>/dsh/storages/`：工作区注册表、会话投影缓存等
- `<filesDir>/dsh/.credentials.yaml`：模型 API Key 等凭据（仅应用沙箱内）
- `<filesDir>/Documents/deepseek-harness/default-workspace/`：默认项目工作区
- `<filesDir>/logs/server.log`、`<filesDir>/payload/node.log`：宿主与服务端日志（不含 token）
- `<filesDir>/payload/server.ready.json`：一次性本机 URL（含 token，仅沙箱内）
- `<filesDir>/payload/node-mode.json`：本次启动的 Node 模式与 ACL 探测记录

## 目录

```text
harmony/
├── AppScope/                  应用级配置（包名、版本、图标）
├── entry/                     HAP 主模块
│   ├── src/main/ets/
│   │   ├── entryability/      EntryAbility：返回手势、加载页面
│   │   ├── pages/Index.ets    启动/错误界面 + ArkWeb 装配（键盘、文件选择、外链）
│   │   ├── app/               DshRuntime 启动编排、Payload 探测、WebBack
│   │   ├── common/            BuildConfig、NodeMode（含 --expose-internals）、Ports、日志
│   │   └── host/              Node ↔ ArkTS 宿主能力（权限、外链、应用信息）
│   └── src/main/resources/resfile/dsh/   构建生成的运行时载荷（gitignored，仅 README 入库）
├── payload/                   Node 宿主入口、lib、纯 JS compat 层、node-bridge bootstrap、overrides
├── plugins/dsh-harmonyos-tools/   进程内 glob / grep 工具插件
├── scripts/                   collect / smoke / mobile-smoke / verify-hap / verify-runtime
├── docs/screenshots/          390×844 手机视口截图与冒烟结果
├── runtime.lock.json          libnode.so 大小/SHA-256 锁定
├── oh-package.json5           ohpm 运行时双包（版本钉死）
├── hvigorfile.ts              签名材料注入（无材料时产出未签名 HAP）
└── README.md
```

## 载荷装配（`scripts/collect-dsh.mjs`）

`node scripts/collect-dsh.mjs --apply` 会：

1. 在临时 staging 目录执行 `npm install @deepseek-ai/dsh@0.4.1-alpha.1 --ignore-scripts --omit=dev`（也可用 `--npm-dir <已有安装目录>` 复用已有 `node_modules`）；
2. 裁剪宿主原生/平台包与开发文件：LibreOffice、CUA Windows、node-pty、sherpa-onnx、sharp 平台包、ripgrep 二进制、koffi 平台包、source map、`.d.ts`、`src` 等；
3. 应用 HarmonyOS 变换：
   - `node-addon-require-builtin` → `--expose-internals` JS 垫片；
   - `@deepseek-ai/node-addon-system/lib/flock.js` → 单进程 JS 实现（不加载原生 flock）；
   - `dsh-web-app/cua.patch.yml` → `[]`（移除 CUA 行）；
   - `presets/ptc.patch.yml` → `availability: hidden`；
   - `presets/standard.patch.yml` → 禁用 `tool-bash` / `tool-pwsh`，把 `tool-fs-search` 替换为 `@deepseek-ai/dsh-harmonyos-tools`；
   - 复制 `payload/dsh-server.js`、`payload/harmony.patch.yml`、`payload/lib`、`payload/jitless`、`bootstrap.js`、`host.js` 与本地搜索插件；
   - 在 `dsh-web-app/package.json` 声明本地插件依赖，使 profile runtime resolution 能解析它；
4. 写入 `manifest.json`（基线、裁剪统计、变换清单、关键文件 SHA-256）与 `README.md`，再原子替换 `entry/src/main/resources/resfile/dsh/`。

不传 `--apply` 时只做 dry-run 审计并清理 staging。

## 构建

### 依赖

- Node.js 24（构建脚本与宿主冒烟；精确复现设备运行时请用 Node **v24.2.0**）
- HarmonyOS Command Line Tools **6.1.1.x**（内含 API 24 SDK、hvigor、ohpm；本机验证使用 6.1.1.460）
- JDK 17（`hvigor` 打包 `PackageHap` 时需要 `java` 在 `PATH` 中）
- ohpm 可访问 `https://ohpm.openharmony.cn`，npm 可访问 `https://registry.npmjs.org`

### 一键步骤（在 `harmony/` 目录执行）

```bash
ohpm install
node scripts/verify-runtime.mjs
node scripts/collect-dsh.mjs --apply     # 首次约 3 分钟（npm install + 裁剪）
node scripts/smoke-node24.mjs            # 宿主机 --jitless 冒烟（17 项）
node scripts/smoke-node24.mjs --jit      # 可选：JIT 形态冒烟
```

手机视口 Web 冒烟（需要 Playwright Core + Chromium/Edge）：

```bash
npm install --no-audit --no-fund --ignore-scripts
npx playwright-core install chromium     # 或设置 BROWSER_PATH 指向本机 Edge/Chrome
node scripts/mobile-web-smoke.mjs        # 390×844，19 项；截图写入 docs/screenshots/
```

Windows PowerShell 下构建 HAP（按本机路径替换）：

```powershell
$env:JAVA_HOME = 'D:\oh-tools\jdk\jdk-17.0.21.1+2'
$env:DEVECO_SDK_HOME = 'D:\oh-tools\clt-extract\command-line-tools\sdk'
$env:DEVECO_NODE_HOME = 'D:\oh-tools\clt-extract\command-line-tools\tool\node'
$env:PATH = "$env:JAVA_HOME\bin;$env:DEVECO_NODE_HOME;D:\oh-tools\clt-extract\command-line-tools\bin;$env:PATH"

cmd /c "cd /d <repo>\harmony && hvigorw.bat assembleHap --mode module -p product=default -p buildMode=debug --no-daemon"
node scripts/verify-hap.mjs
```

产物：`entry/build/default/outputs/default/entry-default-unsigned.hap`（未配置签名材料时为未签名 HAP）。

> 在 Windows 宿主上跑 `mobile-web-smoke.mjs` 时，DSH 的 Windows 专用文件/进程辅助代码会加载 `koffi`；载荷默认已裁剪该原生包。请把 `DSH_KOFFI_WIN_DIR` 指向任意 npm 安装里的 `@koromix/koffi-win32-x64` 目录（例如另一次 `npm install` 的产物），脚本会在测试期间临时借用并在结束后自动移除。CI 的 Linux 环境不需要。

## 签名与安装

仓库不包含任何签名材料。未签名 HAP 不能直接安装到真机，最简单的方式：

1. 用 DevEco Studio 打开 `harmony/` 目录；
2. `File → Project Structure → Project → Signing Configs`，勾选 **Automatically generate signature**（需登录华为开发者账号并连接真机/模拟器）；
3. 连接手机（开启开发者模式与 USB 调试），在 DevEco 中运行，或执行 `hvigorw assembleHap` 生成已签名 HAP 后 `hdc install entry-default-signed.hap`。

也可以复制 `signing.debug.local.json.sample` 为 `signing.debug.local.json` 填入 DevEco 生成的调试签名材料，或通过环境变量 `CERTPATH / STORE_FILE / PROFILE / KEY_ALIAS / KEY_PASSWORD / STORE_PASSWORD / SIGN_ALG` 注入。签名材料已被 `.gitignore` 忽略，请勿提交。

首次启动会在应用内显示阶段进度（准备沙箱 → 检查载荷 → 启动 Node → 等待本地服务 → 加载界面），通常 5–15 秒；失败会显示原因与诊断，不会白屏。首次使用流程：关闭“预览版说明” → 在“开始使用”里点“添加 API Key”（或登录 DeepSeek 账号）→ 若主页显示“选择工作区”，点开并选择“默认工作区”即可开始对话；之后启动会自动选中。

## 验证（本机已执行）

以下验证在 Windows 构建机完成，**没有实体鸿蒙手机/模拟器连接**（`hdc` 未发现设备），因此 ArkWeb 在真机上的最终表现仍需装机复验；宿主侧使用真实 Node **v24.2.0**（与设备 `libnode.so` 同版本）与真实载荷进行等价验证。

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 运行时锁 | `node scripts/verify-runtime.mjs` | `@fellow99/node-bridge@0.1.0 + @fellow99/node-runtime@24.2.0`；`libnode.so` 126,809,264 B，SHA-256 与 `runtime.lock.json` 一致 |
| 载荷装配 | `node scripts/collect-dsh.mjs --apply`（完整 npm install，非复用缓存） | 13,751 个文件 / 135.0 MB（Windows 本机与 Linux CI 结果一致）；裁剪 23,570 个文件（Windows 514.6 MB / Linux CI 576.8 MB，后者含 241.5 MB LibreOffice Linux 包）；7 项 HarmonyOS 变换全部生效 |
| Host 冒烟（手机默认 compat） | `node scripts/smoke-node24.mjs`（Node v24.2.0） | **17/17 通过**：ready marker、`ARK_SERVER_READY`、token 不出现在 stdout/server.log、401 拒绝、303 + HttpOnly/SameSite Cookie、Web UI 外壳/入口脚本/5 MB 客户端插件包、DSH profile 与 workspace 存储、manifest |
| Host 冒烟（JIT 形态） | `node scripts/smoke-node24.mjs --jit` | **17/17 通过**（compat 层在 JIT 下自动跳过，原生 fetch 保持可用） |
| 手机视口 Web 冒烟 | `node scripts/mobile-web-smoke.mjs`（Node v24.2.0 + Edge，390×844，DPR 2，触摸） | **19/19 通过**：加载/无横向溢出/标题/URL 去 token、添加 API Key、选中模型、侧边栏、文本对话、`write` 工具写文件、进程内 `glob` + `grep` 搜索、Shell 工具已禁用、会话持久化、默认工作区在沙箱内、无页面错误；截图与结果见 `docs/screenshots/` |
| HarmonyOS 构建 | `hvigorw.bat assembleHap ... --no-daemon` | `BUILD SUCCESSFUL in 37 s 369 ms`，产出未签名 HAP **182.0 MiB**（190,846,910 B，13,700 个 ZIP 条目，SHA-256 `d0167f777c83df5f…`） |
| HAP 静态检查 | `node scripts/verify-hap.mjs` | **通过**：bundleName、版本、`deviceTypes = ['phone','tablet','2in1']`、无受限 JIT ACL、4 个 arm64 原生库且 `libnode.so` 哈希与锁一致、13,684 个载荷文件、manifest 13 项关键 SHA-256 与 HAP 内文件一致、CUA 置空、PTC 隐藏、standard preset 使用进程内搜索并禁用 Shell、JS internals/flock 垫片生效、无外来原生二进制 |
| GitHub Actions CI | `harmonyos-hap` workflow（ubuntu-24.04，Node 24.22.3，setup-ohos 6.1.1.280） | 全部步骤通过：runtime lock → 完整 npm install/裁剪 → host smoke → 手机视口浏览器 smoke → `hvigorw assembleHap` → `verify-hap` → 上传未签名 HAP；tag `harmonyos-v0.4.1` 自动发布 Release（CI 产物约 182 MiB） |

移动 Web 冒烟覆盖的真实链路：ArkWeb 等价浏览器打开一次性 token URL → 服务端 303 换取 Cookie → 官方 Web UI 挂载 → 添加 mock API Key → 模型自动选择 → 发送消息 → `write` 写入 `<filesDir>/Documents/deepseek-harness/default-workspace/harmony-note.txt` → 进程内 `glob` 找到该文件 → 进程内 `grep` 命中内容 → 会话写入 `<filesDir>/dsh/sessions/`。结果摘要见 [docs/screenshots/mobile-smoke.json](docs/screenshots/mobile-smoke.json)。

## 可选：启用 JIT 形态

默认 `compat` 形态无需受限 ACL，足以完成对话、文件读写、编辑、进程内 glob/grep 与 Web 工具。若确实需要原生 JIT（以及 WebAssembly）：

1. 签名 Profile 为包名 `io.github.jackpengcoder.deepseekharness` 获批受限 ACL `ohos.permission.kernel.ALLOW_WRITABLE_CODE_MEMORY`（`system_basic` 级，需要华为审核配置 Profile，普通调试签名默认没有）；
2. 在 `entry/src/main/module.json5` 的 `requestPermissions` 增加该权限并添加对应 `definePermissions`；
3. 在 `entry/src/main/ets/common/BuildConfig.ets` 把 `NODE_MODE` 改为 `'jit'` 后重新构建 HAP；
4. 未获 ACL 却使用 JIT 形态会在启动时触发 `SIGTRAP`，不要在不具备 ACL 的设备上切换。

即使启用 JIT，PTC preset 仍被隐藏、Shell/CUA/Office 原生能力仍不可用（鸿蒙沙箱限制与 JIT 无关）。

## 已知限制

- **未在实体手机上运行**：本环境没有鸿蒙真机/模拟器。已完成真实载荷的 Node v24.2.0 宿主冒烟、手机视口浏览器冒烟与 HAP 编译/静态校验；真机 ArkWeb 对 `127.0.0.1` Cookie、软键盘、文件选择器与厂商省电策略的最终表现需要装机复验。
- **不能 fork/exec、PTY 或运行外部二进制**：`bash` / `pwsh` 工具已禁用；`glob` / `grep` 由进程内 JS 实现替代（不是完整 ripgrep 语法，跳过 `.git` / `node_modules`，单文件上限 1 MiB，结果上限 200）；依赖外部命令的 MCP/插件、Office/LibreOffice 转换、CUA 电脑控制、本地语音输入不可用。
- **PTC 模式不可用**：默认 `standard`（直调工具）；PTC 的 `run_code` 需要子进程，已隐藏。`standard` 在 UI 中显示为“传统模式”。
- **附件图片处理**：`sharp` 原生包被裁剪，文本/代码类附件可正常上传，图片附件可能无法完成缩放/EXIF 归一化；WebView 文件下载/导出未接入 ArkWeb `WebDownloadDelegate`。
- **默认工作区首次选择**：全新 DSH home 首次加载时默认工作区异步创建，若主页仍显示“选择工作区”，从下拉菜单选“默认工作区”即可；之后启动会自动选中。
- **单进程 Node 生命周期**：`node::Start` 每进程只能调用一次；服务崩溃或启动失败需彻底关闭应用再打开。应用退到后台后进程内 Node 随应用被冻结或回收，不提供常驻守护能力。
- **仅 arm64-v8a**：`@fellow99/node-runtime@24.2.0` 只提供 arm64 运行时，不覆盖 x86 模拟器。
- **网络代理**：compat 形态的 fetch 垫片不实现 HTTP 代理；模型请求直连 `DEEPSEEK_BASE_URL`（默认官方 API）。如需代理，请使用支持 WebAssembly 的 JIT 形态并在启动环境配置代理。
- **Web 搜索/抓取**：`web_fetch` 使用进程内 fetch 垫片可工作；`web_search` 依赖 DeepSeek 搜索端点与对应凭据。

## 许可

本移植目录及对上游的修改以 MIT 许可发布（与 DeepSeek Harness 上游一致）。第三方归属见 [NOTICE.md](NOTICE.md)，上游许可证见仓库根目录 `LICENSE`。
