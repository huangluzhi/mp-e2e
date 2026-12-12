import { setTimeout as delay } from 'node:timers/promises'
import { TestError } from './spec.js'
import { findElements, readChecked, requireEnabled } from './elements.js'

function requireMethod(element, method, op) {
  if (typeof element[method] !== 'function') {
    throw new TestError('UNSUPPORTED_ELEMENT', 'The target does not support the requested operation',
      { tag: element.tagName, operation: op })
  }
}

async function confirmChange(ctx, step, operation) {
  const before = await ctx.before(step.expect)
  await ctx.dispatch(operation)
  const after = await ctx.verify(() => ctx.read(step.expect), step.expect)
  return { expected: step.expect, before, after }
}

async function setControl(element, step, ctx, control) {
  const { target, via } = step
  const { method, read, wanted } = control
  if (!via) requireMethod(element, method, step.op)
  let before = await ctx.at('before', () => read(element))
  let trigger = element
  if (via && before !== wanted) {
    trigger = await ctx.locate(via)
    const current = await ctx.locate(target)
    before = await ctx.at('before', async () => {
      await requireEnabled(current, target, ctx.clock)
      return read(current)
    })
    if (before !== wanted) {
      requireMethod(trigger, method, step.op)
      await ctx.at('before', () => requireEnabled(trigger, via, ctx.clock))
    }
  }
  ctx.record(before)
  const changed = before !== wanted
  let after = before
  if (changed) {
    await ctx.dispatch(() => trigger[method](...control.args))
    after = await ctx.verify(async () => {
      const matches = await findElements(await ctx.page(), target, ctx.clock, 2)
      if (matches.length !== 1) return { matched: false, count: matches.length }
      const actual = await read(matches[0])
      return { matched: actual === wanted, actual }
    }, control.condition)
  }
  if (step.expect) await ctx.verify(() => ctx.read(step.expect), step.expect)
  return { before, after, changed }
}

export async function controlAction(step, ctx) {
  const element = await ctx.locate(step.target)
  await ctx.at('before', () => requireEnabled(element, step.target, ctx.clock))
  switch (step.op) {
    case 'tap':
    case 'longpress':
      requireMethod(element, step.op, step.op)
      return confirmChange(ctx, step, () => element[step.op]())
    case 'input':
      return setControl(element, step, ctx, {
        method: 'input', args: [step.value], wanted: step.value,
        read: target => ctx.clock.request(() => target.value()),
        condition: { kind: 'value', target: step.target, equals: step.value },
      })
    case 'switch':
    case 'check': {
      const tags = step.op === 'switch' ? ['switch'] : ['radio', 'checkbox']
      if (!tags.includes(element.tagName)) {
        throw new TestError('UNSUPPORTED_ELEMENT', 'The operation requires a native ' + tags.join(' or '),
          { tag: element.tagName })
      }
      if (element.tagName === 'radio' && !step.checked) {
        throw new TestError('UNSUPPORTED_ACTION', 'Select another radio in the group to clear this selection')
      }
      return setControl(element, step, ctx, {
        method: 'tap', args: [], wanted: step.checked,
        read: target => readChecked(target, ctx.clock),
        condition: { kind: 'property', target: step.target, name: 'checked', equals: step.checked },
      })
    }
    case 'slider':
      return setControl(element, step, ctx, {
        method: 'slideTo', args: [step.value], wanted: step.value,
        async read(target) {
          const raw = await ctx.clock.request(() => target.value())
          const actual = Number.parseFloat(raw)
          if (!Number.isFinite(actual)) {
            throw new TestError('CONTROL_STATE_UNAVAILABLE', 'The slider does not expose a numeric value')
          }
          return actual
        },
        condition: { kind: 'property', target: step.target, name: 'value', equals: step.value },
      })
    case 'swiper':
      requireMethod(element, 'swipeTo', step.op)
      return confirmChange(ctx, step, () => element.swipeTo(step.index))
  }
}

function contact(point, pageTop) {
  return { identifier: 0, clientX: point.x, clientY: point.y, pageX: point.x, pageY: point.y + pageTop }
}

export async function gestureAction(step, ctx) {
  if (step.from.x === step.to.x && step.from.y === step.to.y) {
    throw new TestError('INVALID_ARGUMENT', 'A swipe or drag must start and end at different coordinates')
  }
  const element = await ctx.locate(step.target)
  await ctx.at('before', () => requireEnabled(element, step.target, ctx.clock))
  for (const method of ['touchstart', 'touchmove', 'touchend']) requireMethod(element, method, step.op)
  const page = await ctx.at('before', ctx.page)
  const pageTop = typeof page.scrollTop === 'function'
    ? await ctx.at('before', () => scrollNumber(ctx.clock, () => page.scrollTop())) : 0
  const before = await ctx.before(step.expect)
  const end = contact(step.to, pageTop)
  const start = contact(step.from, pageTop)
  const moves = step.op === 'drag' ? 4 : 2

  await ctx.dispatch(async () => {
    await ctx.clock.request(() => element.touchstart({ touches: [start], changedTouches: [start] }))
    for (let index = 1; index <= moves; index++) {
      await ctx.clock.request(() => delay(step.op === 'drag' ? 70 : 25))
      const event = contact({
        x: step.from.x + (step.to.x - step.from.x) * index / moves,
        y: step.from.y + (step.to.y - step.from.y) * index / moves,
      }, pageTop)
      await ctx.clock.request(() => element.touchmove({ touches: [event], changedTouches: [event] }))
    }
    await ctx.clock.request(() => element.touchend({ touches: [], changedTouches: [end] }))
  })
  const after = await ctx.verify(() => ctx.read(step.expect), step.expect)
  return { expected: step.expect, before, after }
}

async function scrollNumber(clock, reader) {
  const actual = Number.parseFloat(await clock.request(reader))
  if (!Number.isFinite(actual)) {
    throw new TestError('SCROLL_STATE_UNAVAILABLE', 'DevTools did not expose a numeric scroll position')
  }
  return actual
}

export async function scrollAction(app, step, ctx) {
  const { clock } = ctx
  let element
  if (step.target) {
    element = await ctx.locate(step.target)
    requireMethod(element, 'scrollTo', step.op)
  }
  async function read() {
    if (!element) {
      const page = await ctx.page()
      return { top: await scrollNumber(clock, () => page.scrollTop()) }
    }
    return {
      top: await scrollNumber(clock, () => element.property('scrollTop')),
      left: await scrollNumber(clock, () => element.property('scrollLeft')),
    }
  }

  const before = await ctx.at('before', read)
  ctx.record(element || step.mode === 'position' ? before : before.top)
  const requested = {
    ...(step.top === undefined ? {} : { top: step.top }),
    ...(step.left === undefined ? {} : { left: step.left }),
  }
  const axes = Object.keys(requested)
  const moving = axes.filter(axis => requested[axis] !== before[axis])
  const position = step.mode === 'position'
  const tolerance = step.tolerance ?? 0.5
  const reached = actual => axes.every(axis => Math.abs(actual[axis] - requested[axis]) <= tolerance)
  const moved = actual => moving.every(axis => Math.sign(actual[axis] - before[axis]) === Math.sign(requested[axis] - before[axis]))

  let after = before
  if (!position && !moving.length) {
    throw new TestError('NO_SCROLL_MOVEMENT', 'The target is already at the requested offset',
      { before: element ? before : before.top })
  }
  if (!position || !reached(before)) {
    if (element) await ctx.dispatch(() => element.scrollTo(step.left ?? before.left, step.top ?? before.top))
    else await ctx.dispatch(() => app.pageScrollTo(step.top))
    after = await ctx.verify(async () => {
      const actual = await read()
      return { matched: position ? reached(actual) : moved(actual), actual: element || position ? actual : actual.top }
    }, !element && !position ? { before: before.top, requestedTop: step.top }
      : { before, requested, ...(position ? { tolerance } : {}) },
    position ? 'SCROLL_POSITION_NOT_REACHED' : 'NO_SCROLL_MOVEMENT')
    if (typeof after === 'number') after = { top: after }
  }
  if (step.expect) await ctx.verify(() => ctx.read(step.expect), step.expect)
  if (!element && !position) return { before: before.top, after: after.top, delta: after.top - before.top }
  const delta = Object.fromEntries(Object.keys(before).map(axis => [axis, after[axis] - before[axis]]))
  return { before, after, delta, requested }
}
