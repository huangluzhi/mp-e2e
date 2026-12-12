import { deadline } from './deadline.js'
import { invokeIde } from './devtools.js'

const secret = /^(authorization|cookie|set-cookie|session|session[_-]?key|password|api[_-]?key|access[_-]?token|refresh[_-]?token|token|openid|unionid|secret)$/i

function sanitizeText(value) {
  if (/^\s*[\[{]/.test(value)) {
    try {
      const parsed = JSON.parse(value)
      return JSON.stringify(publicResult(parsed))
    } catch {
      // A console line may start with a timestamp or an incomplete JSON fragment.
    }
  }
  return value.replace(/((?:set-cookie|cookie|authorization)["']?\s*[:=]\s*["']?)[^"'\r\n]+/gi, '$1[hidden]')
    .replace(/\bBearer\s+[^\s"']+/gi, 'Bearer [hidden]')
    .replace(/((?:token|session(?:[_-]?key)?|password|api[_-]?key|secret|openid|unionid)["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^&\s"',}]+)/gi,
      (_, key, text) => key + (text.startsWith('"') ? '"[hidden]"' : '[hidden]'))
}

function maskObservation(condition, value) {
  if (condition?.kind === 'all' && Array.isArray(value)) {
    return value.map((field, index) => maskObservation(condition.conditions?.[index], field))
  }
  if (condition?.kind === 'data' && typeof condition.path === 'string') {
    const field = condition.path.split(/[.[\]"']+/).filter(Boolean).at(-1)
    if (secret.test(field)) return '[hidden]'
  }
  if (['attribute', 'property'].includes(condition?.kind) && secret.test(condition.name)) return '[hidden]'
  return value
}

export function publicResult(value) {
  return JSON.parse(JSON.stringify(value, function (key, field) {
    const sessionInfo = key === 'session' && typeof field?.identity?.verified === 'boolean'
    if (!sessionInfo && secret.test(key)) return '[hidden]'
    if (['reportPath', 'htmlPath', 'failureScreenshot', 'project'].includes(key) && typeof field === 'string') {
      return field
    }
    if (key === 'path' && typeof field === 'string' && field.endsWith('.png')) return field
    if (key === 'equals') field = maskObservation(this, field)
    if (['before', 'after', 'actual'].includes(key)) field = maskObservation(this.expected, field)
    if (key === 'trace' && field?.lastObserved !== undefined && this.step?.expect) {
      return { ...field, lastObserved: maskObservation(this.step.expect, field.lastObserved) }
    }
    return typeof field === 'string' ? sanitizeText(field) : field
  }))
}

export async function collectDiagnostics(session, options, invoke = invokeIde) {
  const diagnostics = {}
  try {
    const page = await deadline(2500, 'Diagnostic page').request(() => session.app.currentPage())
    diagnostics.page = page?.path
  } catch (error) {
    diagnostics.pageError = error.message
  }
  if (!session.project || !session.identity?.verified) {
    diagnostics.unavailable = 'IDE diagnostics require a verified project.'
    return diagnostics
  }
  const requests = [
    ['console', 'get_simulator_console', { command: 'grep -i error' }],
    ['network', 'get_simulator_network', { command: 'grep -i fail' }],
  ]
  if (diagnostics.page) {
    const path = diagnostics.page.replace(/^\/+/, '')
    requests.push(['wxml', 'compile_wxml', { filePath: path + '.wxml' }])
    requests.push(['wxss', 'compile_wxss', { filePath: path + '.wxss' }])
  }
  for (const [key, tool, args] of requests) {
    try {
      const result = await invoke({
        devtools: options.devtools, client: options.client, project: session.project,
        timeoutMs: options.timeoutMs, tool, args,
      })
      const content = result?.text ?? result
      const text = typeof content === 'string' ? sanitizeText(content) : JSON.stringify(publicResult(content ?? null))
      diagnostics[key] = { text: text.slice(-4096), truncated: text.length > 4096 }
    } catch (error) {
      diagnostics[key] = { error: error.message, code: error.code }
      if (error.code === 'IDE_AUTH_PENDING' || error.code === 'DEVTOOLS_CLI_TIMEOUT') break
    }
  }
  return diagnostics
}
