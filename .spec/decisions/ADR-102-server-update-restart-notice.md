# ADR-102：运行中的服务检测到程序更新后在网页提示重启

- 状态：生效（提议，待评审）
- 日期：2026-12-03

## 背景

- Bowerbird 服务常在后台长时间开启。通过 `npm i -g bowerbird` 升级或源码目录执行 `git pull && pnpm build` 后，仍在运行的旧进程继续提供旧接口与旧静态资源，使用者误以为新功能没生效。

## 决策

- **服务端低开销自检**：服务端启动时记录当前运行版本号，以及 `package.json`、服务端入口文件和（若启用静态外壳）`webDir/index.html` 的 `mtimeMs` 与 `size`。
- **借健康检查透出**：`GET /api/v1/health` 节流检查（默认至少间隔 5 秒）磁盘上的版本与监听文件；若版本号变化或监听文件被重新构建，则在响应中附带可选字段 `updateAvailable: true`（版本号不同时另附 `latestVersion`）。未变化时字段省略，完全兼容旧调用方；升级或重建过程中的短暂文件缺失（`ENOENT`）或半写 JSON 一律忽略，不误报。
- **网页温和提示**：外壳 `UpdateNotice` 定期（60 秒及窗口重新聚焦时）拉取 `/api/v1/health`；仅当 `updateAvailable` 为真且未被关闭时，在界面左下角显示可关闭的状态提示条，写明版本变化或程序已更新，提醒重启服务后生效。正常运行时不渲染任何 DOM。

## 替代方案与否决理由

- **服务自动热重启或自杀退出**：`bb serve` 常运行在前台终端或用户自管的进程里，没有统一进程守护；自动退出反而会让正在浏览器里看图的人突然断线。
- **联网查 npm registry 最新版**：离线与内网环境不可用，且用户关心的核心问题是「本机已更新但旧服务没重启」。

## 兼容影响

- `knowledge/features/api-and-agent.md`：`GET /health` 可选返回 `updateAvailable` 与 `latestVersion`。
- `knowledge/features/web-shell.md`：外壳在检测到服务更新时显示可关闭的重启提示条。
- `docs/usage.md`：「启动」一节说明升级或重新构建后网页会提示重启服务。
