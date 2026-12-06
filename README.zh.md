# deepseek-harness-app

[English](README.md) | 简体中文

[![CI](https://img.shields.io/github/actions/workflow/status/ChanceFlow/deepseek-harness-app/ci.yaml?label=CI&logo=github)](https://github.com/ChanceFlow/deepseek-harness-app/actions/workflows/ci.yaml)
[![Release](https://img.shields.io/github/v/release/ChanceFlow/deepseek-harness-app?include_prereleases&label=release)](https://github.com/ChanceFlow/deepseek-harness-app/releases)
[![React Native](https://img.shields.io/badge/React%20Native-0.88-61DAFB?logo=react&logoColor=white)](https://reactnative.dev)
[![Expo](https://img.shields.io/badge/Expo-58-000020?logo=expo&logoColor=white)](https://expo.dev)
[![Platform](https://img.shields.io/badge/platform-Android%20%7C%20iOS-3DDC84?logo=android&logoColor=white)](#deepseek-harness-app)
[![License: MIT](https://img.shields.io/github/license/ChanceFlow/deepseek-harness-app)](LICENSE)

基于 React Native 与 Expo 开发的 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)
（`dsh`）客户端。它连接运行在你电脑上的**未经修改的 `dsh web` 主机**，并用
WebView 渲染主机自己的 Web 客户端——每个已配置主机一个页面——因此完整的 agent
界面原样随行：对话记录、审批与提问、工作区、模型、目标、子代理、插件、定时任务、
终端与文件预览，语言也由主机页面自行决定。

外壳自己新增的部分是：回合结束或等待你处理时弹出的 Android 通知、设备本地的主机
注册表、在有任务进行时保持事件 socket 存活的前台保活服务，以及一套自己的设置界面
（含主机编辑与设备本地错误日志）。页面里不注入任何东西，也没有 JavaScript 桥。

## 快速开始

### 1. 安装 APK

从 [发布页](../../releases) 获取最新 APK：

- **`v<semver>`** — 稳定版。
- **`dev`** — 滚动预发布版，每次合入 `master` 都会刷新，是尝鲜最新功能最快的途径。

```sh
adb install dsh-android-<version>-arm64-v8a.apk
```

每个发布按 ABI 各出一个包——native 库就是全部体积，而一台手机只会用其中一个：

| APK | 装在哪 |
|---|---|
| `-arm64-v8a` | 2017 年之后的所有手机（拿这个） |
| `-armeabi-v7a` | 更早的 32 位手机 |
| `-x86_64` | 模拟器与 Chromebook |

每个 APK 都有自己的 `.sha256` 校验文件。WebView 引擎随平台提供，因此一个 APK
就是 React Native 外壳本身，没有额外需要下载安装的运行时。Android 构建通过仓库内
提交的 Expo config plugin 内嵌 Cronet，不依赖 Google Play Services，去 Google 化的
设备也能用。

### 2. 在电脑上启动主机

应用连接的是原生 `dsh web` 服务——无需插件、无需补丁：

```sh
npx @deepseek-ai/dsh web --port 3080
```

### 3. 连接主机

`dsh web` 只监听 loopback——这是上游出于安全的刻意决定，因为 agent 可以执行代码：
`dsh web` 会直接拒绝 `--host 0.0.0.0`（“会把远程代码执行暴露到网络上”）。dsh 没有
面向局域网的模式，所以发布 APK 内置 `http://127.0.0.1:3080`，你需要把这条 loopback
端口转发到运行 dsh 的电脑上：

| 场景 | 做法 |
|---|---|
| **USB 连接手机或模拟器** | `adb reverse tcp:3080 tcp:3080` —— 一条命令，应用即可连接。 |
| **不用 adb 的模拟器** | 用 `DSH_BASE_URL=http://10.0.2.2:3080` 自建 APK，这是模拟器访问宿主机 loopback 的专用路由。 |
| **其他任何可达端点** —— 隧道、第二台机器 | 直接在应用里把它加为另一台主机，再用「测试连接」弄清失败原因。 |

> 主机只对 loopback 连接开放设置面，因此外壳里渲染的主机设置页也需要同样的端口转发。

外壳自己的设置不随主机切换：外观（跟随系统、浅色、深色、纯黑）、语言（跟随系统、
English、简体中文）、通知偏好，以及后台连接开关都存在设备本地。

### 4. iOS（开发者构建）

TypeScript 外壳与两个 native 模块（`dsh-host-core`、`dsh-webview-ext`）都有 iOS
实现。发布渠道只有 Android；iOS 需用 Xcode 从源码构建：

```sh
pnpm --dir mobile install
pnpm --dir mobile run ios
```

iOS 设备没有 `adb reverse`，请指向模拟器或设备可达的主机 URL（端口转发、隧道，
或下面的网关）。iOS 会限制后台网络活动：会话只在应用保持打开时维持连接，设置页
也如此说明。

## 远程访问（网关）

`adb reverse` 是设备上的开发路径：一条命令就能通过 USB 访问同一台机器上的
`dsh web`。它不是唯一的进入方式。要跨网络访问主机，把
[dsh-go-gateway](https://github.com/ChanceFlow/dsh-go-gateway) 放在 `dsh web`
前面：它逐字节转发 HTTP 与 WebSocket，并把请求的 `Host` 改写为 loopback，因此
dsh 的可达性围栏无需任何改动即可通过。

把应用指向网关的公网 origin 即可，不需要别的：它就是一个普通 base URL
（`https://<host>:<port>`），没有路径前缀，也没有凭据输入框。客户端本身不做认证
——网关是否要求认证是网关自己的部署选择（`gateway.json`、`auth.modes`）。使用
自签名或内部 CA 证书的网关需要按主机打开应用里的**信任此主机的证书**（主机 → 编辑）；
对自己不掌控的主机请保持关闭。

客户端只按 base URL 的 **origin** 解析请求路径，因此部署必须把网关暴露在自己
主机或端口的根路径下，不能挂在路径前缀后面。

## 多主机

一个应用，多个 dsh 主机：浮动主机抽屉维护一份设备本地注册表——随时添加、切换。
每个已配置主机各占一个 WebView；页面并排放在一条横向轨道上，切换是平移轨道而不是
重新加载页面。最多三个页面保持温热（当前主机加两个相邻主机），超出预算的页面在你
下次选中时从自己的 URL 重新加载。全新安装时注册表以构建期 URL 为种子，所以在你
添加第二台主机（笔记本、构建机、隧道连接的远程 dsh）之前，一切如常。

主机编辑器会校验 base URL，可以只停用而不删除主机，可以按主机信任内部 CA 证书，
也可以探测地址。探测通过应用真实的传输层发一个 RPC，区分不可达地址、不受信任的
证书、要求凭据的部署、不是 dsh 的服务，以及意料之外的应答——于是拼写错误读起来
就是拼写错误，而不是空会话列表。

## 功能一览

- **主机自己的完整 Web 客户端，原样呈现** — 页面由 `dsh` 提供并随其版本演进：
  对话与实时运行、审批与提问、计划审阅、工作区、模型与提供商、目标、子代理与团队、
  插件、定时任务、终端、文件预览，以及主机自己的设置。升级 `dsh` 即更新界面，无需
  更新应用；不注入、不改样式。
- **每个主机一个 WebView** — 每个启用主机都是横向轨道上的一个页面，切换只是平移，
  不是重新加载。页面池最多保留三个存活页面以约束内存，被释放的主机在重建时重载。
- **浮动主机抽屉（`2c`）** — 页面上的 32×4 拖柄打开一个高 96 px 的抽屉，抽屉浮在
  页面之上：打开它不会向任何 WebView 写入布局，页面不重排，阅读位置也不丢失。气泡
  显示主机身份、可达性与活跃/休眠状态；设置球打开应用自己的界面。
- **通知** — 应用在后台时，回合结束会发出 Android 通知；在前台时则弹出可点击的
  toast。会话开始等待审批、提问或计划审阅时也会通知，进行中的任务通知跟随同一份
  会话名册折叠。外壳无法得知页面正在显示哪个会话，因此没有“正在看”的会话，每个
  完成的回合都会提示。点击会带着发出通知的主机打开应用。
- **有任务在飞时保活** — 存在 running 或等待用户的根会话时，前台服务持有一把
  局部唤醒锁，让 Android 在锁屏后冻结缓存进程也杀不掉事件 socket；最后一个会话
  落定 30 秒后停止。一键申请电池优化豁免，让系统在熄屏时不要掐断连接。
- **带真实编辑器的多主机注册表** — 添加、重命名、URL 编辑、启用/停用、删除与
  按主机信任自签名/内网 CA 证书，都在设置球后面。
- **设备本地错误日志** — 应用记录警告、错误、致命崩溃、上一个进程的异常退出和
  它最后的大型 RPC；设置里的一行打开查看器，支持级别过滤、复制、Markdown 导出与
  清空——发布版同样可用。
- **本地化的外壳文案** — 主机页面用自己的语言；抽屉、主机编辑器、设置、权限询问
  与通知文案支持英文和简体中文。
- **失败面** — 抽屉圆点指明不可达主机，主机编辑器的探测说明原因，页面自行绘制它的
  加载错误，渲染进程死亡也能在不拖垮应用的情况下恢复。

## 协议兼容性

上游 dsh 仓库以 git submodule 形式钉在 [`reference/deepseek-harness`](reference/)
下的一个官方提交——当前是 **`dsh-v0.2.2-rc.1`**
（[钉版本与契约文件映射](reference/README.md)）。dsh 正在快速迭代且有破坏性变更：
本客户端只追踪这一个钉死的契约，请勿假设与其他 dsh 版本协议兼容。目前覆盖钉死源码树
注册的 184 个 unary Remote 方法中的 5 个，另有 3 条 mux stream——精确的可机读计数、
未接线余量（由主机页面自己调用）见
[docs/spec.md §4.6](docs/spec.md#46-wire-coverage)，两者的一致性由 `verify_wire_pin`
门禁守护；该门禁同时比对两个客户端注册表与钉死源码树。

## 模块边界

React Native 工作区位于 `mobile/` 下：

```text
mobile/src/domain          中性模型：主机注册表、会话、通知折叠。纯 TypeScript。
mobile/src/adapter         唯一理解 dsh 线上协议的层。
mobile/src/platform        native 接缝：Expo 模块、受信 TLS、通知、诊断。
mobile/src/state           MMKV 支撑的 Zustand store，每个都可用注入工厂构造。
mobile/src/notifications   通知管线：检测器、中心、协调器与文案。
mobile/src/runtime         装配层：boot、provider、hooks。adapter 之上唯一导入它的层。
mobile/src/shell           WebView 外壳：页面轨道、2c 浮动抽屉、拖柄、设置球。
mobile/src/screens         设置、主机编辑表单、错误日志查看器。
mobile/src/theme           生成的 token 表，以及调色板、圆角、字号与动效尺度。
mobile/src/i18n            en.json / zh.json 词典与语言解析。
mobile/modules             native Expo 模块：dsh-host-core、dsh-webview-ext（Kotlin/Swift）。
mobile/plugins             Expo config plugin：Android 构建契约。
```

`domain` 不导入 React Native、Expo、Zustand、MMKV 或 dsh 类型；adapter 之上的
每一层只使用 domain 类型，所有线上协议知识都隔离在 `adapter` 边界之后，由
`scripts/check_ts_boundaries.py` 强制。

## 开发

```sh
git clone --recurse-submodules https://github.com/ChanceFlow/deepseek-harness-app.git
pnpm --dir mobile install          # Node 24.22.3 + pnpm；安装 native 模块
adb reverse tcp:3080 tcp:3080      # 设备 loopback 3080 -> 宿主机的 dsh
pnpm --dir mobile run android      # expo run:android，需要一台设备
```

构建期默认主机是 `http://127.0.0.1:3080`；构建或运行时可用 `DSH_BASE_URL` 环境变量
覆盖（仅模拟器可用的 `10.0.2.2` 路由见 [§连接主机](#3-连接主机)）。`app.config.ts`
把 `DSH_APP_VERSION`、`DSH_BUILD_NUMBER`、`DSH_SOURCE_COMMIT`、`DSH_SOURCE_REPO`
与调试遥测设置打进构建，发布流水线负责提供它们。

Expo prebuild 从 `app.config.ts` 与仓库内提交的 config plugin 生成
`mobile/android/` 与 `mobile/ios/`。不要手改生成出来的工程：签名、按 ABI 拆分、
权限、网络安全配置、启动图标资源与 Cronet 传输都由
`mobile/plugins/withDshAndroidBuild.ts` 写入，重新 prebuild 会覆盖手改。
`mobile/.dsh-upstream/` 下生成的 dsh 声明与运行时 bundle 同样是可丢弃的：
`pnpm --dir mobile run prepare:upstream` 会从钉死的 submodule 重新生成。

Android 的 RPC 流量走 React Native 网络栈与插件装入的内嵌 Cronet：HTTP/2，并尝试
HTTP/3（QUIC），不依赖 Google Play Services。引擎以
`dsh-android/<version> http3` 标识自己，因此 HTTP/3 的采用情况可以直接从网关访问
日志按 UA 分组读出。用户选择信任的主机改走 native 的精确主机 TLS 客户端。

完整命令清单与聚合验证门禁见 [AGENTS.md §Commands](AGENTS.md#commands)；生成式
token 表位于 `mobile/src/theme/tokens.generated.ts`，由
`node mobile/scripts/sync_theme_tokens.mjs` 重新生成。

## APK 发布

发布 APK 由内部 forge 流水线
（[`.gitea/workflows/release-apk.yaml`](.gitea/workflows/release-apk.yaml)）构建，
并镜像到 [发布页](../../releases)：每次 `master` 推送都会刷新滚动 `dev`
预发布版，`v<semver>` 标签切出稳定版，两者都附带按 ABI 拆分的签名 APK
（发布密钥库，非调试密钥），每个 APK 各有自己的 `.sha256` 校验文件。命名
遵循 SemVer 2.0；内部发布正文带自动生成的 `## What's Changed` 变更日志，
镜像到 GitHub 的发布则携带产物与版本元数据。GitHub 侧的同名工作流
（[`.github/workflows/release-apk.yaml`](.github/workflows/release-apk.yaml)）
在没有签名 secrets 时会跳过构建——本仓库是镜像，不是第二个构建渠道。签名前，
两条流水线都会在同一棵树上重跑 `pnpm --dir mobile run test`，因此签名产物绝不会
来自测试没见过的代码。

发布签名在四个变量——`DSH_KEYSTORE_FILE`、`DSH_KEYSTORE_PASSWORD`、
`DSH_KEY_ALIAS`、`DSH_KEY_PASSWORD`——都存在时启用；否则本地 release 构建仍用
调试密钥，`pnpm --dir mobile run android --variant release` 无需额外配置。
`DSH_ANDROID_VERSION_CODE_FLOOR` 把基础 version code 抬到旧 Flutter 渠道最后
一个 code 之上，因此覆盖安装旧 Flutter APK 永远不会是降级。

## 验证状态

`python3 scripts/verify_all.py` 是聚合门禁，分为两组：`docs`（链接、字数预算、
决策记录、技能、环境变量名、工具链与镜像钉版本、i18n 一致性、主题 token、
Android manifest 契约、启动图标漂移、线上覆盖与发布套件）和 `code`
（TypeScript 类型检查、oxlint、Vitest 套件、导入边界门禁、未使用依赖门禁）。
CI 以三个并行任务运行它们——`docs`、`code` 与 Android 的
`compileDebugKotlin`——每次推送和 PR 都会执行，三者都是合并必需。

## 历史

由最初的 Kotlin/Compose 原型用 Flutter 重写（[ADR-0001](docs/adr-0001-flutter-rewrite.md)），
随后又为跨平台外壳重写为 React Native + Expo，并保留主机页面作为 UI
（[ADR-0002](docs/adr-0002-react-native-rewrite.md)）。更早的提交保留在历史中；
当前发布的是 `mobile/` 下的 React Native 工作区。

## 许可证

[ MIT ](LICENSE)
