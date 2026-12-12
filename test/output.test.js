import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { collectDiagnostics, publicResult } from '../src/diagnostics.js'
import { runSuite } from '../src/runner.js'

const suite = { version: 1, name: 'Report output', steps: [{ op: 'route' }] }
const app = { currentPage: () => ({ path: 'pages/home/index' }) }

async function temporaryOutput(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mp-e2e-output-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

test('a failed JSON report leaves a failure status in the HTML and no JSON file link', async t => {
  const output = await temporaryOutput(t)
  let runDirectory
  const result = await runSuite(suite, output, async () => ({
    app,
    async close() {
      const entries = await readdir(output)
      assert.equal(entries.length, 1)
      assert.match(entries[0], /^run-/)
      runDirectory = join(output, entries[0])
      await mkdir(join(runDirectory, 'report.json'))
    },
  }), { report: 'both' })

  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.complete, false)
  assert.equal(result.steps.length, 1)
  assert.equal(result.steps[0].ok, true)
  assert.ok(result.reportError?.code)
  assert.equal(result.reportPath, undefined)
  assert.equal(result.htmlPath, join(runDirectory, 'index.html'))
  assert.equal((await stat(join(runDirectory, 'report.json'))).isDirectory(), true)
  const html = await readFile(result.htmlPath, 'utf8')
  assert.match(html, /<strong class="failed">执行失败<\/strong>/)
  assert.doesNotMatch(html, /href="[^"]*report\.json"/)
})

test('an existing file at the output root fails before connection and identifies the skipped step', async t => {
  const output = join(await temporaryOutput(t), 'occupied')
  await writeFile(output, 'existing content')
  let connections = 0
  const result = await runSuite(suite, output, async () => {
    connections++
    return { app, close() {} }
  })

  assert.equal(connections, 0)
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.equal(result.complete, false)
  assert.equal(result.error.phase, 'report-preflight')
  assert.deepEqual(result.steps, [])
  assert.deepEqual(result.skipped, [{ number: 1, op: 'route', skip: 'report-preflight' }])
  assert.equal(result.reportPath, undefined)
  assert.equal(result.htmlPath, undefined)
  assert.equal(await readFile(output, 'utf8'), 'existing content')
})

test('diagnostic text hides complete cookie and Basic authorization headers and token values with spaces', async () => {
  const headers = 'Cookie: sid=fixture-one; prefs=fixture-two\nAuthorization: Basic fixture-three\nHTTP 503'
  const body = JSON.stringify({ token: 'fixture-four with spaces', status: 'retry' })
  const source = { app, project: 'fixture', identity: { verified: true } }
  const diagnostics = await collectDiagnostics(source, {}, async ({ tool }) => ({
    text: tool === 'get_simulator_console' ? headers : body,
  }))

  for (const output of [diagnostics.console.text, publicResult({ headers }).headers]) {
    assert.match(output, /Cookie: \[hidden\]\nAuthorization: \[hidden\]\nHTTP 503/)
    assert.doesNotMatch(output, /fixture-one|fixture-two|fixture-three/)
  }
  for (const output of [diagnostics.network.text, publicResult({ body }).body]) {
    assert.match(output, /\[hidden\]/)
    assert.match(output, /retry/)
    assert.doesNotMatch(output, /fixture-four|with spaces/)
  }
})

test('nested conditions redact credential expectations and observations at the same positions', () => {
  const expect = {
    kind: 'all',
    conditions: [
      { kind: 'data', path: 'isReady', equals: true },
      { kind: 'all', conditions: [
        { kind: 'data', path: 'account.token', equals: 'fixture-expected' },
        { kind: 'data', path: 'account.name', equals: 'Sam' },
      ] },
    ],
  }
  const observed = [true, ['fixture-observed with spaces', 'Sam']]
  const result = publicResult({
    step: { op: 'assert', expect },
    trace: { lastObserved: observed },
    result: { expected: expect, actual: observed },
    error: { details: { expected: expect, actual: observed } },
  })

  assert.equal(result.step.expect.conditions[1].conditions[0].equals, '[hidden]')
  assert.deepEqual(result.trace.lastObserved, [true, ['[hidden]', 'Sam']])
  assert.deepEqual(result.result.actual, result.trace.lastObserved)
  assert.deepEqual(result.error.details.actual, result.trace.lastObserved)
  assert.doesNotMatch(JSON.stringify(result), /fixture-expected|fixture-observed|with spaces/)
})

test('credential observations and encoded JSON are masked without changing output paths', () => {
  const file = join(tmpdir(), 'token=fixture', 'run', 'report.json')
  const conditions = [
    { kind: 'data', path: 'account["token"]', equals: 'sensitive' },
    { kind: 'attribute', name: 'authorization', equals: 'sensitive' },
    { kind: 'property', name: 'sessionKey', equals: 'sensitive' },
  ]
  const clean = publicResult({
    reportPath: file,
    expected: { kind: 'all', conditions },
    actual: conditions.map(() => 'sensitive'),
    log: JSON.stringify({ accessToken: 'quoted "sensitive" text', message: 'ok' }),
  })
  assert.equal(clean.reportPath, file)
  assert.deepEqual(JSON.parse(clean.log), { accessToken: '[hidden]', message: 'ok' })
  assert.ok(!JSON.stringify(clean).includes('sensitive'))
})
