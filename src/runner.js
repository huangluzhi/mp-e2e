import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { basename, join, resolve, sep } from 'node:path'
import { planSuite } from './config.js'
import { deadline } from './deadline.js'
import { collectDiagnostics, publicResult } from './diagnostics.js'
import { renderReport } from './report.js'
import { checkSuite } from './spec.js'
import { capture, executeStep, mockedMethod } from './steps.js'

export function describeError(error) {
  return {
    code: error.code ?? 'EXECUTION_FAILED',
    message: error.message ?? String(error),
    ...(error.details === undefined ? {} : { details: error.details }),
  }
}

function recovery(error, trace = {}) {
  if (trace.dispatched) {
    return '操作已发出。先读取当前页面和业务结果，确认是否生效，勿直接重发。'
  }
  switch (error.code) {
    case 'AMBIGUOUS_SCOPE':
    case 'AMBIGUOUS_ELEMENT':
      return '缩小组件范围，使用唯一 ID 或精确文本，再查询命中数。'
    case 'ALREADY_SATISFIED':
      return '预期在点击前已经成立。恢复用例初态或改用能证明此次操作的预期。'
    case 'ELEMENT_NOT_FOUND':
      return '检查当前路由、组件范围、选择器和加载状态。'
    case 'PROJECT_MISMATCH':
    case 'PROJECT_UNVERIFIED':
    case 'CONNECT_FAILED':
    case 'PAGE_UNAVAILABLE':
      return '核对小程序目录和编译状态，去掉 --port 后按 --project 启动。'
    case 'IDE_PORT_TIMEOUT':
    case 'DEVTOOLS_CLI_TIMEOUT':
      return '检查开发者工具登录和服务端口。通过 --ide-port 指定服务端口，--port 是自动化端口。'
    case 'ASSERTION_FAILED':
      return '比较预期与最后一次读回值，检查数据和页面初态。'
    default:
      return error.message
  }
}

export async function perform(app, step, screenshot, number) {
  const start = performance.now()
  const trace = { phase: 'start', dispatched: false, timings: {} }
  const entry = { number, op: step.op, label: step.label, step, trace }
  try {
    entry.result = await executeStep(app, step, screenshot, trace)
    entry.ok = true
  } catch (error) {
    entry.ok = false
    entry.error = describeError(error)
    entry.next = recovery(entry.error, trace)
  }
  entry.durationMs = Math.round(performance.now() - start)
  return entry
}

async function saveReport(report, directory, format, started) {
  if (format === 'none' || !directory) return
  const beforeWrite = performance.now()
  const html = join(directory, 'index.html')
  const json = join(directory, 'report.json')
  function failed(error) {
    report.reportError ??= describeError(error)
    report.error ??= report.reportError
    report.ok = false
    report.status = 'failed'
    report.complete = false
  }
  async function saveHtml() {
    try {
      await writeFile(html, renderReport(report), 'utf8')
      report.htmlPath = html
    } catch (error) {
      delete report.htmlPath
      failed(error)
    }
  }
  if (format !== 'json') await saveHtml()
  if (format !== 'html') {
    try {
      await writeFile(json, JSON.stringify({ ...report, reportPath: json }, null, 2) + '\n')
      report.reportPath = json
    } catch (error) {
      failed(error)
      if (report.htmlPath) await saveHtml()
    }
  }
  report.timings.reportWrite = Math.round(performance.now() - beforeWrite)
  report.timings.total = Math.round(performance.now() - started)
}

export async function runSuite(suite, outDir, connect, options = {}) {
  const started = options.started ?? performance.now()
  checkSuite(suite)
  const plan = planSuite(suite, options)
  if (options.mode === 'validate') return { ok: true, status: 'validated', name: suite.name, plan }
  const format = options.report ?? 'both'
  const report = {
    name: suite.name, createdAt: new Date().toISOString(), ok: false,
    total: plan.total, throughStep: plan.throughStep, steps: [], skipped: [], timings: {},
    scope: {
      mode: options.mode ?? 'run', throughStep: options.throughStep, stopBefore: options.stopBefore,
      allowOps: options.allowOps, report: format, screenshots: plan.screenshots, diagnostics: options.diagnostics ?? 'off',
    },
  }
  const needsFiles = format !== 'none' || plan.steps.some(step => step.op === 'screenshot' && !step.skip)
  let directory
  async function output() {
    if (!directory) {
      const root = resolve(outDir)
      await mkdir(root, { recursive: true })
      directory = await mkdtemp(root + sep + 'run-')
    }
    return directory
  }
  let session
  let phase = 'report-preflight'
  try {
    if (needsFiles) await output()
    phase = 'connection-failed'
    if (plan.selected) {
      const connecting = performance.now()
      session = await connect(plan)
      report.timings.connect = Math.round(performance.now() - connecting)
      const { project, port, requestedPort, identity, route, timings } = session
      report.session = { project, port, requestedPort, identity, route, timings }
    }
    for (const item of plan.steps) {
      if (item.skip || report.error) {
        report.skipped.push({ ...item, skip: item.skip ?? 'previous-failure' })
        continue
      }
      const step = suite.steps[item.number - 1]
      const screenshot = step.op === 'screenshot'
        ? join(directory, `step-${item.number}-${step.name ?? 'screenshot.png'}`) : undefined
      const entry = await perform(session.app, step, screenshot, item.number)
      report.steps.push(entry)
      if (entry.ok && screenshot) entry.image = basename(screenshot)
      if (!entry.ok) {
        report.error = entry.error
        report.next = entry.next
        if (plan.failureScreenshot) {
          const taking = performance.now()
          try {
            const file = join(await output(), 'failure.png')
            report.failureScreenshot = (await capture(session.app, file, deadline(3000, 'Failure screenshot'))).path
            entry.image = basename(file)
          } catch (error) {
            report.failureScreenshotError = describeError(error)
          }
          report.timings.failureScreenshot = Math.round(performance.now() - taking)
        }
      }
    }
    if (session && (options.diagnostics === 'always' || (report.error && options.diagnostics === 'failure'))) {
      const collecting = performance.now()
      report.diagnostics = await collectDiagnostics(session, options)
      report.timings.diagnostics = Math.round(performance.now() - collecting)
    }
  } catch (error) {
    report.error ??= describeError(error)
    if (phase === 'report-preflight') {
      report.reportError = report.error
      report.error.phase = phase
    }
    report.next ??= recovery(report.error)
    report.skipped = plan.steps.filter(item => !report.steps.some(step => step.number === item.number))
      .map(item => ({ ...item, skip: item.skip ?? phase }))
  } finally {
    if (session) {
      const mocks = new Set(report.steps.filter(entry => entry.trace.dispatched)
        .map(entry => mockedMethod(entry.step)).filter(Boolean))
      if (mocks.size) report.restored = {}
      for (const method of mocks) {
        try {
          await deadline(options.timeoutMs ?? 10000, 'Restore wx.' + method).request(() => session.app.restoreWxMethod(method))
          report.restored[method] = true
        } catch (error) {
          report.restored[method] = false
          report.cleanupError ??= describeError(error)
          report.error ??= report.cleanupError
        }
      }
      const closing = performance.now()
      try {
        await session.close()
      } catch (error) {
        report.cleanupError ??= describeError(error)
        report.error ??= report.cleanupError
      }
      report.timings.close = Math.round(performance.now() - closing)
    }
  }
  report.ok = !report.error
  report.complete = report.ok && plan.throughStep === plan.total && plan.selected > 0
  report.status = !report.ok ? 'failed' : report.complete ? 'passed' : 'partial'
  report.timings.steps = report.steps.reduce((total, step) => total + step.durationMs, 0)
  report.durationMs = Math.round(performance.now() - started)
  const result = publicResult(report)
  await saveReport(result, directory, format, started)
  return result
}
