import test from 'node:test'
import assert from 'node:assert/strict'
import { runSuite } from '../src/runner.js'
import { planSuite } from '../src/config.js'

const request = { op: 'mock-request', url: 'https://test.invalid/list', statusCode: 503, data: { items: [] } }
const modal = { op: 'mock-dialog', action: 'cancelModal' }
const denied = { op: 'mock-dialog', action: 'authorizeCancel' }

function simulator({ failRestore, failInstall } = {}) {
  const calls = []
  const methods = new Map()
  const app = {
    mockWxMethod(method, response, rule) {
      calls.push('install:' + method)
      methods.set(method, async options => {
        if (typeof response !== 'function') return response
        return response.call({ origin: () => 'origin' }, options, rule)
      })
      if (failInstall === method) throw new Error('mock installation failed')
    },
    restoreWxMethod(method) {
      calls.push('restore:' + method)
      if (failRestore === method) throw new Error('restore failed')
    },
  }
  const connect = async () => ({ app, close() { calls.push('close') } })
  return { connect, calls, methods }
}

function run(steps, connect, options = {}) {
  return runSuite({ version: 1, name: 'simulator', steps }, '.', connect, { report: 'none', ...options })
}

test('request mocking only changes the specified method and URL and always gets restored', async () => {
  const { connect, calls, methods } = simulator()
  const result = await run([request, request], connect)
  assert.equal(result.status, 'passed')
  assert.deepEqual(result.restored, { request: true })
  const send = methods.get('request')
  assert.equal((await send({ url: request.url })).statusCode, 503)
  assert.equal(await send({ url: request.url, method: 'POST' }), 'origin')
  assert.equal(await send({ url: 'https://test.invalid/other' }), 'origin')
  assert.deepEqual(calls, ['install:request', 'install:request', 'restore:request', 'close'])
})

test('dialog simulation distinguishes cancellation, confirmation and the two authorization branches', async () => {
  const { connect, methods } = simulator()
  const result = await run([modal, denied], connect)
  assert.deepEqual(result.restored, { showModal: true, authorize: true })
  assert.equal((await methods.get('showModal')()).cancel, true)
  assert.equal((await methods.get('authorize')()).errMsg, 'authorize:fail auth deny')
  const positive = await run([{ ...modal, action: 'confirmModal' }, { ...denied, action: 'authorizeAllow' }], connect)
  assert.equal(positive.steps[1].result.simulated, true)
  assert.equal((await methods.get('showModal')()).confirm, true)
  assert.equal((await methods.get('authorize')()).errMsg, 'authorize:ok')
})

test('mocks are subject to mode and allowOps, stop limits still restore dispatched methods', async () => {
  const suite = { steps: [request, modal] }
  assert.throws(() => planSuite(suite, { mode: 'observe' }), /mock-request/)
  assert.throws(() => planSuite(suite, { allowOps: ['mock-request'] }), /mock-dialog/)
  const { connect, calls } = simulator()
  const result = await run(suite.steps, connect, { throughStep: 1 })
  assert.equal(result.status, 'partial')
  assert.deepEqual(calls, ['install:request', 'restore:request', 'close'])
})

test('installation and recovery failures stay distinct and remaining methods are still restored', async () => {
  const { connect, calls } = simulator({ failRestore: 'request', failInstall: 'showModal' })
  const result = await run([request, modal, denied], connect)
  assert.equal(result.status, 'failed')
  assert.equal(result.error.message, 'mock installation failed')
  assert.equal(result.cleanupError.message, 'restore failed')
  assert.deepEqual(result.restored, { request: false, showModal: true })
  assert.deepEqual(calls, ['install:request', 'install:showModal', 'restore:request', 'restore:showModal', 'close'])
})
