import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { deadline } from '../src/deadline.js'
import { invokeIde, launchResult } from '../src/devtools.js'
import { connectSdk, connectTarget } from '../src/session.js'
import { TestError } from '../src/spec.js'

const project = fileURLToPath(new URL('../examples/miniapp/', import.meta.url))

function simulatedApp(evaluate = async () => null) {
  const state = { closed: 0, probes: 0 }
  const app = {
    evaluate,
    currentPage: async () => ({ path: 'pages/home/index', $$: async () => { state.probes++ } }),
    disconnect: async () => { state.closed++ },
  }
  return { app, state }
}

test('start reuses one connection on the assigned port', async () => {
  const { app, state } = simulatedApp()
  const seen = []
  const session = await connectTarget({ project, launch: true, idePort: 10001 }, {
    findPort: async () => 9420,
    startDevTools: async ({ requestedPort, idePort }) => {
      seen.push({ requestedPort, idePort })
      return { port: 9421 }
    },
    connect: async port => {
      seen.push(port)
      return app
    },
  })
  assert.deepEqual(seen, [{ requestedPort: 9420, idePort: 10001 }, 9421])
  assert.equal(session.app, app)
  assert.equal(session.port, 9421)
  assert.equal(session.requestedPort, 9420)
  assert.equal(session.identity.source, 'devtools-launch')
  assert.equal(state.probes, 1)
  await session.close()
  await session.close()
  assert.equal(state.closed, 1)
  assert.equal(typeof session.timings.close, 'number')
})

test('native auto reports the remapped port, or the final IDE error', () => {
  assert.deepEqual(launchResult({
    stdout: 'Opened project\n{\n  "autoPort": 9421,\n  "requestedAutoPort": 9420\n}\n',
    stderr: '',
  }, 9420), { port: 9421, requestedPort: 9420 })
  assert.deepEqual(launchResult({
    stdout: 'Opened project\r\n  {\r\n    "autoPort": 9421\r\n  }\r\nFinished\r\n',
    stderr: '',
  }, 9420), { port: 9421, requestedPort: 9420 })
  assert.throws(() => launchResult({
    stdout: 'IDE may already started at port 10001, trying to connect\n',
    stderr: '[error] wait IDE port timeout\n',
  }, 9420), error => error.code === 'IDE_PORT_TIMEOUT' &&
    error.details.nativeError === '[error] wait IDE port timeout')
})

test('DevTools command reports a nested tool error through its .bat launcher', {
  skip: process.platform !== 'win32',
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mp-e2e-devtools-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const fakeAppId = 'wx' + '0'.repeat(16)
  const response = { ok: true, result: { success: false, message: 'Fixture error AppID ' + fakeAppId } }
  await writeFile(join(directory, 'wechatide.bat'), '@echo off\r\necho ' + JSON.stringify(response) + '\r\n')
  await assert.rejects(invokeIde({
    devtools: join(directory, 'cli.bat'), project, tool: 'compile_wxml', timeoutMs: 5000,
  }), { code: 'IDE_TOOL_FAILED', message: 'Fixture error AppID [AppID hidden]' })
})

test('failed native auto avoids including command arguments in diagnostic details', () => {
  assert.throws(() => launchResult({
    stdout: '',
    stderr: 'Command failed: cli.bat auto --ignored fixture-credential',
    error: Object.assign(new Error('Command failed: cli.bat auto --ignored fixture-credential'), { code: 1 }),
  }, 9420), error => error.code === 'DEVTOOLS_START_FAILED' && error.details.nativeError === 1)
})

test('startup refreshes the page before repeating a WXML probe that went stale', async () => {
  let routeQueries = 0
  let staleProbes = 0
  let currentProbes = 0
  const { app } = simulatedApp()
  app.currentPage = async () => {
    if (++routeQueries === 1) return {
      path: 'pages/old/index',
      $$: async () => {
        staleProbes++
        throw new Error('getPageMetaByWebviewId(...) is null')
      },
    }
    return { path: 'pages/home/index', $$: async () => { currentProbes++ } }
  }
  const session = await connectTarget({ project, port: 9420, launch: true, startupTimeoutMs: 2000 }, {
    startDevTools: async () => ({ port: 9421 }),
    connect: async () => app,
  })
  await session.close()
  assert.equal(staleProbes, 1)
  assert.equal(currentProbes, 1)
  assert.equal(session.route.path, '/pages/home/index')
})

test('an exhausted startup budget does not launch an IDE process', async () => {
  await assert.rejects(connectTarget({ project, launch: true, startupTimeoutMs: 0 }, {
    findPort: async () => 9420,
    startDevTools: async () => assert.fail('launched with no remaining time'),
    connect: async () => assert.fail('opened a simulator socket'),
  }), { code: 'DEVTOOLS_CLI_TIMEOUT' })
})

test('a starting project waits on the existing connection while its page compiles', async () => {
  const { app, state } = simulatedApp()
  let routeQueries = 0
  app.currentPage = async () => {
    routeQueries++
    if (routeQueries === 1) throw new Error('getPageMetaByWebviewId(...) is null')
    if (routeQueries === 2) throw new Error('timeout waiting for automator response')
    return { path: 'pages/home/index', $$: async () => { state.probes++ } }
  }
  let connections = 0
  const session = await connectTarget({ project, port: 9420, launch: true, timeoutMs: 1000 }, {
    startDevTools: async () => ({ port: 9421 }),
    connect: async () => {
      connections++
      return app
    },
  })
  await session.close()
  assert.equal(routeQueries, 3)
  assert.equal(connections, 1)
  assert.equal(state.probes, 1)
})

test('project attach writes and clears only through the named project', async () => {
  for (const same of [true, false]) {
    const calls = []
    let token
    const { app, state } = simulatedApp(async code => {
      calls.push('read socket')
      assert.match(code, /return getApp\(\)\[/)
      return same ? token : null
    })
    const result = connectTarget({ project, port: 9421 }, {
      connect: async () => app,
      invoke: async ({ project: selectedProject, args, tool }) => {
        assert.equal(tool, 'automation_evaluate')
        assert.ok(project.startsWith(selectedProject))
        if (args.fnSource.includes('Object.defineProperty')) {
          calls.push('write project')
          token = args.fnSource.match(/value:'([a-f0-9]+)'/)[1]
          return { success: true, result: { result: token } }
        }
        calls.push('clear project')
        assert.ok(args.fnSource.includes(token))
        return { success: true, result: { result: true } }
      },
    })
    if (same) {
      const session = await result
      assert.equal(session.identity.source, 'project-marker')
      await session.close()
    } else {
      await assert.rejects(result, { code: 'PROJECT_MISMATCH' })
    }
    assert.deepEqual(calls, ['write project', 'read socket', 'clear project'])
    assert.equal(state.closed, 1)
  }
})

test('pending approval closes the connection and starts no further IDE calls', async () => {
  const { app, state } = simulatedApp()
  let calls = 0
  await assert.rejects(connectTarget({ project, port: 9421 }, {
    connect: async () => app,
    invoke: async () => {
      calls++
      throw new TestError('IDE_AUTH_PENDING', 'Awaiting approval')
    },
  }), { code: 'IDE_AUTH_PENDING' })
  assert.equal(calls, 1)
  assert.equal(state.closed, 1)
})

test('port-only inspection reads the route and mutation is rejected before connecting', async () => {
  const { app } = simulatedApp()
  const session = await connectTarget({ port: 9421, readOnly: true }, {
    connect: async () => app,
    invoke: async () => assert.fail('queried an unrequested IDE project'),
  })
  assert.deepEqual(session.identity, { verified: false, source: 'port-only' })
  assert.equal(session.route.path, '/pages/home/index')
  await session.close()
  await assert.rejects(connectTarget({ port: 9421 }, {
    connect: async () => assert.fail('connected without a project'),
  }), { code: 'INVALID_ARGUMENT' })
})

test('SDK socket is released on timeout, version failure and SDK disconnect failure', async () => {
  for (const mode of ['connect', 'reject', 'handshake', 'disconnect']) {
    let socket
    class WebSocket extends EventEmitter {
      constructor() {
        super()
        socket = this
        if (mode !== 'connect') queueMicrotask(() => this.emit('open'))
      }

      terminate() {
        this.terminated = true
      }
    }
    class Transport {}
    class Connection {}
    class MiniProgram {
      checkVersion() {
        return ['disconnect', 'reject'].includes(mode) ? Promise.reject(new Error('invalid version')) : new Promise(() => {})
      }

      async disconnect() {
        if (mode === 'disconnect') throw new Error('disconnect failed')
        socket.terminate()
      }
    }
    const loading = () => ({ WebSocket, Connection, Transport, MiniProgram })
    const timings = {}
    await assert.rejects(connectSdk(9421, deadline(50, 'Test'), timings, loading),
      ['disconnect', 'reject'].includes(mode) ? /invalid version/ : { code: 'TIMEOUT' })
    assert.equal(socket.terminated, true)
  }
})
