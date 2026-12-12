#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { loadConfig, planSuite } from './config.js'
import { publicResult } from './diagnostics.js'
import { describeError, perform, runSuite } from './runner.js'
import { connectTarget } from './session.js'
import { runPackagedSmoke } from './smoke.js'
import { checkCondition, checkStep, invalid, readJson } from './spec.js'

const expectation = '(--expect-route <route> | --expect-file <json>)'
const target = '--selector <selector> [--match-text <text>] [--scope <component>]'
const outputOptions = '[--through-step <n>] [--stop-before <label>] [--mode run|observe|validate] [--allow-ops <list>] [--report both|json|html|none] [--screenshots all|steps|failure|none] [--diagnostics off|failure|always] [--out-dir <dir>]'
const commands = {
  start: '--project <dir> [--port <requested>]',
  smoke: `--appid <appid> [--port <requested>] ${outputOptions}`,
  connect: '--port <port> [--project <dir>]',
  validate: '<suite.json> [--through-step <n>] [--stop-before <label>] [--allow-ops <list>] [--report both|json|html|none] [--screenshots all|steps|failure|none] [--diagnostics off|failure|always]',
  run: `<suite.json> ${outputOptions}`,
  route: '',
  query: `${target} [--offset <n>] [--limit <n>] [--attributes <list>] [--include-value]`,
  'ui-tree': '[--limit <n>]',
  screenshot: '--out <path.png>',
  navigate: `--url <route> [--mode reLaunch|navigateTo|redirectTo|switchTab] [${expectation}]`,
  back: `[${expectation}]`,
  tap: `${target} ${expectation}`,
  longpress: `${target} ${expectation}`,
  input: `${target} --value <text>`,
  switch: `${target} --checked true|false [${expectation}]`,
  check: `${target} --checked true|false [--via-file <target.json>] ${expectation}`,
  slider: `${target} --value <number> [${expectation}]`,
  swiper: `${target} --index <n> ${expectation}`,
  swipe: `${target} --from <x,y> --to <x,y> ${expectation}`,
  drag: `${target} --from <x,y> --to <x,y> ${expectation}`,
  native: `--action confirmModal|cancelModal|authorizeAllow|authorizeCancel|switchTab [--url <route>] ${expectation}`,
  scroll: `[${target}] [--top <px>] [--left <px>] [--mode movement|position] [--tolerance <px>] [${expectation}]`,
  assert: expectation,
}
const batch = ['run', 'smoke', 'validate']
const special = ['start', 'smoke', 'connect', 'validate']
const configFields = {
  project: 'project', port: 'port', devtools: 'devtools', 'ide-port': 'idePort', client: 'client',
  'startup-timeout-ms': 'startupTimeoutMs', 'timeout-ms': 'timeoutMs', 'out-dir': 'outDir',
  'through-step': 'throughStep', 'stop-before': 'stopBefore', 'allow-ops': 'allowOps',
  report: 'report', screenshots: 'screenshots', diagnostics: 'diagnostics',
}

function usage(command) {
  const lines = (command ? [command] : Object.keys(commands)).map(name => {
    const session = special.includes(name) ? '' : ' [--project <dir>] [--port <port>]'
    return `  mp-e2e ${name}${session} ${commands[name]}`.trimEnd()
  })
  return ['Usage', ...lines, '',
    'All commands: --config <file> (default ./mp-e2e.config.json), --help.',
    'Session: --devtools <cli.bat> --ide-port <service> --client <name> --startup-timeout-ms <ms> --timeout-ms <ms>.',
    'Use --project to launch, --project + --port to verify an existing session, or --port alone to observe.',
    'Repeat --scope for nested components. Suite step numbers start at 1. Lists are comma-separated.',
    'Batch-only mock-request and mock-dialog steps are restored on exit. Use validate to inspect the plan offline.',
    'A successful cutoff returns partial. Only status passed and complete=true mean the full suite passed.',
    'Use mp-e2e --version to print the package version.', ''].join('\n')
}

function required(options, name) {
  const value = options[name]
  if (!value?.trim()) invalid(`Missing --${name}`)
  return value
}

function numeric(value, name) {
  if (!value.trim() || !Number.isFinite(Number(value))) invalid(`Invalid --${name}`)
  return Number(value)
}

function point(value, name) {
  const parts = value.split(',')
  if (parts.length !== 2) invalid(`--${name} requires x,y`)
  return { x: numeric(parts[0], name), y: numeric(parts[1], name) }
}

function list(value) {
  return value.split(',').map(item => item.trim())
}

async function buildStep(command, flags) {
  const step = { op: command }
  if (flags['timeout-ms'] !== undefined) step.timeoutMs = numeric(flags['timeout-ms'], 'timeout-ms')
  if (flags.selector !== undefined || flags.scope || flags['match-text'] !== undefined) {
    step.target = { selector: required(flags, 'selector') }
    if (flags.scope) step.target.scope = flags.scope
    if (flags['match-text'] !== undefined) step.target.text = flags['match-text']
  }
  if (flags['expect-file'] !== undefined && flags['expect-route'] !== undefined) {
    invalid('Choose exactly one of --expect-route and --expect-file')
  }
  if (flags['expect-route'] !== undefined) step.expect = { kind: 'route', url: flags['expect-route'] }
  if (flags['expect-file'] !== undefined) step.expect = checkCondition(await readJson(flags['expect-file']))
  if (flags['via-file'] !== undefined) step.via = await readJson(flags['via-file'])
  for (const key of ['url', 'mode', 'action']) {
    if (flags[key] !== undefined) step[key] = flags[key]
  }
  for (const key of ['index', 'top', 'left', 'tolerance', 'limit', 'offset']) {
    if (flags[key] !== undefined) step[key] = numeric(flags[key], key)
  }
  if (flags.value !== undefined) step.value = command === 'slider' ? numeric(flags.value, 'value') : flags.value
  if (flags.checked !== undefined) {
    if (!['true', 'false'].includes(flags.checked)) invalid('--checked requires true or false')
    step.checked = flags.checked === 'true'
  }
  if (flags.from !== undefined) step.from = point(flags.from, 'from')
  if (flags.to !== undefined) step.to = point(flags.to, 'to')
  if (flags.attributes !== undefined) step.attributes = list(flags.attributes)
  if (flags['include-value']) step.includeValue = true
  return checkStep(step)
}

function parse(command, args) {
  const options = { help: { type: 'boolean', short: 'h' }, config: { type: 'string' } }
  if (command !== 'validate') {
    for (const key of ['devtools', 'client', 'ide-port', 'startup-timeout-ms', 'timeout-ms']) {
      options[key] = { type: 'string' }
    }
  }
  if (!special.includes(command)) {
    options.project = { type: 'string' }
    options.port = { type: 'string' }
  }
  for (const [, key] of commands[command].matchAll(/--([a-z-]+)/g)) {
    options[key] = { type: key === 'include-value' ? 'boolean' : 'string', multiple: key === 'scope' }
  }
  try {
    return parseArgs({ args, options, allowPositionals: command === 'run' || command === 'validate' })
  } catch (error) {
    invalid(error.message)
  }
}

function overrides(command, flags) {
  const settings = {}
  for (const [flag, key] of Object.entries(configFields)) {
    const value = flags[flag]
    if (value === undefined) continue
    if (['port', 'idePort', 'throughStep', 'timeoutMs', 'startupTimeoutMs'].includes(key)) {
      settings[key] = numeric(value, flag)
    } else {
      settings[key] = key === 'allowOps' ? list(value) : required(flags, flag)
    }
  }
  if (batch.includes(command) && flags.mode !== undefined) settings.mode = required(flags, 'mode')
  return settings
}

async function main([command, ...args]) {
  const started = performance.now()
  if (command === undefined || command === '--help' || command === '-h') {
    process.stdout.write(usage())
    return
  }
  if (command === '--version' && !args.length) {
    const { version } = await readJson(new URL('../package.json', import.meta.url))
    process.stdout.write(version + '\n')
    return
  }
  if (!Object.hasOwn(commands, command)) invalid(`Unknown command "${command}"`)
  const { values: flags, positionals } = parse(command, args)
  if (flags.help) {
    process.stdout.write(usage(command))
    return
  }
  const options = await loadConfig(flags.config === undefined ? undefined : required(flags, 'config'), overrides(command, flags))
  options.started = started
  if (command === 'validate') options.mode = 'validate'
  if (command === 'smoke') {
    if (options.mode !== 'validate') options.appid = required(flags, 'appid').trim()
    options.port = flags.port ? options.port : undefined
    return runPackagedSmoke(options)
  }
  const launch = command === 'start' || (command !== 'connect' && !options.port)
  const connect = ({ readOnly }) => {
    if (launch && options.mode === 'observe') invalid('Observation requires an existing --port')
    if (launch && !options.devtools) invalid('Provide --devtools or set WECHAT_DEVTOOLS_CLI to start DevTools')
    return connectTarget({ ...options, readOnly, launch, checkPageNodes: command === 'connect' })
  }
  if (command === 'run' || command === 'validate') {
    if (positionals.length !== 1) invalid(`${command} requires exactly one JSON suite path`)
    const suite = await readJson(positionals[0])
    return runSuite(suite, options.outDir, connect, options)
  }
  if (command === 'start' || command === 'connect') {
    if (options.mode === 'validate') invalid('Offline mode cannot start or connect to DevTools')
    const { app, close, ...session } = await connect({ readOnly: true })
    await close()
    return { ok: true, ...session }
  }
  const step = await buildStep(command, flags)
  const output = command === 'screenshot' ? required(flags, 'out') : undefined
  if (output && !output.toLowerCase().endsWith('.png')) invalid('The screenshot output path must end in .png')
  const plan = planSuite({ steps: [step] }, { ...options, stopBefore: undefined })
  if (options.mode === 'validate') return { ok: true, status: 'validated', step }
  if (!plan.selected) invalid('Screenshot output is disabled by this configuration')
  const { app, close, ...session } = await connect(plan)
  try {
    const entry = await perform(app, step, output, 1)
    return { ok: entry.ok, ...entry.result, error: entry.error, next: entry.next, step, trace: entry.trace, session }
  } finally {
    await close()
  }
}

try {
  const result = await main(process.argv.slice(2))
  if (result) {
    const exitCode = result.ok ? 0 : result.error?.code === 'INVALID_ARGUMENT' ? 2 : 1
    await new Promise(resolve => process.stdout.write(JSON.stringify(publicResult(result)) + '\n', resolve))
    process.exit(exitCode)
  }
} catch (error) {
  const result = { ok: false, error: describeError(error) }
  await new Promise(resolve => process.stdout.write(JSON.stringify(publicResult(result)) + '\n', resolve))
  process.exit(error.code === 'INVALID_ARGUMENT' ? 2 : 1)
}
