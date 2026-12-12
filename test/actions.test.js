import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkSuite } from '../src/spec.js'
import { executeStep } from '../src/steps.js'

const button = { selector: '#button' }
const changed = { kind: 'data', path: 'count', equals: 1 }

function fixture(elements, data = {}, page = {}) {
  return {
    currentPage: () => ({
      path: '/pages/home/index',
      $$: selector => elements[selector] ?? [],
      data: key => data[key],
      ...page,
    }),
  }
}

test('waits for a scoped target, then clicks it once and reads its effect', async () => {
  const data = { count: 0 }
  let queries = 0
  let calls = 0
  const host = {
    $$(selector) {
      assert.equal(selector, button.selector)
      return ++queries === 1 ? [] : [{ tap() { calls++; data.count++ } }]
    },
  }
  const app = fixture({ '#host': [host] }, data)
  const trace = {}
  const result = await executeStep(app, {
    op: 'tap', target: { ...button, scope: ['#host'] }, expect: changed, timeoutMs: 600,
  }, undefined, trace)
  assert.deepEqual(result, { expected: changed, before: 0, after: 1 })
  assert.equal(calls, 1)
  assert.equal(trace.dispatched, true)
  assert.equal(trace.phase, 'verify')
  assert.equal(trace.lastObserved, 1)
  assert.ok(trace.timings.locate >= 0)
})

test('rejects ambiguous scopes and disabled controls before dispatch', async () => {
  let calls = 0
  const control = {
    tap() { calls++ },
    property: name => name === 'disabled',
  }
  const host = { $$: () => [control] }
  const trace = {}
  const app = fixture({ '#many': [host, host], '#one': [host] }, { count: 0 })
  const step = { op: 'tap', target: { ...button, scope: ['#many'] }, expect: changed }
  await assert.rejects(executeStep(app, step, undefined, trace), { code: 'AMBIGUOUS_SCOPE' })
  assert.equal(trace.dispatched, false)
  await assert.rejects(executeStep(app, { ...step, target: { ...button, scope: ['#one'] } }, undefined, trace),
    { code: 'DISABLED_ELEMENT' })
  assert.equal(trace.phase, 'before')
  assert.equal(trace.dispatched, false)
  assert.equal(calls, 0)
})

test('distinguishes a readback timeout from a read with a different value', async () => {
  let calls = 0
  const app = fixture({ [button.selector]: [{ tap() { calls++ } }] }, {}, {
    data: () => calls ? new Promise(() => {}) : 0,
  })
  const trace = {}
  await assert.rejects(executeStep(app, { op: 'tap', target: button, expect: changed, timeoutMs: 75 }, undefined, trace),
    { code: 'READBACK_TIMEOUT' })
  assert.equal(calls, 1)
  assert.equal(trace.phase, 'verify')
  assert.equal(trace.dispatched, true)
  assert.equal(trace.lastObserved, 0)
})

test('retains dispatch evidence when a transport reply never returns', async () => {
  let calls = 0
  const control = { tap() { calls++; return new Promise(() => {}) } }
  const trace = {}
  const app = fixture({ [button.selector]: [control] }, { count: 0 })
  const step = { op: 'tap', target: button, expect: changed, timeoutMs: 75 }
  await assert.rejects(executeStep(app, step, undefined, trace), { code: 'TIMEOUT' })
  assert.equal(trace.phase, 'dispatch')
  assert.equal(trace.dispatched, true)
  assert.equal(calls, 1)
})

test('pages query results and exposes reusable IDs without reading input values by default', async () => {
  const fields = Array.from({ length: 64 }, (_, index) => ({
    tagName: 'input',
    text: () => '',
    attribute: name => ({ id: 'field-' + index, class: 'row', 'data-id': String(index) })[name],
    value() { throw new Error('The default query must not read values') },
  }))
  const app = fixture({ input: fields })
  const result = await executeStep(app, {
    op: 'query', target: { selector: 'input' }, offset: 60, limit: 2, attributes: ['data-id'],
  })
  assert.equal(result.truncated, true)
  assert.equal(result.groups[0].count, 64)
  assert.equal(result.groups[0].nextOffset, 62)
  assert.deepEqual(result.groups[0].elements[0], {
    index: 60, tag: 'input', text: '',
    attributes: { id: 'field-60', class: 'row', 'data-id': '60' },
    locator: { selector: '#field-60' },
  })
})

test('combines count, attribute, visibility and element property checks', async () => {
  const { selector } = button
  const control = {
    attribute: () => 'test',
    property: () => false,
    size: () => ({ width: 30, height: 40 }),
    offset: () => ({ left: 10, top: 30 }),
  }
  const pane = {
    size: () => ({ width: 40, height: 40 }),
    offset: () => ({ left: 0, top: 90 }),
  }
  const app = { ...fixture({ [selector]: [control], '#pane': [pane] }),
    systemInfo: () => ({ windowWidth: 100, windowHeight: 100 }) }
  const expect = {
    kind: 'all',
    conditions: [
      { kind: 'count', target: button, equals: 1 },
      { kind: 'attribute', target: button, name: 'aria-label', equals: 'test' },
      { kind: 'property', target: button, name: 'disabled', equals: false },
      { kind: 'visible', target: button, within: { selector: '#pane' }, equals: false },
      { kind: 'visible', target: button, equals: true },
    ],
  }
  assert.deepEqual((await executeStep(app, { op: 'assert', expect })).actual, [1, 'test', false, false, true])
})

test('reads nested horizontal scrolling and fails an exact target that gets clipped', async () => {
  const offsets = { scrollLeft: 0, scrollTop: 0 }
  let containerCalls = 0
  let pageCalls = 0
  const app = {
    ...fixture({
      '#pane': [{
        tagName: 'scroll-view',
        property: axis => offsets[axis],
        scrollTo(x, y) { containerCalls++; offsets.scrollLeft = Math.min(80, x); offsets.scrollTop = y },
      }],
    }, {}, { scrollTop: () => 3 }),
    pageScrollTo() { pageCalls++ },
  }
  const target = { selector: '#pane' }
  const moved = await executeStep(app, { op: 'scroll', target, left: 50 })
  assert.deepEqual(moved.after, { top: 0, left: 50 })
  const step = { op: 'scroll', target, left: 100, mode: 'position', timeoutMs: 90 }
  await assert.rejects(executeStep(app, step), error =>
    error.code === 'SCROLL_POSITION_NOT_REACHED' && error.details.actual.left === 80)
  assert.equal(containerCalls, 2)
  assert.equal(pageCalls, 0)
})

test('reads actual switch, checkbox and slider values and handles unchanged requests without touching them', async () => {
  const data = { toggled: false, selected: false }
  let count = 0
  let value = 5
  const app = fixture({
    switch: [{
      tagName: 'switch',
      property: name => name === 'checked' && data.toggled,
      tap() { count++; data.toggled = !data.toggled },
    }],
    checkbox: [{
      tagName: 'checkbox',
      property: name => name === 'checked' && data.selected,
      tap() { throw new Error('Expected the associated label to receive the click') },
    }],
    label: [{
      tap() { count++; data.selected = !data.selected },
    }],
    slider: [{
      tagName: 'slider',
      property: () => false,
      value: () => value,
      slideTo(next) { count++; value = next },
    }],
  }, data)
  const toggle = { op: 'switch', target: { selector: 'switch' }, checked: true }
  assert.deepEqual(await executeStep(app, toggle), { before: false, after: true, changed: true })
  assert.deepEqual(await executeStep(app, toggle), { before: true, after: true, changed: false })
  const check = { op: 'check', target: { selector: 'checkbox' }, via: { selector: 'label' }, checked: true,
    expect: { kind: 'data', path: 'selected', equals: true } }
  assert.deepEqual(await executeStep(app, check), { before: false, after: true, changed: true })
  const slide = { op: 'slider', target: { selector: 'slider' }, value: 20 }
  assert.deepEqual(await executeStep(app, slide), { before: 5, after: 20, changed: true })
  assert.equal(count, 3)
})

test('does not toggle a checkbox that changed while waiting for its associated label', async () => {
  let checked = false
  let lookups = 0
  let taps = 0
  const app = fixture({
    checkbox: [{ tagName: 'checkbox', property: name => name === 'checked' && checked }],
  }, {}, {
    $$(selector) {
      if (selector === 'checkbox') return [{ tagName: 'checkbox', property: name => name === 'checked' && checked }]
      if (++lookups === 1) return []
      checked = true
      return [{ tap() { taps++; checked = !checked } }]
    },
    data: () => checked,
  })
  const result = await executeStep(app, {
    op: 'check', target: { selector: 'checkbox' }, via: { selector: 'label' }, checked: true,
    expect: { kind: 'data', path: 'checked', equals: true },
  })
  assert.deepEqual(result, { before: true, after: true, changed: false })
  assert.equal(taps, 0)
})

test('recognizes a hidden element even when DevTools has no rectangle for it', async () => {
  const app = fixture({
    [button.selector]: [{
      style: name => name === 'display' ? 'none' : '',
      offset() { throw new Error('The hidden element has no layout rectangle') },
    }],
  })
  const result = await executeStep(app, {
    op: 'assert', expect: { kind: 'visible', target: button, equals: false },
  })
  assert.equal(result.actual, false)
})

test('rejects incomplete PNG screenshots before writing an evidence file', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+k7n0AAAAASUVORK5CYII=', 'base64')
  const directory = await mkdtemp(join(tmpdir(), 'mp-e2e-screenshot-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filename = join(directory, 'evidence.png')
  const app = { screenshot: () => png.subarray(0, -4).toString('base64') }
  await assert.rejects(executeStep(app, { op: 'screenshot' }, filename), { code: 'SCREENSHOT_FAILED' })
  assert.deepEqual(await readdir(directory), [])
})

test('confirms fast ordinary navigation against both the recorded stack and page readiness', async () => {
  const home = { path: 'pages/home/index', query: {} }
  const detail = { path: 'pages/detail/index', query: { from: 'home' }, data: () => true }
  const calls = []
  let stack = [home]
  let reads = 0
  const app = {
    currentPage: () => { reads++; return stack.at(-1) },
    pageStack: () => stack,
    callWxMethod(method, options) {
      calls.push([method, options])
      if (method === 'navigateTo') stack = [home, detail]
      if (method === 'navigateBack') stack = [home]
    },
  }
  const url = '/pages/detail/index?from=home'
  const result = await executeStep(app, { op: 'navigate', mode: 'navigateTo', url,
    expect: { kind: 'data', path: 'ready', equals: true } })
  assert.deepEqual(result.stack.map(route => route.path), ['/pages/home/index', '/pages/detail/index'])
  assert.deepEqual(result.route.query, { from: 'home' })
  const back = await executeStep(app, { op: 'back' })
  assert.deepEqual(back.stack, [{ path: '/pages/home/index', query: {} }])
  assert.deepEqual(calls, [['navigateTo', { url }], ['navigateBack', { delta: 1 }]])
  assert.equal(reads, 3)
})

test('same-route relaunch waits for a new page instead of accepting the previous stack', async () => {
  const old = { path: 'pages/home/index', query: {} }
  const next = { ...old }
  let top = old
  let count = 0
  let reads = 0
  const app = {
    currentPage() { reads++; return top },
    pageStack: () => [top],
    callWxMethod() {
      count++
      setTimeout(() => { top = next }, 35)
    },
  }
  await executeStep(app, { op: 'navigate', url: '/pages/home/index', timeoutMs: 600 })
  assert.equal(top, next)
  assert.equal(count, 1)
  assert.ok(reads > 1)
})

test('gesture uses one ordered touch sequence with checked coordinates and native confirm checks its effect', async () => {
  const data = { count: 0 }
  const events = []
  const target = { selector: '#touch' }
  const app = {
    ...fixture({
      [target.selector]: [{
        touchstart(event) { events.push(['start', event]) },
        touchmove(event) { events.push(['move', event]) },
        touchend(event) { events.push(['end', event]); data.count++ },
      }],
    }, data),
    native: () => ({ confirmModal() { data.count++ } }),
  }
  const swipe = { op: 'swipe', target, from: { x: 10, y: 20 }, to: { x: 30, y: 40 }, expect: changed }
  await executeStep(app, swipe)
  assert.deepEqual(events.map(([name]) => name), ['start', 'move', 'move', 'end'])
  assert.deepEqual(events[0][1].touches, [{ identifier: 0, clientX: 10, clientY: 20, pageX: 10, pageY: 20 }])
  assert.deepEqual(events.at(-1)[1], {
    touches: [], changedTouches: [{ identifier: 0, clientX: 30, clientY: 40, pageX: 30, pageY: 40 }],
  })
  const native = { op: 'native', action: 'confirmModal', expect: { ...changed, equals: 2 } }
  assert.equal((await executeStep(app, native)).after, 2)
})

test('validates added steps and rejects incomplete scroll and native calls without connecting', () => {
  const suite = { version: 1, name: 'capabilities' }
  const expect = { kind: 'all', conditions: [{ kind: 'count', target: button, equals: 1 }] }
  assert.equal(checkSuite({ ...suite, steps: [
    { op: 'query', target: { selector: 'button', scope: ['#test'] }, offset: 60, limit: 2 },
    { op: 'scroll', target: { selector: 'scroll-view' }, left: 10, mode: 'position' },
    { op: 'native', action: 'switchTab', url: '/pages/test/index', expect },
    { op: 'swiper', target: { selector: 'swiper' }, index: 2, expect },
  ] }).steps.length, 4)
  assert.throws(() => checkSuite({ ...suite, steps: [{ op: 'scroll', left: 10 }] }), { code: 'INVALID_ARGUMENT' })
  assert.throws(() => checkSuite({ ...suite, steps: [{ op: 'native', action: 'switchTab', expect }] }),
    { code: 'INVALID_ARGUMENT' })
})
