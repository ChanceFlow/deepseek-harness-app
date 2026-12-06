# ADR-0002: 用 React Native + Expo 全量重写客户端

- 状态：Accepted
- 日期：2026-12-06
- 决策依据：Flutter 外壳的 Chrome 收敛为单抽屉后，客户端真正拥有的界面只剩设置、
  主机编辑、错误日志与通知；同时上游 dsh 的客户端连接层是 TypeScript 包，直接复用
  它可以删掉一整层手工移植。

## 背景

[ADR-0001](adr-0001-flutter-rewrite.md) 用 Flutter 重写了 Kotlin/Compose
客户端，理由是需要第二平台。随后
[WebView 外壳](../.agents/notes/implemented/architecture/2026-11-06-webview-shell.md)
把聊天界面交还主机页面：Flutter 侧绘制的只剩抽屉、grabber、设置页、主机编辑器、
错误日志与通知面。`2c` 改版又把抽屉改成浮在页面之上，页面不再被压下。

此时 Flutter 栈的负担与它保留的界面不成比例：

- 上游 dsh 的 wire 客户端（`@deepseek-ai/dsh-client-connection`、
  `@deepseek-ai/dsh-api-gateway/stream-protocol`）是 TypeScript 包。Flutter 侧
  `rpc_map.dart`、mux 折叠与 RPC 信封是对它们的第二份手工移植，上游改名时只能靠
  `verify_wire_pin` 在事后发现；两个测试替身还共享同一份注册表，测试本身发现不了
  折叠。
- 外壳自己的界面已经是 React 风格的组件树，Flutter 的 Material 体系不但用不上，
  还要逐项覆盖；主题只剩一张 alias 表。
- 通知、保活、受信 TLS、进程退出诊断本来就在原生层；Flutter 与 RN 都只是薄桥接。
- iOS 是 ADR-0001 的动机，但 Flutter 实现的 iOS 页面池、通知与保活同样要维护一套
  平台代码；React Native 把同一份 TypeScript 外壳带过去，原生模块仍是 Kotlin/Swift。

## 决策

1. **工作区迁到 `mobile/`**：React Native 0.88 + Expo 58 + TypeScript，pnpm 管理。
   `flutter/` 工作区在新栈平价后删除；旧的 `backends.json` 由启动迁移读取一次。
2. **分层保留 ADR-0001 的防腐层**，只是换成目录与类型：
   - `mobile/src/domain/`：纯 TypeScript 模型与纯函数折叠，不导入 React Native、
     Expo、Zustand、MMKV 或 dsh 类型；
   - `mobile/src/adapter/`：唯一导入 `@deepseek-ai/*` 的层；
   - `mobile/src/platform/`：Expo 原生模块的 typed wrapper，缺模块时是文档化的
     no-op；
   - `mobile/src/state/`：MMKV 支撑的 Zustand store，每个都导出可注入存储的工厂；
   - `mobile/src/notifications/`：名册检测、通知中心、协调器与文案；
   - `mobile/src/runtime/`：boot、provider 与 hooks，adapter 之上唯一导入它的层；
   - `mobile/src/shell/`、`screens/`、`theme/`、`i18n/`：外壳与自有界面。
   边界由 `scripts/check_ts_boundaries.py` 强制。
3. **wire 层复用上游客户端，不重写协议**。`mobile/scripts/prepare_upstream.mjs` 从
   `reference/deepseek-harness/` 生成 `@deepseek-ai/dsh-client-connection/client` 与
   `@deepseek-ai/dsh-api-gateway/stream-protocol` 的 ESM bundle 与声明，
   `tsconfig.json` 把类型路径指向生成的声明，Vitest 的 alias 指向同一份 bundle。
   adapter 只补平台载体（HTTP 走平台 fetch 或 native 受信 fetch，WebSocket 走平台
   socket 或 native 受信 socket），并折叠外壳真正消费的事实：名册、状态边、回合
   结局、设置页。客户端注册表收敛为
   `mobile/src/adapter/wire-endpoints.ts` 的 5 个 unary 端点与 3 条 mux stream。
4. **Chrome 的事实与 `2c` 一致**：页面占满 viewport，抽屉浮在页面上方，页面轨道只
   平移不缩放；最多三个 WebView 存活；渲染进程死亡后按退避重建；保活前台服务、
   通知、设备本地注册表与错误日志仍是客户端自有界面。native 模块为 Kotlin/Swift
   的 `dsh-host-core` 与 `dsh-webview-ext`。
5. **Android 构建契约进 Expo config plugin**：`withDshAndroidBuild` 写签名、按 ABI
   拆分、权限、网络安全配置、启动资源与 Cronet；生成的 `android/` 是产物，不手改。
   启动图标等 tracked 资源放在 `mobile/assets/android-res/`。
6. **门禁全量移植**：`check_ts_boundaries` 取代 Dart import gate；
   `verify_theme_native` 扫描 shell/screens/App 并跑 token 生成器 `--check`；
   `verify_i18n_json` 取代 ARB 门禁；`verify_wire_pin` 比对两个 TS 注册表与钉死
   源码树（含 stream）；`verify_android_manifest` 读 config plugin 与 native module
   manifest；`verify_release_suite` 把发布流水线钉到 `vitest`；
   `verify_all.py` 分组为 `docs` 与 `code`。

## 被放弃的替代方案

- **继续 Flutter。** 否决：外壳绘制的界面已经只剩 Chrome 与设置，Flutter 的框架
  优势用不上；wire 层第二份手工移植会继续与上游漂移，而 RN 可以直接运行上游的
  connection/stream-protocol 包。
- **完全原生（Kotlin + Swift）。** 否决：同一套抽屉、注册表、通知、保活和错误日志
  要写两遍；两份实现比一个薄 TypeScript 外壳加两个原生模块更贵，且 shell 的迭代
  速度是主要成本。
- **PWA / TWA / 纯 Web。** 否决：一个 origin 装不下设备本地多主机注册表、系统通知
  行和后台保活；也没有原生的受信 TLS 例外与进程退出诊断。
- **React Native 但不使用 Expo。** 否决：prebuild、autolinking、config plugin 与
  module 脚手架正是 Android 构建契约需要的；手写这些等于把 `withDshAndroidBuild`
  换成更脆的脚本。
- **保留原生聊天 UI 再迁 RN。** 否决：ADR-0001 的 WebView 决策仍然成立，主机页面
  就是 UI；迁移只应带走 Chrome 与自有界面。

## 后果

- `verify_wire_pin` 的客户端一侧变成 `wire-endpoints.ts`：5 个 unary、3 条 stream，
  上游 184 unary、22 条 stream；179 个未接线方法由主机页面自己调用，不再需要
  「已审阅的仅声明」例外（该列表为空）。
- 主题表由上游 CSS 生成，`tokens.generated.ts` 与主题门禁共同保证零手写颜色/圆角；
  生成的 `mobile/android/`、`mobile/ios/`、`mobile/.dsh-upstream/` 都是可丢弃产物。
- 测试体系从 `flutter_test` 换成 Vitest + `vitest-native` + RNTL，native 值类型
  仍由 Kotlin JUnit 覆盖；发布流水线在签名前重跑同一个 `vitest` 套件。
- Android 是发布渠道；iOS 原生模块与 TypeScript 外壳可从源码构建，但容器 APK
  检查与发布流水线只覆盖 Android，且 iOS 的后台网络受限。
- 旧 Flutter 客户端的 `backends.json` 在首次启动迁移一次；之后注册表存 MMKV。
