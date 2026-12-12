import { TestError } from './spec.js'

const textBatchSize = 8
const snapshotSelectors = ['button', 'input', 'textarea', 'navigator', 'switch', 'slider', 'picker',
  'radio', 'checkbox', 'scroll-view', 'swiper', 'text']
const defaultLimit = 60
const stableId = /^[A-Za-z_][\w-]*$/

export async function findElements(page, target, clock, stopAt = Infinity) {
  let root = page
  for (const selector of target.scope ?? []) {
    const elements = await clock.request(() => root.$$(selector))
    if (!elements.length) return []
    if (elements.length > 1) {
      throw new TestError('AMBIGUOUS_SCOPE', 'The component scope matched more than one element',
        { target, selector, count: elements.length })
    }
    root = elements[0]
  }

  const elements = await clock.request(() => root.$$(target.selector))
  if (target.text === undefined) return elements
  const matches = []
  for (let index = 0; index < elements.length; index += textBatchSize) {
    const batch = elements.slice(index, index + textBatchSize)
    const texts = await Promise.all(batch.map(element => clock.request(() => element.text())))
    matches.push(...batch.filter((element, position) => texts[position] === target.text))
    if (matches.length >= stopAt) break
  }
  return matches
}

export async function locateElement(getPage, target, clock) {
  do {
    const elements = await findElements(await getPage(), target, clock, 2)
    if (elements.length === 1) return elements[0]
    if (elements.length > 1) {
      throw new TestError('AMBIGUOUS_ELEMENT', 'The target matched more than one element',
        { target, count: elements.length, partialCount: target.text !== undefined })
    }
  } while (await clock.wait())
  throw new TestError('ELEMENT_NOT_FOUND', 'No element matched before the deadline', { target, count: 0 })
}

export async function readOptionalProperty(element, name, clock) {
  if (typeof element.property !== 'function') return undefined
  try {
    return await clock.request(() => element.property(name))
  } catch (error) {
    if (error.message?.endsWith('.' + name + ' not exists')) return undefined
    throw error
  }
}

function normalizeBoolean(value) {
  if (value === true || value === 'true' || value === 1 || value === '1') return true
  if (value === false || value === 'false' || value === 0 || value === '0') return false
  return undefined
}

export async function readChecked(element, clock) {
  const actual = normalizeBoolean(await readOptionalProperty(element, 'checked', clock))
  if (actual === undefined) {
    throw new TestError('CONTROL_STATE_UNAVAILABLE', 'The element does not expose a boolean checked property',
      { tag: element.tagName })
  }
  return actual
}

export async function requireEnabled(element, target, clock) {
  const disabled = normalizeBoolean(await readOptionalProperty(element, 'disabled', clock))
  if (disabled === true) {
    throw new TestError('DISABLED_ELEMENT', 'The target is disabled', { target })
  }
}

async function describe(element, target, index, clock, options) {
  const text = await clock.request(() => element.text())
  const names = [...new Set(['id', 'class', ...options.attributes])]
  const attributes = typeof element.attribute === 'function'
    ? Object.fromEntries(await Promise.all(names.map(async name => [name, await clock.request(() => element.attribute(name))])))
    : {}
  const locator = typeof attributes.id === 'string' && stableId.test(attributes.id)
    ? { selector: '#' + attributes.id, ...(target.scope ? { scope: target.scope } : {}) }
    : text ? { ...target, text } : target
  const description = { index, tag: element.tagName, text, attributes, locator }
  if (options.includeValue && ['input', 'textarea'].includes(element.tagName)) {
    description.value = await clock.request(() => element.value())
  }
  return description
}

export async function inspectElements(page, route, step, clock) {
  const targets = step.target ? [step.target] : snapshotSelectors.map(selector => ({ selector }))
  const options = { attributes: step.attributes ?? [], includeValue: step.includeValue === true }
  const offset = step.offset ?? 0
  let remaining = step.limit ?? defaultLimit
  const groups = []
  for (const target of targets) {
    const elements = await findElements(page, target, clock)
    const summaries = []
    const end = Math.min(offset + remaining, elements.length)
    for (let index = offset; index < end; index += textBatchSize) {
      const batch = elements.slice(index, Math.min(index + textBatchSize, end))
      summaries.push(...await Promise.all(batch.map(
        (element, position) => describe(element, target, index + position, clock, options),
      )))
    }
    remaining -= summaries.length
    groups.push({ selector: target.selector, target, count: elements.length, offset,
      nextOffset: end < elements.length ? end : null, elements: summaries })
  }
  return { route, groups, truncated: groups.some(group => group.offset > 0 || group.nextOffset !== null) }
}

function rect(offset, size) {
  const left = Number.parseFloat(offset?.left ?? offset?.x)
  const top = Number.parseFloat(offset?.top ?? offset?.y)
  const width = Number.parseFloat(size?.width)
  const height = Number.parseFloat(size?.height)
  if (![left, top, width, height].every(Number.isFinite)) {
    throw new TestError('VISIBILITY_UNAVAILABLE', 'DevTools did not expose a readable element or viewport rectangle')
  }
  return { left, top, right: left + width, bottom: top + height }
}

async function elementRect(element, clock) {
  const offset = await clock.request(() => element.offset())
  const size = await clock.request(() => element.size())
  return rect(offset, size)
}

function intersects(a, b) {
  return Math.min(a.right, b.right) > Math.max(a.left, b.left)
    && Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
}

export async function inVisibleRange(app, page, element, within, clock) {
  if (typeof element.style === 'function') {
    const [display, visibility, opacity] = await Promise.all(
      ['display', 'visibility', 'opacity'].map(name => clock.request(() => element.style(name))),
    )
    if (display === 'none' || ['hidden', 'collapse'].includes(visibility) || Number.parseFloat(opacity) === 0) return false
  }
  const info = await clock.request(() => app.systemInfo())
  const viewport = rect({ left: 0, top: 0 }, { width: info?.windowWidth, height: info?.windowHeight })
  const bounds = await elementRect(element, clock)
  if (!within) return intersects(bounds, viewport)
  const containers = await findElements(page, within, clock, 2)
  if (!containers.length) return false
  if (containers.length > 1) {
    throw new TestError('AMBIGUOUS_ELEMENT', 'The visibility container matched more than one element',
      { target: within, count: containers.length })
  }
  const container = await elementRect(containers[0], clock)
  const clipped = {
    left: Math.max(viewport.left, container.left),
    top: Math.max(viewport.top, container.top),
    right: Math.min(viewport.right, container.right),
    bottom: Math.min(viewport.bottom, container.bottom),
  }
  return intersects(bounds, clipped)
}
