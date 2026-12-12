import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { deadline } from './deadline.js'
import { TestError } from './spec.js'
import { findElements, inspectElements, inVisibleRange, locateElement, readOptionalProperty } from './elements.js'
import { controlAction, gestureAction, scrollAction } from './actions.js'

const defaultTimeout = 10_000
const minimumReadBudgetMs = 10

export async function getPage(app, clock) {
  const page = await clock.request(() => app.currentPage())
  if (!page?.path) throw new TestError('PAGE_UNAVAILABLE', 'The simulator has no current page')
  return page
}

function normalizePath(path) {
  return '/' + path.replace(/^\/+/, '')
}

export function getRoute(page) {
  return { path: normalizePath(page.path), query: page.query ?? {} }
}

function routeFromUrl(url) {
  const mark = url.indexOf('?')
  const path = mark === -1 ? url : url.slice(0, mark)
  const query = mark === -1 ? '' : url.slice(mark + 1)
  return { path: normalizePath(path), query: Object.fromEntries(new URLSearchParams(query)) }
}

function matchesRoute(expected, actual, exactQuery = false) {
  return expected.path === actual.path && (!exactQuery || Object.keys(expected.query).length === Object.keys(actual.query).length)
    && Object.entries(expected.query).every(
      ([key, value]) => Object.hasOwn(actual.query, key) && String(actual.query[key]) === String(value),
    )
}

async function inspectPage(app, step, clock) {
  const page = await getPage(app, clock)
  const route = getRoute(page)
  return step.op === 'route' ? { route } : inspectElements(page, route, step, clock)
}

async function observe(app, condition, clock) {
  if (condition.kind === 'all') {
    const results = []
    for (const child of condition.conditions) results.push(await observe(app, child, clock))
    return { matched: results.every(result => result.matched), actual: results.map(result => result.actual) }
  }

  const page = await getPage(app, clock)
  if (condition.kind === 'route') {
    const actual = getRoute(page)
    return { matched: matchesRoute(routeFromUrl(condition.url), actual, condition.exactQuery), actual }
  }
  if (condition.kind === 'data') {
    const actual = await clock.request(() => page.data(condition.path))
    return { matched: isDeepStrictEqual(actual, condition.equals), actual }
  }

  const elements = await findElements(page, condition.target, clock)
  const count = elements.length
  if (condition.kind === 'exists' || condition.kind === 'count') {
    const actual = condition.kind === 'exists' ? count > 0 : count
    return { matched: actual === condition.equals, actual, count }
  }
  if (condition.kind === 'visible' && count === 0) return { matched: condition.equals === false, actual: false, count }
  if (count !== 1) return { matched: false, count }

  const [element] = elements
  let actual
  switch (condition.kind) {
    case 'text':
      actual = await clock.request(() => element.text())
      break
    case 'value':
      actual = await clock.request(() => element.value())
      break
    case 'attribute':
      actual = await clock.request(() => element.attribute(condition.name))
      break
    case 'property':
      actual = await readOptionalProperty(element, condition.name, clock)
      break
    case 'visible':
      actual = await inVisibleRange(app, page, element, condition.within, clock)
      break
  }
  return { matched: isDeepStrictEqual(actual, condition.equals), actual }
}

function runContext(app, step, trace) {
  const timeoutMs = step.timeoutMs ?? (['navigate', 'back'].includes(step.op) ? 20000 : defaultTimeout)
  const expiresAt = performance.now() + timeoutMs
  const clock = deadline(timeoutMs, step.op)
  trace.dispatched = false
  trace.timings = {}
  const page = () => getPage(app, clock)
  const read = condition => observe(app, condition, clock)

  async function at(phase, operation) {
    trace.phase = phase
    const started = performance.now()
    try {
      return await operation()
    } finally {
      trace.timings[phase] = (trace.timings[phase] ?? 0) + Math.round(performance.now() - started)
    }
  }

  async function verify(operation, expected, code = 'ASSERTION_FAILED') {
    return at('verify', async () => {
      let last
      do {
        try {
          last = await operation()
        } catch (error) {
          if (error.code !== 'TIMEOUT' && !/timeout waiting for automator response/i.test(error.message)) throw error
          throw new TestError('READBACK_TIMEOUT', 'DevTools did not complete a state read within the step deadline',
            { expected, actual: last?.actual, matchCount: last?.count, cause: error.message })
        }
        trace.lastObserved = last.actual
        if (last.matched) return last.actual
      } while (await clock.wait() && expiresAt - performance.now() >= minimumReadBudgetMs)
      throw new TestError(code, 'Expected state was not observed before the deadline',
        { expected, actual: last?.actual, matchCount: last?.count })
    })
  }

  return {
    clock, page, read, at, verify,
    record: value => { trace.lastObserved = value },
    locate: target => at('locate', () => locateElement(page, target, clock)),
    dispatch: operation => at('dispatch', () => clock.request(() => {
      trace.dispatched = true
      return operation()
    })),
    async before(expect) {
      const result = await at('before', () => read(expect))
      trace.lastObserved = result.actual
      if (result.matched) {
        throw new TestError('ALREADY_SATISFIED', 'The expected state was already true before the action',
          { expected: expect, actual: result.actual })
      }
      return result.actual ?? null
    },
  }
}

async function navigate(app, step, ctx) {
  const { clock } = ctx
  const back = step.op === 'back'
  const mode = back ? 'navigateBack' : step.mode ?? 'reLaunch'
  const previous = await ctx.at('before', () => clock.request(() => app.pageStack()))
  if (back && previous.length < 2) throw new TestError('NO_BACK_ROUTE', 'The page stack has no previous page')
  const oldTop = previous.at(-1)
  const expected = back ? getRoute(previous.at(-2)) : routeFromUrl(step.url)
  const url = back ? undefined : step.url.startsWith('/') ? step.url : '/' + step.url
  const prefix = {
    navigateBack: previous.slice(0, -1),
    navigateTo: previous,
    redirectTo: previous.slice(0, -1),
    reLaunch: [],
    switchTab: [],
  }[mode]
  const depth = back ? prefix.length : prefix.length + 1

  await ctx.dispatch(async () => {
    const pluginPage = /^\/?plugin:\/\//.test(oldTop?.path ?? '')
    const result = pluginPage || typeof app.callWxMethod !== 'function'
      ? await (back ? app.navigateBack() : app[mode](url))
      : await app.callWxMethod(mode, back ? { delta: 1 } : { url })
    if (typeof result?.errMsg === 'string' && /:fail\b/.test(result.errMsg)) {
      throw new TestError('NAVIGATION_FAILED', result.errMsg, { mode, url })
    }
  })

  const state = await ctx.verify(async () => {
    const page = await clock.request(() => app.currentPage())
    const stack = await clock.request(() => app.pageStack())
    const route = page?.path ? getRoute(page) : null
    const stackRoutes = stack.map(getRoute)
    const top = stack.at(-1)
    const keepsPrefix = prefix.every((old, index) => {
      const actual = stack[index]
      return actual?.path && matchesRoute(getRoute(old), getRoute(actual), true)
    })
    const newPage = ['navigateTo', 'redirectTo', 'reLaunch'].includes(mode)
    const visibleTop = route && top?.path && matchesRoute(route, getRoute(top), true)
      && (typeof app.callWxMethod !== 'function' || page === top)
    const matched = visibleTop && stack.length === depth && keepsPrefix
      && matchesRoute(expected, route, true) && (!newPage || page !== oldTop)
    if (matched && typeof page.$$ === 'function') await clock.request(() => page.$$('view'))
    return { matched, actual: { route, stack: stackRoutes } }
  }, { route: expected, stackDepth: depth, mode }, 'NAVIGATION_NOT_CONFIRMED')

  if (step.expect) await ctx.verify(() => ctx.read(step.expect), step.expect)
  return state
}

async function nativeAction(app, step, ctx) {
  const native = typeof app.native === 'function' ? app.native() : undefined
  if (typeof native?.[step.action] !== 'function') {
    throw new TestError('UNSUPPORTED_ACTION', 'The simulator does not expose that native action', { action: step.action })
  }
  const before = await ctx.before(step.expect)
  await ctx.dispatch(async () => {
    const result = await (step.action === 'switchTab' ? native.switchTab({ url: normalizePath(step.url) }) : native[step.action]())
    if (typeof result?.errMsg === 'string' && /:fail\b/.test(result.errMsg)) {
      throw new TestError('NATIVE_ACTION_FAILED', result.errMsg, { action: step.action })
    }
  })
  const after = await ctx.verify(() => ctx.read(step.expect), step.expect)
  return { expected: step.expect, before, after }
}

const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const pngEnd = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])

export async function capture(app, filename, clock) {
  const path = resolve(filename)
  const data = await clock.request(() => app.screenshot())
  const bytes = typeof data === 'string' ? Buffer.from(data, 'base64') : Buffer.alloc(0)
  if (bytes.length < 45 || !bytes.subarray(0, pngHeader.length).equals(pngHeader)
    || !bytes.subarray(-pngEnd.length).equals(pngEnd)) {
    throw new TestError('SCREENSHOT_FAILED', 'DevTools did not return a complete PNG screenshot')
  }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes, { flag: 'wx' })
  return { path }
}

// The SDK serializes this function and runs it inside the simulator.
function replyToRequest(options, rule) {
  if (options.url !== rule.url || (options.method || 'GET').toUpperCase() !== rule.method) {
    return this.origin(options)
  }
  const response = { statusCode: rule.statusCode, data: rule.data, header: {}, errMsg: 'request:ok' }
  return new Promise(resolve => setTimeout(() => resolve(response), rule.delayMs))
}

export function mockedMethod(step) {
  if (step.op === 'mock-request') return 'request'
  if (step.op === 'mock-dialog') return step.action.startsWith('authorize') ? 'authorize' : 'showModal'
}

export async function executeStep(app, step, screenshotPath, trace = {}) {
  const ctx = runContext(app, step, trace)
  switch (step.op) {
    case 'mock-request': {
      const { method = 'GET', url, statusCode = 200, delayMs = 0, data } = step
      await ctx.dispatch(() => app.mockWxMethod('request', replyToRequest, { method, url, statusCode, delayMs, data }))
      return { method, url, statusCode, delayMs }
    }
    case 'mock-dialog': {
      const method = mockedMethod(step)
      const confirm = step.action === 'confirmModal'
      const reply = method === 'showModal'
        ? { confirm, cancel: !confirm, errMsg: 'showModal:ok' }
        : { errMsg: step.action === 'authorizeAllow' ? 'authorize:ok' : 'authorize:fail auth deny' }
      await ctx.dispatch(() => app.mockWxMethod(method, reply))
      return { simulated: true, method, action: step.action }
    }
    case 'route':
    case 'query':
    case 'ui-tree':
      return ctx.at('observe', () => inspectPage(app, step, ctx.clock))
    case 'navigate':
    case 'back':
      return navigate(app, step, ctx)
    case 'tap':
    case 'longpress':
    case 'input':
    case 'switch':
    case 'check':
    case 'slider':
    case 'swiper':
      return controlAction(step, ctx)
    case 'swipe':
    case 'drag':
      return gestureAction(step, ctx)
    case 'scroll':
      return scrollAction(app, step, ctx)
    case 'native':
      return nativeAction(app, step, ctx)
    case 'assert':
      return { expected: step.expect, actual: await ctx.verify(() => ctx.read(step.expect), step.expect) }
    case 'screenshot':
      return ctx.at('capture', () => capture(app, screenshotPath, ctx.clock))
    default:
      throw new TestError('INVALID_ARGUMENT', 'Unknown step operation: ' + step.op)
  }
}
