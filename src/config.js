import { dirname, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { checkConfig, invalid, readJson } from './spec.js'

const observation = new Set(['query', 'ui-tree', 'route', 'screenshot', 'assert'])
const modes = ['validate', 'observe', 'run']
const defaults = {
  mode: 'run', report: 'both', diagnostics: 'off',
  timeoutMs: 30000, startupTimeoutMs: 300000, outDir: 'mp-e2e-results',
}

export async function loadConfig(file, overrides = {}) {
  const path = resolve(file ?? 'mp-e2e.config.json')
  const config = file !== undefined || existsSync(path) ? checkConfig(await readJson(path)) : {}
  for (const key of ['project', 'devtools', 'outDir']) {
    if (config[key]) config[key] = resolve(dirname(path), config[key])
  }
  checkConfig(overrides)
  if (config.mode && modes.indexOf(overrides.mode) > modes.indexOf(config.mode)) {
    invalid(`--mode cannot expand the configured mode ${config.mode}`)
  }
  if (config.throughStep && overrides.throughStep > config.throughStep) {
    invalid('The requested step exceeds throughStep in the configuration')
  }
  if (config.stopBefore && overrides.stopBefore && config.stopBefore !== overrides.stopBefore) {
    invalid('Cannot replace the configured stopBefore label')
  }
  const options = { ...defaults, ...config, ...overrides }
  if (config.mode === 'observe') options.observeOnly = true
  if (config.allowOps && overrides.allowOps) {
    options.allowOps = config.allowOps.filter(op => overrides.allowOps.includes(op))
  }
  options.screenshots ??= options.report === 'none' ? 'none' : 'all'
  options.devtools ??= process.env.WECHAT_DEVTOOLS_CLI
  return options
}

export function planSuite(suite, options = {}) {
  const { mode = 'run', throughStep, stopBefore, allowOps } = options
  let count = Math.min(suite.steps.length, throughStep ?? suite.steps.length)
  if (stopBefore) {
    const matches = suite.steps.flatMap((step, index) => step.label === stopBefore ? [index] : [])
    if (matches.length !== 1) invalid(`stopBefore must identify one step labelled "${stopBefore}", found ${matches.length}`)
    count = Math.min(count, matches[0])
  }
  const screenshots = options.screenshots ?? (options.report === 'none' ? 'none' : 'all')
  const canCapture = !allowOps || allowOps.includes('screenshot')
  const explicit = canCapture && ['steps', 'all'].includes(screenshots)
  const steps = suite.steps.map((step, index) => {
    const number = index + 1
    const entry = { number, op: step.op, label: step.label }
    if (number > count) return { ...entry, skip: 'limit' }
    if (step.op === 'screenshot' && !explicit) return { ...entry, skip: 'screenshots-disabled' }
    if (((mode === 'observe' || options.observeOnly) && !observation.has(step.op)) || (allowOps && !allowOps.includes(step.op))) {
      invalid(`Step ${number} (${step.op}) is disabled by the configured mode or allowOps`, entry)
    }
    return entry
  })
  const selected = steps.filter(step => !step.skip)
  return {
    steps, total: steps.length, throughStep: count, selected: selected.length, screenshots,
    stopBefore, report: options.report ?? 'both', diagnostics: options.diagnostics ?? 'off',
    readOnly: selected.every(step => observation.has(step.op)),
    failureScreenshot: canCapture && ['all', 'failure'].includes(screenshots),
  }
}
