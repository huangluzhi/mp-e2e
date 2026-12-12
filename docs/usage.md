# 使用指南

从 [README 的基础检查](../README.md#在模拟器中跑通) 开始。以下命令在仓库根目录执行，沿用 PowerShell 里的 `$sample` 和 `WECHAT_DEVTOOLS_CLI`。如果已经通过 `npm link` 安装，可以把 `node src/cli.js` 换成 `mp-e2e.cmd`。

## 从观察到回归

目标是验证示例首页的「打开详情」按钮。成功需要同时满足两件事，跳到带 `from=home` 的详情路由，页面也确实显示了这个参数。

### 1. 先找到元素

```powershell
$sessionArgs = @('--project', $sample.project, '--port', $sample.port)
node src/cli.js navigate @sessionArgs --url /pages/home/index
node src/cli.js route --port $sample.port
node src/cli.js ui-tree --port $sample.port --limit 20
node src/cli.js query --port $sample.port --selector button --match-text '打开详情'
```

`ui-tree` 给出常用标签的概览，默认最多 60 项。`query` 适合进一步定位，在 `groups` 中查看 `count`、候选元素的 `locator` 和 `nextOffset`。对于长列表，传 `--offset 60 --limit 10` 可从第 61 项开始查。需要查看输入值时显式传 `--include-value`，需要属性时传 `--attributes disabled,id`。

示例按钮有稳定的 `#details`。如果同名按钮位于自定义组件内，先查看 WXML 确定组件宿主，在查询和操作中加 `--scope '#enabled-host'`。嵌套组件从外到内重复传入 `--scope`，对应 JSON 的 `target.scope` 数组。动作会等待目标出现，多个匹配会停止。

### 2. 做一次操作并读回

```powershell
$action = node src/cli.js tap @sessionArgs --selector '#details' --expect-route '/pages/detail/index?from=home' | ConvertFrom-Json
$action | Select-Object ok, before, after, error, next
$action.step | ConvertTo-Json -Depth 8
node src/cli.js query --port $sample.port --selector '#source'
```

`tap` 需要明确操作后的预期。若预期在点击前就已成立，工具会停止。其他断言可以用 `--expect-file` 传入只包含一个条件的 JSON 文件。比如要检查详情页显示的来源，可以用下面的条件。

```json
{ "kind": "text", "target": { "selector": "#source" }, "equals": "from = home" }
```

### 3. 只保留必要步骤

将下面的内容保存到仓库根目录的 `detail.json`。用例第一步重开首页，消除上一次探索留下的路由状态。无需保留排查用的所有查询。

```json
{
  "$schema": "./suite.schema.json",
  "version": 1,
  "name": "从首页打开详情",
  "steps": [
    { "op": "navigate", "url": "/pages/home/index" },
    {
      "op": "tap",
      "label": "打开详情",
      "target": { "selector": "#details" },
      "expect": { "kind": "route", "url": "/pages/detail/index?from=home" }
    },
    {
      "op": "assert",
      "expect": { "kind": "text", "target": { "selector": "#source" }, "equals": "from = home" }
    },
    { "op": "back" }
  ]
}
```

```powershell
node src/cli.js validate detail.json
node src/cli.js run detail.json @sessionArgs --report html
```

单条命令每次都要连接。固定流程用 `run` 只连接一次，一批步骤共享模拟器。回归前恢复所需的初始数据和登录状态。`reLaunch` 会重建页面，用户缓存和服务端记录仍会保留。

### 4. 交给编码 Agent

让 Agent 读取 [Skill](../skills/mp-e2e/SKILL.md)。如果要在其他目录调用，先按[安装说明](../CONTRIBUTING.md)将命令加入 PATH。给出项目目录、验收目标、配置路径和完成标准。下面是一条可以用在内置示例上的指令。

> 在我刚启动的示例项目运行 examples/form.json，全程使用 examples/before-submit.config.json。先输出计划，核对停止位置。只验收到内容读回，不提交，不生成报告。返回实际步数、跳过原因和最后一次读回值。

Agent 可以把探索命令返回的 `step` 放入用例，补上初始状态、业务断言和清理步骤。含敏感值的结果可能已被遮盖，保存前应换成测试数据。只有从头完整复跑通过的用例才适合作为回归基线。

## 选择连接方式

| 已知信息 | 怎么用 | 适用场景 |
| --- | --- | --- |
| 项目目录 | `start --project` 或 `run` 时仅给 `--project` | 默认选择。开发者工具启动项目，按实际返回的 `port` 建立连接 |
| 已打开的端口 | `connect --port`、`query --port` 或配合 [observe.config.json](../examples/observe.config.json) 运行 [inspect.json](../examples/inspect.json) | 查看当前页面、断言、按配置截图 |
| 目录与自动化端口 | `run` 或单步命令同时带 `--project` 和 `--port` | 接管已有窗口，每次连接核对一次项目。批内复用连接 |

`--ide-port` 指定开发者工具 CLI 服务端口。`--port` 指定模拟器自动化端口。`start` 和 `smoke` 把后者当作请求值，实际结果可能不同。执行完释放自动化连接，保留 IDE 窗口。

接管需要 `cli.bat` 同目录下的 `wechatide.cmd` 和客户端授权，默认客户端名为 `mp-e2e`。工具按项目路径写入临时运行时标记，从目标端口读回后按路径清除。两份代码可以有相同的 AppID，核对失败时请改用仅带目录的启动方式。

## 执行范围和输出

默认读取当前工作目录的 `mp-e2e.config.json`。指定 `--config` 时只读选中的文件。配置内的相对路径按文件所在目录解析，命令行路径按工作目录解析。下面的配置可在仓库根目录配合 [fixture.json](../examples/fixture.json) 使用。

```json
{
  "$schema": "./config.schema.json",
  "mode": "run",
  "throughStep": 5,
  "allowOps": ["navigate", "assert", "tap", "input"],
  "report": "none",
  "screenshots": "none"
}
```

| 目的 | 配置 / 命令行 | 行为 |
| --- | --- | --- |
| 只校验或只读 | `mode` / `--mode` | `validate` 只检查格式和计划。`observe` 需要已有端口，允许 `route`、`ui-tree`、`query`、`assert` 和按配置截图。默认 `run` |
| 跑到第几步 | `throughStep` / `--through-step` | 从 1 开始，包含该步。原始编号不随截图开关变化 |
| 在哪一步前停止 | `stopBefore` / `--stop-before` | 按唯一的 `label` 匹配，该步不执行。缺失或重名会报错。与步数上限同时设置时取更早的边界 |
| 限制可用操作 | `allowOps` / `--allow-ops` | 文件用数组，命令行用逗号分隔，默认不限。范围内有被禁止的业务操作时，在连接前拒绝整批。未允许截图时跳过取图 |
| 保存报告 | `report` / `--report` | `both` 同时保存 HTML 和 JSON，默认开启。也可选 `html`、`json`、`none`。所有模式都保留终端结果 |
| 何时截图 | `screenshots` / `--screenshots` | `steps` 按步骤，`failure` 仅失败现场，`all` 两者都取，`none` 都关闭。未显式设置时，报告开启用 `all`，关闭用 `none` |
| 收集诊断 | `diagnostics` / `--diagnostics` | 默认 `off`。`failure` 在出错时收集，`always` 每批收集。控制台、网络和编译诊断需要核对项目，会增加运行时间 |
| 输出位置 | `outDir` / `--out-dir` | 默认 `mp-e2e-results`。普通 `run` 同时关闭报告和截图后不创建结果目录。`smoke` 运行需要独立的项目副本 |
| 连接 | `project`、`devtools`、`port`、`idePort`、`client` | 对应 `--project`、`--devtools`、`--port`、`--ide-port`、`--client`。未给 `devtools` 时读取 `WECHAT_DEVTOOLS_CLI` |
| 时限 | `startupTimeoutMs`、`timeoutMs` | `--startup-timeout-ms` 默认 300 秒，`--timeout-ms` 接管连接默认 30 秒。批内步骤独立设置 `timeoutMs`，导航和返回默认 20 秒，其余默认 10 秒 |

命令行可以收紧文件里的模式和步数上限，不能放宽上限或替换既有停止标签。两份操作列表取交集。输出和连接设置可在命令行覆盖。单步命令没有批次步号，仍受模式、允许操作和截图设置限制。单步 `navigate` 和 `scroll` 的 `--mode` 选择操作方式。要让 Agent 在提交前停止，请同时约定它不要另发单步提交命令。

```powershell
node src/cli.js validate examples/fixture.json --config examples/quick.config.json
node src/cli.js validate examples/form.json --stop-before '提交表单' --report none
node src/cli.js run examples/form.json @sessionArgs --through-step 6 --report none --screenshots none
node src/cli.js run examples/form.json @sessionArgs --report html --screenshots failure --diagnostics failure
```

最后一条命令会执行完整示例，成功时仅生成 HTML。正式运行前用相同的配置和限制参数执行 `validate`，查看 `plan.steps` 的步骤编号和跳过原因。

## 示例与能力边界

下表的用例均使用 [内置小程序](../examples/miniapp)。除原生兼容性探针外，可按 `node src/cli.js run examples/controls.json @sessionArgs` 的方式替换用例文件复跑。

| 用例 | 可以验证什么 |
| --- | --- |
| [基础操作](../examples/fixture.json) | 点击、输入和清空、页面滚动、跳转与返回。`navigate` 默认 `reLaunch`，也支持 `navigateTo`、`redirectTo`、`switchTab`。切 Tab 请用无参数路由 |
| [组件与晚到的元素](../examples/controls.json) | 组件内同名按钮、禁用态、列表分页查询、等待延迟渲染的按钮 |
| [表单提交](../examples/form.json) | 校验空值提示、读回输入、提交成功后检查一条记录、清理后查零 |
| [表单控件](../examples/controls-form.json) | `switch`、`slider` 和 `check`。单选或多选可用 `via` 点击关联标签。滑块读值仅证明控件状态，业务回调需另加断言。当前无通用 `picker` 操作 |
| [滚动与手势](../examples/controls-motion.json) | 页面和 `scroll-view` 滚动。默认验证位移，`position` 检查位置和容差。支持轮播切换、长按、滑动和拖动，触摸回调用页面状态验证 |
| [异步列表与 Tab](../examples/states.json) | 加载、65 项列表、空态、错误、重试与返回后的状态 |
| [请求模拟](../examples/requests.json) | `mock-request` 默认按 GET 和指定 URL 匹配，可指定方法、延迟、状态码、响应体。新规则替换旧规则，其他请求仍可能发往网络 |
| [弹窗分支](../examples/dialogs.json) | `mock-dialog` 在触发前模拟确认、取消或授权结果，仅验证回调分支 |
| [原生兼容性探针](../examples/controls-native.json) | `native` 尝试操作已打开的原生界面。在部分开发者工具版本上，确认或取消后原生弹窗仍会停留。仅用于排查兼容性，运行后可能需要手动关闭弹窗 |

断言支持 `route`、`data`、`exists`、`count`、`text`、`value`、`attribute`、`property`、`visible` 和组合条件 `all`。`visible` 的 `within` 可以检查元素与滚动容器的可见交集，无法排除遮挡。截图需人工查看。

请求和弹窗模拟仅在批次内使用。建议使用单独的模拟器窗口。批次结束、提前停止或失败时都会尝试还原被模拟的微信方法，在 `restored` 查看结果。模拟授权不改变真实授权状态。

### 真实提交如何验收

内置表单演示页面内存中的记录。要验证真实服务，请在自己的独立测试环境里准备会话和一条可识别的测试内容，在页面点击提交后同时核对页面状态和后端查询结果。确认本次内容恰好出现一次，再删除本次记录或重置本次内存服务，并查到零条。

如果提交后断言失败，后续用例步骤会跳过。对需要保证清理的业务数据，把清理放在调用 CLI 的测试脚本的 `finally` 中。即使页面没收到回执，也先查询服务端再决定是否重试。

## 读报告和排错

`run` 和 `smoke` 的标准输出可以用 `ConvertFrom-Json` 读取。`validated` 只做离线校验。`partial` 表示提前结束或没有可运行步骤。只有 `status` 为 `passed` 且 `complete` 为 `true` 才算完整通过，按设置禁用的截图会列在 `skipped`。退出码 0 代表本次命令成功，1 代表执行或取证失败，2 代表参数、配置或用例有误。

- 在 `htmlPath` 打开图文报告，点击截图放大，展开步骤查看断言、读回值和耗时。`reportPath` 是 JSON 报告。发送报告时要连同截图保留整个运行目录。
- `durationMs` 统计到生成报告前。终端中的 `timings.reportWrite` 和 `timings.total` 还包含写入计时。耗时过长时先比较连接与步骤耗时，再检查每步 `trace.timings`。
- 一旦失败，先看 `error.code`、`next` 和失败步骤的 `trace`。`dispatched: true` 表示动作已发出。报告写入、失败截图及清理问题分别查 `reportError`、`failureScreenshotError` 和 `cleanupError`。

| 现象 | 优先检查 |
| --- | --- |
| 启动慢或找不到服务 | 登录状态、服务端口和 `cli.bat` 路径。若服务端口已知，显式加 `--ide-port` |
| `IDE_AUTH_PENDING` | 在 IDE 确认对应客户端的授权，再运行原命令 |
| `PROJECT_MISMATCH`、`PROJECT_UNVERIFIED` | 核对构建目录，去掉 `--port` 后按 `--project` 重新启动 |
| `ELEMENT_NOT_FOUND`、`AMBIGUOUS_ELEMENT` | 先查路由、`query` 数量和组件边界，再调整选择器或等待条件 |
| `ALREADY_SATISFIED` | 重置初始状态，或改用只有本次点击才会满足的断言 |
| `ASSERTION_FAILED`、`READBACK_TIMEOUT` | 对照预期与最后一次读回，确认请求是否完成。必要时用 `--diagnostics failure` 收集错误日志、网络失败摘要和页面 WXML/WXSS 编译结果 |

报告会遮盖部分常见凭据字段。页面文本、截图、输入值、诊断日志和项目路径仍可能含有敏感信息。分享前逐项检查，避免将本地结果和个人配置提交到仓库。
