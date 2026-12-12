import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { runSuite } from '../src/runner.js'
import { checkSuite } from '../src/spec.js'
import { executeStep } from '../src/steps.js'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k7n0AAAAASUVORK5CYII='
const target = { selector: '#button' }
const expect = { kind: 'data', path: 'count', equals: 1 }
const click = { op: 'tap', target, expect, timeoutMs: 100 }
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url))

function simulator({ count = 0, changeOnTap = false, duplicate = false } = {}) {
  let tapped = 0
  let input = ''
  const button = {
    tap() {
      tapped++
      if (changeOnTap) count++
    },
  }
  const field = {
    value: () => input,
    input: value => { input = value },
  }
  const page = {
    path: 'pages/home/index',
    data: () => count,
    $$: selector => selector === '#input' ? [field] : duplicate ? [button, button] : [button],
    scrollTop: () => 0,
  }
  return {
    get tapped() { return tapped },
    currentPage: () => page,
    pageScrollTo() {},
    screenshot: () => png,
  }
}

test('switchTab query parameters are rejected offline, before a connection is attempted', async () => {
  const steps = [{ op: 'navigate', mode: 'switchTab', url: '/pages/home/index?from=detail' }]
  let connected = false
  await assert.rejects(runSuite({ version: 1, name: 'switchTab', steps }, '.', () => {
    connected = true
  }, { report: 'none' }), { code: 'INVALID_ARGUMENT', message: /Step 1|step 1/ })
  assert.equal(connected, false)
})

test('every fixture route includes the page JSON required by DevTools', async () => {
  const root = new URL('../examples/miniapp/', import.meta.url)
  const app = JSON.parse(await readFile(new URL('app.json', root), 'utf8'))
  for (const page of app.pages) {
    const config = JSON.parse(await readFile(new URL(page + '.json', root), 'utf8'))
    assert.ok(config && typeof config === 'object' && !Array.isArray(config))
  }
})

test('suite validation reports the position of a missing tap expectation', () => {
  assert.throws(() => checkSuite({
    version: 1, name: 'test', steps: [{ op: 'back' }, { op: 'tap', target }],
  }), { code: 'INVALID_ARGUMENT', message: /Invalid step 2/ })
})

test('click returns before and after state when confirmed', async () => {
  const app = simulator({ changeOnTap: true })
  assert.deepEqual(await executeStep(app, click), { before: 0, after: 1, expected: expect })
  assert.equal(app.tapped, 1)
})

test('unchanged click fails without dispatching twice', async () => {
  const app = simulator()
  await assert.rejects(executeStep(app, click), {
    code: 'ASSERTION_FAILED', details: { expected: expect, actual: 0, matchCount: undefined },
  })
  assert.equal(app.tapped, 1)
})

test('ambiguous targets and already-true expectations fail before clicking', async () => {
  const duplicate = simulator({ duplicate: true })
  await assert.rejects(executeStep(duplicate, click), { code: 'AMBIGUOUS_ELEMENT' })
  assert.equal(duplicate.tapped, 0)
  const alreadyTrue = simulator({ count: 1 })
  await assert.rejects(executeStep(alreadyTrue, click), { code: 'ALREADY_SATISFIED' })
  assert.equal(alreadyTrue.tapped, 0)
})

test('input can be replaced with an empty string', async () => {
  const app = simulator()
  const step = { op: 'input', target: { selector: '#input' }, value: '甲' }
  await executeStep(app, step)
  assert.deepEqual(await executeStep(app, { ...step, value: '' }),
    { before: '甲', after: '', changed: true })
})

test('zero movement fails scroll verification', async () => {
  await assert.rejects(executeStep(simulator(), { op: 'scroll', top: 100, timeoutMs: 100 }),
    { code: 'NO_SCROLL_MOVEMENT' })
})

test('runner stops at the first failure, writes a report and saves failure evidence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mp-e2e-test-'))
  try {
    const app = simulator()
    let closed = false
    const report = await runSuite({ version: 1, name: 'test', steps: [click, { op: 'back' }] }, dir,
      async () => ({ app, close: async () => { closed = true } }))
    assert.equal(report.steps.length, 1)
    assert.equal(report.ok, false)
    assert.equal(JSON.parse(await readFile(report.reportPath, 'utf8')).error.code, 'ASSERTION_FAILED')
    assert.equal((await readFile(report.failureScreenshot)).toString('base64'), png)
    assert.equal(closed, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('CLI rejects an unverified click before opening a connection', () => {
  assert.throws(() => execFileSync(process.execPath, [cli, 'tap', '--port', '1', '--selector', '#button']),
    error => error.status === 2 && JSON.parse(error.stdout).error.code === 'INVALID_ARGUMENT')
})

test('packaged smoke requires a caller-supplied AppID before launch', () => {
  assert.throws(() => execFileSync(process.execPath, [cli, 'smoke', '--devtools', 'cli.bat']),
    error => error.status === 2 && JSON.parse(error.stdout).error.message === 'Missing --appid')
})

test('runner records connection failure with no executed steps', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mp-e2e-test-'))
  try {
    const error = Object.assign(new Error('Connection closed'), { code: 'CONNECT_FAILED' })
    const report = await runSuite({ version: 1, name: 'connection failure', steps: [click] }, dir,
      async () => { throw error })
    assert.equal(report.steps.length, 0)
    assert.equal(report.ok, false)
    assert.equal(JSON.parse(await readFile(report.reportPath, 'utf8')).error.code, 'CONNECT_FAILED')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('agent examples use commands and flags the CLI shows in help', async () => {
  const skill = await readFile(new URL('../skills/mp-e2e/SKILL.md', import.meta.url), 'utf8')
  for (const [example] of skill.matchAll(/(?<=`)mp-e2e [^`]+(?=`)/g)) {
    const command = example.split(' ')[1]
    if (command.startsWith('--')) continue
    const help = execFileSync(process.execPath, [cli, command, '--help'], { encoding: 'utf8' })
    assert.ok(help.includes(`mp-e2e ${command}`))
    for (const [flag] of example.matchAll(/--[a-z-]+/g)) {
      assert.ok(help.includes(flag), `Unknown flag ${flag} in ${example}`)
    }
  }
})
