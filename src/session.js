import { randomBytes } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { deadline } from './deadline.js'
import { invokeIde, launchDevTools, resolveFile } from './devtools.js'
import { TestError } from './spec.js'
import { getPage, getRoute } from './steps.js'

const host = '127.0.0.1'
const require = createRequire(import.meta.url)
const sockets = new WeakMap()

async function measure(timings, phase, operation) {
  const started = performance.now()
  try {
    return await operation()
  } finally {
    timings[phase] = Math.round(performance.now() - started)
  }
}

function unusedPort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, host, () => {
      const { port } = server.address()
      server.close(error => error ? reject(error) : resolve(port))
    })
  })
}

function loadSdk() {
  // SDK 0.13.0 checks its version before returning a MiniProgram. Own the socket
  // before that check so any failed or timed-out handshake can release it.
  const fromSdk = createRequire(require.resolve('miniprogram-automator'))
  return {
    WebSocket: fromSdk('ws'),
    Transport: fromSdk('./Transport').default,
    Connection: fromSdk('./Connection').default,
    MiniProgram: fromSdk('./MiniProgram').default,
  }
}

export async function connectSdk(port, clock, timings, load = loadSdk) {
  let socket
  let app
  let phase = 'sdkLoad'
  try {
    const { WebSocket, Transport, Connection, MiniProgram } = await measure(timings, 'sdkLoad', load)
    phase = 'websocket'
    await measure(timings, 'websocket', () => clock.request(() => new Promise((resolve, reject) => {
      socket = new WebSocket(`ws://${host}:${port}`)
      socket.once('open', resolve)
      socket.on('error', reject)
      socket.once('close', () => reject(new Error('WebSocket closed during connection')))
    })))
    app = new MiniProgram(new Connection(new Transport(socket)))
    sockets.set(app, socket)
    phase = 'sdkHandshake'
    await measure(timings, 'sdkHandshake', () => clock.request(() => app.checkVersion()))
    return app
  } catch (error) {
    if (app) await disconnect(app)
    else socket?.terminate()
    throw new TestError(error.code === 'TIMEOUT' ? 'TIMEOUT' : 'CONNECT_FAILED', error.message, { phase })
  }
}

async function disconnect(app) {
  const socket = sockets.get(app)
  sockets.delete(app)
  try {
    await deadline(1000, 'Disconnect').request(() => app.disconnect())
  } catch {
    socket?.terminate()
  }
}

function compilingPage(error) {
  return error.code === 'PAGE_UNAVAILABLE' ||
    /getPageMetaByWebviewId|timeout waiting for automator response/i.test(error.message)
}

async function probePage(app, clock, timings, checkPageNodes, waitForPage) {
  let page = await measure(timings, 'readRoute', async () => {
    let last
    do {
      try {
        return await getPage(app, clock)
      } catch (error) {
        if (!waitForPage || !compilingPage(error)) {
          throw new TestError('PAGE_UNAVAILABLE', `Cannot read the current simulator page: ${error.message}`, {
            phase: 'readRoute',
          })
        }
        last = error
      }
    } while (await clock.wait())
    throw new TestError('PAGE_UNAVAILABLE', 'DevTools has no compiled simulator page. Compile the project and retry.', {
      phase: 'readRoute', nativeError: last?.message,
    })
  })
  if (checkPageNodes) {
    try {
      await measure(timings, 'queryWxml', async () => {
        let last
        do {
          try {
            if (last) page = await getPage(app, clock)
            return await clock.request(() => page.$$('view'))
          } catch (error) {
            if (!waitForPage || !compilingPage(error)) throw error
            last = error
          }
        } while (await clock.wait())
        throw last
      })
    } catch (error) {
      throw new TestError('PAGE_UNAVAILABLE', `Cannot query simulator WXML: ${error.message}`, { phase: 'queryWxml' })
    }
  }
  return getRoute(page)
}

async function resolveProject(project) {
  if (!project) return
  await resolveFile(join(project, 'project.config.json'), 'project.config.json')
  return realpath(project)
}

function markerResult(response) {
  return response?.result?.result ?? response?.result ?? response?.value ?? response
}

async function verifyTarget(app, { project, port, devtools, client, timeoutMs, ideTimeoutMs, invoke, timings }) {
  const token = randomBytes(24).toString('hex')
  const key = `__mp_e2e_${token}`
  const withProject = fnSource => invoke({
    project, devtools, client, timeoutMs: ideTimeoutMs, tool: 'automation_evaluate', args: { fnSource },
  })
  const writeMarker = `function(){const app=getApp(); Object.defineProperty(app,'${key}',{value:'${token}',configurable:true}); return app['${key}'];}`
  const clearMarker = `function(){const app=getApp(); if(app['${key}']==='${token}') delete app['${key}']; return !Object.prototype.hasOwnProperty.call(app,'${key}');}`
  let failure
  try {
    await measure(timings, 'identityWrite', async () => {
      const result = markerResult(await withProject(writeMarker))
      if (result !== token) {
        throw new TestError('PROJECT_UNVERIFIED', 'DevTools did not confirm the project identity marker.')
      }
    })
    const readMarker = `function(){return getApp()['${key}'] || null;}`
    const actual = await measure(timings, 'identityRead', () =>
      deadline(timeoutMs, 'Read project identity').request(() => app.evaluate(readMarker)))
    if (actual !== token) {
      throw new TestError('PROJECT_MISMATCH', `Automation port ${port} does not match ${project}. Run start with the intended project.`)
    }
  } catch (error) {
    failure = error
  }
  if (failure?.code !== 'IDE_AUTH_PENDING' && failure?.code !== 'INVALID_ARGUMENT') {
    try {
      await measure(timings, 'identityClear', async () => {
        if (markerResult(await withProject(clearMarker)) !== true) {
          throw new Error('DevTools did not confirm marker removal')
        }
      })
    } catch (error) {
      if (!failure) failure = new TestError('PROJECT_UNVERIFIED', 'Cannot clear the project identity marker. Restart the intended simulator and retry.')
      failure.details = { ...failure.details, cleanup: error.message }
    }
  }
  if (failure) throw failure
}

export async function connectTarget({
  project, port, devtools, idePort, timeoutMs = 10000, startupTimeoutMs = 120000,
  client, launch = false, checkPageNodes = false, readOnly = false,
}, { connect = connectSdk, startDevTools = launchDevTools, invoke = invokeIde, findPort = unusedPort } = {}) {
  if (launch && !project) throw new TestError('INVALID_ARGUMENT', 'Provide --project to start DevTools.')
  if (!launch && port === undefined) {
    throw new TestError('INVALID_ARGUMENT', 'Provide an existing --port or start the project with --project.')
  }
  if (!launch && !project && !readOnly) {
    throw new TestError('INVALID_ARGUMENT', 'Provide --project before running simulator actions. Port-only connections can inspect pages.')
  }
  const started = performance.now()
  const timings = {}
  const projectPath = await measure(timings, 'resolveProject', () => resolveProject(project))
  const startupRemaining = () => Math.max(0, Math.ceil(startupTimeoutMs - (performance.now() - started)))
  let requestedPort = port
  let app
  let phase = 'launch'
  try {
    if (launch) {
      requestedPort ??= await findPort()
      const remaining = startupRemaining()
      if (remaining === 0) throw new TestError('DEVTOOLS_CLI_TIMEOUT', 'Startup deadline expired before DevTools could start.')
      const launched = await measure(timings, 'devtoolsLaunch', () => startDevTools({
        project: projectPath, devtools: devtools ?? process.env.WECHAT_DEVTOOLS_CLI, requestedPort, idePort,
        timeoutMs: remaining, timings,
      }))
      port = launched.port
    }
    phase = 'connect'
    let simulatorDeadline
    const getClock = () => simulatorDeadline ??= deadline(
      launch ? startupRemaining() : timeoutMs, `Simulator on port ${port}`,
    )
    const clock = {
      request: operation => getClock().request(operation),
      wait: () => getClock().wait(),
    }
    app = await connect(port, clock, timings)
    phase = 'page'
    const route = await probePage(app, clock, timings, checkPageNodes || launch, launch)
    const identity = { verified: Boolean(projectPath), source: 'port-only' }
    if (launch) identity.source = 'devtools-launch'
    else if (projectPath) {
      phase = 'identity'
      await verifyTarget(app, {
        project: projectPath, port, devtools, client, timeoutMs, ideTimeoutMs: startupTimeoutMs, invoke, timings,
      })
      identity.source = 'project-marker'
    }
    timings.total = Math.round(performance.now() - started)
    let closing
    const close = () => closing ??= measure(timings, 'close', () => disconnect(app))
    return { app, close, project: projectPath, port, requestedPort, route, identity, timings }
  } catch (error) {
    if (app) await measure(timings, 'close', () => disconnect(app))
    timings.total = Math.round(performance.now() - started)
    const code = {
      launch: 'DEVTOOLS_START_FAILED', connect: 'CONNECT_FAILED', page: 'PAGE_UNAVAILABLE', identity: 'PROJECT_UNVERIFIED',
    }[phase]
    throw new TestError(error instanceof TestError && error.code !== 'TIMEOUT' ? error.code : code,
      error.message, { phase, ...error.details, project: projectPath, port, requestedPort, timings })
  }
}
