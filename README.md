# mp-e2e

[![Windows tests](https://github.com/huangluzhi/mp-e2e/actions/workflows/test.yml/badge.svg)](https://github.com/huangluzhi/mp-e2e/actions/workflows/test.yml) · [使用指南](docs/usage.md) · [Agent Skill](skills/mp-e2e/SKILL.md) · [MIT](LICENSE)

在 **Windows 微信开发者工具**中探索小程序，把验收步骤保存为可复跑的 JSON 用例。开发者可以打开本地 HTML 报告，编码 Agent 可以从标准输出读取每步的操作、断言、耗时和失败现场。

- **先看再动**。按项目目录启动，或只凭端口查看当前路由和 WXML 元素。接管已有模拟器执行操作时，每批核对一次项目目录。
- **验证操作结果**。等异步列表出现，在组件内定位唯一按钮，填写表单，再检查路由、页面数据和控件状态。整批共用一次连接。
- **控制执行范围**。可以只校验、只观察、在指定步骤前停止，也可以分别开关报告、截图和诊断。

## 从一条用例开始

使用 Node.js 22 或更高版本、npm 和 PowerShell。在仓库根目录运行以下命令即可离线检查执行计划，无需登录微信。

```powershell
git clone https://github.com/huangluzhi/mp-e2e.git
Set-Location mp-e2e
npm.cmd ci --ignore-scripts
node src/cli.js validate examples/form.json --config examples/before-submit.config.json
```

[表单用例](examples/form.json) 有 12 步。[这份配置](examples/before-submit.config.json) 将第 8 步「提交表单」设为停止点，并关闭截图。输出中 `status` 为 `validated`，`plan.throughStep` 为 7，`plan.selected` 为 6。第 7 步是截图，已按配置跳过。

### 在模拟器中跑通

先登录 Windows 微信开发者工具，在「设置 → 安全设置」开启服务端口。准备一个你有权使用的 AppID。以下命令会复制内置小程序到独立目录，运行 15 步基础检查。

```powershell
$env:WECHAT_DEVTOOLS_CLI = Read-Host '微信开发者工具 cli.bat 的完整路径'
$sample = node src/cli.js smoke --appid (Read-Host '示例项目使用的 AppID') | ConvertFrom-Json
$sample | Select-Object status, project, port, htmlPath
if ($sample.status -ne 'passed') { throw $sample.error.message }
Invoke-Item -LiteralPath $sample.htmlPath
```

保持窗口打开。先试一次只填写、不提交，再完整执行提交、读回和清理。示例数据只保存在当前示例页面的内存中。

```powershell
$sessionArgs = @('--project', $sample.project, '--port', $sample.port)
$preview = node src/cli.js run examples/form.json @sessionArgs --config examples/before-submit.config.json | ConvertFrom-Json
$preview | Select-Object status, complete, throughStep, htmlPath
if ($preview.status -ne 'partial') { throw '请先检查提交前停止的执行结果' }

$full = node src/cli.js run examples/form.json @sessionArgs | ConvertFrom-Json
$full | Select-Object status, complete, htmlPath, reportPath
if ($full.htmlPath) { Invoke-Item -LiteralPath $full.htmlPath }
```

首次接管可能需要在开发者工具中授权 `mp-e2e`。如当前安装不支持接管，直接使用 `node src/cli.js run examples/form.json --project $sample.project` 按目录启动。

| 运行方式 | 预期结果 |
| --- | --- |
| 提交前停止 | `partial`，`complete: false`，不写报告或截图 |
| 完整执行 | `passed`，`complete: true`，页面新增一条记录，清理后为零 |

报告里可以放大截图，展开每一步对照预期和实际结果。下图来自内置表单示例。

![表单示例的本地报告，展示提交前后的两张模拟器截图和 12 步执行结果](docs/report.png)

## 用在自己的项目

先将项目构建到微信开发者工具可以打开的目录。选择含 `project.config.json` 的目录，读取启动命令返回的实际端口。

```powershell
$project = Read-Host '小程序项目目录'
$session = node src/cli.js start --project $project | ConvertFrom-Json
if (-not $session.ok) { throw $session.error.message }
node src/cli.js run examples/inspect.json --port $session.port --config examples/observe.config.json
```

按页面结构选择目标，给操作加上能证明结果的断言。将步骤写进用例后，先 `validate`，再从初始页面完整 `run`。需要让 Agent 接手时，可以让它读取 [SKILL.md](skills/mp-e2e/SKILL.md)，并约定允许执行的范围。

| 下一步 | 入口 |
| --- | --- |
| 从观察页面到写出第一条回归 | [操作演练](docs/usage.md#从观察到回归) |
| 限制操作、控制截图和报告 | [配置说明](docs/usage.md#执行范围和输出) · [配置 Schema](config.schema.json) |
| 测组件、表单、滚动、网络和弹窗 | [示例索引与能力边界](docs/usage.md#示例与能力边界) · [用例 Schema](suite.schema.json) |
| 处理连接失败或提交后超时 | [读报告和排错](docs/usage.md#读报告和排错) |
| 本地安装、运行测试和贡献 | [开发与贡献](CONTRIBUTING.md) |

当前覆盖微信开发者工具模拟器。真实登录、授权和真机表现需要另行验证。提交问题前请检查截图、页面内容和路径中是否含有私有信息。
