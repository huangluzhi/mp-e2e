# mp-e2e

**微信小程序自动化测试工具**，运行在 Windows 微信开发者工具的模拟器里。开发者和编码 Agent 可以把重复的手工检查写成 JSON 用例，每次改完代码再跑一遍。

[快速开始](#快速开始) · [执行架构](#执行架构) · [接入自己的小程序](docs/usage.md#接入自己的项目) · [Agent 使用说明](skills/mp-e2e/SKILL.md) · [报告样例](docs/report.png)

## 能测到哪一步？

比如你改了提交按钮，想知道点一次会不会出现两条记录。[表单示例](examples/form.json)会填写内容、点击提交，检查列表里**只有一条记录且正文正确**，再清空列表并确认记录数归零。

![能力边界图。直接检查模拟器里的路由、控件和页面数据。可模拟请求、弹窗和授权的返回值。服务端保存、真实登录授权和真机表现需要另行验证。](docs/capability-boundaries.svg)

示例记录只存在页面内存里。要确认后端没有重复保存，需要[查询测试服务并清理记录](docs/usage.md#真实提交如何验收)。原生弹窗操作仍属实验功能，截图需要人工查看。

## 执行架构

![架构图。开发者或 Agent 向 CLI 提供 JSON 用例和配置，工具校验执行计划，通过开发者工具启动或核对项目，通过自动化 SDK 操作模拟器，最后返回 JSON 和可选报告。](docs/architecture.svg)

- **离线校验**用 `validate` 查看哪些步骤会执行、哪些会跳过。
- **观察页面**只需已有模拟器的端口，就能查路由、找元素、做断言和截图。
- **操作页面**需要项目目录。`run` 可以直接启动项目，也可以接管已有端口。接管时每批核对一次目录，断言失败就停止并记录预期和实际结果。

## 快速开始

先在 PowerShell 中用 Node.js 22 或更高版本试一次离线校验。

```powershell
git clone https://github.com/huangluzhi/mp-e2e.git
Set-Location mp-e2e
npm.cmd ci --ignore-scripts

$suite = 'examples/form.json'
$config = 'examples/before-submit.config.json'
$check = node src/cli.js validate $suite --config $config |
  ConvertFrom-Json
$check.status
$check.plan | Select-Object total, selected, throughStep
```

看到 `validated` 就说明校验通过，模拟器还没执行任何操作。用例共 12 步，[这份配置](examples/before-submit.config.json)选中 6 步。它保留空表单校验，跳过第 7 步截图，在第 8 步提交有效内容前停下。

接下来[打开模拟器跑一次](docs/usage.md#启动模拟器)，比较[提前停止和完整提交](docs/usage.md#试跑表单)的结果。只有 `passed` 且 `complete: true` 才表示整条用例通过。

<details>
<summary>查看完整表单运行的 HTML 报告截图</summary>

![12 步表单验收报告，包含填写后和提交后两张模拟器截图、每步结果与耗时](docs/report.png)

</details>

## 常用入口

| 我想做什么 | 从这里开始 |
| --- | --- |
| 把一次手工检查写成回归用例 | [从观察到回归](docs/usage.md#从观察到回归) |
| 只跑前几步，关闭报告或只在失败时截图 | [执行范围和输出](docs/usage.md#执行范围和输出) |
| 测自定义组件、异步列表、滚动和弹窗 | [可运行示例](docs/usage.md#示例与能力边界) |
| 排查连接失败、元素重复或提交超时 | [读报告和排错](docs/usage.md#读报告和排错) |

[开发与贡献](CONTRIBUTING.md) · [Windows CI](https://github.com/huangluzhi/mp-e2e/actions/workflows/test.yml) · [MIT](LICENSE)
