# 开发与贡献

使用 Windows、PowerShell、Node.js 22 或更高版本和 npm。克隆仓库后在根目录执行以下命令。离线测试无需开发者工具和 AppID。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
node src/cli.js validate examples/form.json --config examples/before-submit.config.json
npm.cmd pack --dry-run
```

## 在其他目录使用

安装依赖后，可以在仓库根目录运行以下命令。保留源码目录，便于更新。

```powershell
npm.cmd link --ignore-scripts
mp-e2e.cmd --version
mp-e2e.cmd run --help
```

`npm pack` 用于制作本地源码包。若使用压缩包，请先解压，在解出的 `package` 目录执行 `npm.cmd ci --ignore-scripts`，再运行 `npm.cmd link --ignore-scripts`。直接以其他项目的依赖安装压缩包时，npm 会忽略这里对自动化 SDK 的依赖版本覆盖，导致安装旧版传递依赖。更新依赖后请复查 `npm.cmd ls` 和 `npm.cmd audit --omit=dev`，并按[使用指南](docs/usage.md#首次运行)重跑模拟器用例。

## 修改和验证

- 命令行入口在 `src/cli.js`，执行范围在 `src/config.js`，启动和项目核对在 `src/devtools.js`、`src/session.js`。
- 定位、交互和读回分别见 `src/elements.js`、`src/actions.js` 和 `src/steps.js`。批次执行与报告在 `src/runner.js`、`src/report.js`，诊断与输出遮盖在 `src/diagnostics.js`。
- 修改操作或选项时，同步检查两份 JSON Schema、命令帮助、示例和 [使用指南](docs/usage.md)。为实际问题添加能复现的测试。模拟器相关改动请记录开发者工具版本、操作和真实读回结果。

提交问题时，附上最小可复现用例、期望结果、实际错误码和执行环境。请使用通用的测试数据，并检查命令输出、截图、报告和路径中的个人信息。不要提交 AppID、登录凭据或真实业务数据。
