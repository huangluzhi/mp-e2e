import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { loadConfig, planSuite } from '../src/config.js'
import { collectDiagnostics, publicResult } from '../src/diagnostics.js'
import { runSuite } from '../src/runner.js'
import { checkConfig, checkSuite, operations, readJson } from '../src/spec.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const fixture = join(root, 'examples', 'fixture.json')
const cli = join(root, 'src', 'cli.js')
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k7n0AAAAASUVORK5CYII='
const sample = {
  version: 1, name: '安全展示 <script>alert("x")</script>',
  steps: [
    { op: 'route' },
    { op: 'screenshot', label: '表单截图', name: 'test.png' },
    { op: 'tap', label: '发送', target: { selector: '#send' }, expect: { kind: 'data', path: 'sent', equals: true } },
  ],
}

async function workspace(t) {
  const path = await mkdtemp(join(tmpdir(), 'mp-e2e-config-'))
  t.after(() => rm(path, { recursive: true, force: true }))
  return path
}

function command(cwd, args, expectedStatus = 0) {
  const child = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
  assert.equal(child.status, expectedStatus, child.stderr || child.stdout)
  return JSON.parse(child.stdout)
}

function simulator() {
  const events = []
  let sent = false
  const page = {
    path: 'pages/home/index', data: () => sent,
    $$: () => [{ tap() { events.push('tap'); sent = true } }],
  }
  const connect = async plan => {
    events.push(plan.readOnly ? 'observe' : 'run')
    return {
      project: 'local-project', port: 4141, identity: { verified: true, source: 'devtools-launch' },
      app: { currentPage: () => page, screenshot() { events.push('capture'); return png } },
      close() { events.push('close') },
    }
  }
  return { connect, events }
}

test('config resolves paths relative to the file and command-line restrictions only narrow the scope', async t => {
  const path = await workspace(t)
  const file = join(path, 'profile.json')
  await writeFile(file, JSON.stringify({
    project: './miniapp', devtools: './cli.bat', outDir: './output',
    mode: 'observe', allowOps: ['route', 'query'], throughStep: 3, stopBefore: '发送',
  }))
  const config = await loadConfig(file, { allowOps: ['route', 'tap'], throughStep: 2, report: 'none' })
  assert.deepEqual(config.allowOps, ['route'])
  assert.equal(config.screenshots, 'none')
  assert.equal(config.project, join(path, 'miniapp'))
  assert.equal(config.devtools, join(path, 'cli.bat'))
  assert.equal(config.outDir, join(path, 'output'))
  for (const settings of [{ mode: 'run' }, { throughStep: 4 }, { stopBefore: '其他' }, { report: 'off' }]) {
    await assert.rejects(loadConfig(file, settings), { code: 'INVALID_ARGUMENT' })
  }
})

test('all examples validate and configuration accepts exactly the shared operation names', async () => {
  const dir = join(root, 'examples')
  for (const file of await readdir(dir)) {
    if (file.endsWith('.config.json')) await loadConfig(join(dir, file))
    else if (file.endsWith('.json')) checkSuite(await readJson(join(dir, file)))
  }
  const schema = JSON.parse(await readFile(join(root, 'config.schema.json'), 'utf8'))
  assert.deepEqual(schema.properties.allowOps.items.enum.sort(), operations.slice().sort())
  for (const config of [{ mode: 'write' }, { throughStep: 0 }, { stopBefore: ' ' }, { unknown: 1 }, { allowOps: ['fake'] }]) {
    assert.throws(() => checkConfig(config), { code: 'INVALID_ARGUMENT' })
  }
})

test('stopBefore excludes the labelled action, throughStep is inclusive and the first limit wins', () => {
  const plan = planSuite(sample, { throughStep: 3, stopBefore: '发送' })
  assert.equal(plan.selected, 2)
  assert.equal(plan.steps[2].skip, 'limit')
  assert.equal(plan.readOnly, true)
  assert.equal(planSuite(sample, { throughStep: 1, stopBefore: '发送' }).selected, 1)
  assert.throws(() => planSuite(sample, { stopBefore: '错别字' }), /found 0/)
  assert.throws(() => planSuite({ steps: [...sample.steps, sample.steps[2]] }, { stopBefore: '发送' }), /found 2/)
})

test('permission errors are detected for the whole selected range before any connection or output', async t => {
  const out = await workspace(t)
  const { events, connect } = simulator()
  for (const config of [{ mode: 'observe' }, { allowOps: ['route', 'screenshot'] }]) {
    await assert.rejects(runSuite(sample, out, connect, config), /Step 3 \(tap\)/)
  }
  assert.deepEqual(events, [])
  assert.deepEqual(await readdir(out), [])
})

test('no report and a named cutoff skip the screenshot and never send the form', async t => {
  const out = await workspace(t)
  const { connect, events } = simulator()
  const result = await runSuite(sample, out, connect, { report: 'none', stopBefore: '发送' })
  assert.equal(result.status, 'partial')
  assert.equal(result.ok, true)
  assert.equal(result.complete, false)
  assert.deepEqual(result.skipped.map(x => x.skip), ['screenshots-disabled', 'limit'])
  assert.deepEqual(events, ['observe', 'close'])
  assert.deepEqual(await readdir(out), [])
})

test('zero selected steps open no session and a report can include the entire skipped plan', async t => {
  const out = await workspace(t)
  const { connect, events } = simulator()
  const result = await runSuite(sample, out, connect, { stopBefore: '表单截图', throughStep: 1, mode: 'validate' })
  assert.equal(result.status, 'validated')
  assert.deepEqual(await readdir(out), [])
  const limited = await runSuite({ ...sample, steps: sample.steps.slice(1) }, out, connect, { stopBefore: '表单截图' })
  assert.equal(limited.status, 'partial')
  assert.equal(limited.steps.length, 0)
  assert.equal(limited.skipped.length, 2)
  assert.deepEqual(events, [])
})

test('report formats and image output are independently selectable and HTML uses relative safe links', async t => {
  const out = await workspace(t)
  for (const [report, files] of [
    ['both', ['index.html', 'report.json']], ['html', ['index.html']], ['json', ['report.json']], ['none', []],
  ]) {
    const { connect, events } = simulator()
    const result = await runSuite(sample, out, connect, { report, screenshots: 'steps' })
    assert.equal(result.status, 'passed')
    assert.equal(result.complete, true)
    assert.equal(result.session.port, 4141)
    assert.deepEqual(events, ['run', 'capture', 'tap', 'close'])
    const dir = dirname(result.steps[1].result.path)
    assert.deepEqual((await readdir(dir)).sort(), [...files, 'step-2-test.png'])
    if (result.reportPath) {
      const saved = JSON.parse(await readFile(result.reportPath, 'utf8'))
      assert.equal(saved.durationMs, result.durationMs)
      assert.deepEqual(saved.steps, result.steps)
    }
    if (result.htmlPath) {
      const html = await readFile(result.htmlPath, 'utf8')
      assert.ok(!html.includes('<script>alert'))
      assert.match(html, /local-project · 4141/)
      assert.match(html, /href="step-2-test.png"/)
    }
  }
})

test('failure screenshots obey the allowlist, survive a failed step and do not hide the first error', async t => {
  const out = await workspace(t)
  const suite = { version: 1, name: 'failure', steps: [
    { op: 'assert', expect: { kind: 'route', url: '/missing' }, timeoutMs: 75 }, { op: 'route' },
  ] }
  for (const allowOps of [['assert', 'route'], ['assert', 'route', 'screenshot']]) {
    const { connect, events } = simulator()
    const result = await runSuite(suite, out, connect, { allowOps, report: 'none', screenshots: 'failure' })
    assert.equal(result.error.code, 'ASSERTION_FAILED')
    assert.equal(result.skipped[0].skip, 'previous-failure')
    assert.equal(events.includes('capture'), allowOps.includes('screenshot'))
    assert.equal(Boolean(result.failureScreenshot), allowOps.includes('screenshot'))
  }
})

test('diagnostics require an identified project and redact credential fields without hiding session metadata', async () => {
  const session = { app: { currentPage: () => ({ path: '/pages/home/index' }) } }
  const calls = []
  const invoke = async options => { calls.push(options); return { text: 'token=abc123&x=1' } }
  assert.ok((await collectDiagnostics(session, {}, invoke)).unavailable)
  assert.equal(calls.length, 0)
  session.project = 'sample'
  session.identity = { verified: true }
  const diagnostics = await collectDiagnostics(session, {}, invoke)
  assert.equal(calls.length, 4)
  assert.equal(calls[2].args.filePath, 'pages/home/index.wxml')
  assert.match(diagnostics.network.text, /token=\[hidden\]/)
  const clean = publicResult({ session, authorization: 'secret', query: { session: 'value' },
    result: { expected: { kind: 'data', path: 'account.token', equals: 'secret' }, actual: 'secret' } })
  assert.equal(clean.session.project, 'sample')
  assert.equal(clean.query.session, '[hidden]')
  assert.ok(!JSON.stringify(clean).includes('secret'))
})

test('CLI loads the default config, enforces observation even on direct commands and validates without a simulator', async t => {
  const cwd = await workspace(t)
  const file = join(cwd, 'mp-e2e.config.json')
  await writeFile(file, JSON.stringify({ mode: 'observe', port: 1 }))
  assert.match(command(cwd, ['run', fixture], 2).error.message, /Step 1/)
  assert.match(command(cwd, ['validate', fixture], 2).error.message, /Step 1/)
  assert.match(command(cwd, ['input', '--selector', '#message', '--value', 'test'], 2).error.message, /disabled/)
  assert.match(command(cwd, ['run', fixture, '--mode', 'run'], 2).error.message, /cannot expand/)
  const result = command(cwd, ['run', fixture, '--config', join(root, 'examples', 'quick.config.json'), '--mode', 'validate'])
  assert.equal(result.status, 'validated')
  assert.equal(result.plan.selected, 5)
  assert.equal(result.plan.total, 15)
  assert.deepEqual(await readdir(cwd), ['mp-e2e.config.json'])
})
