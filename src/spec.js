import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'

export class TestError extends Error {
  constructor(code, message, details) {
    super(message)
    this.code = code
    this.details = details
  }
}

export function invalid(message, details) {
  throw new TestError('INVALID_ARGUMENT', message, details)
}

export async function readJson(path) {
  try {
    const contents = await readFile(path, 'utf8')
    return JSON.parse(contents.replace(/^\uFEFF/, ''))
  } catch (error) {
    invalid(`Cannot read JSON file "${path}": ${error.message}`)
  }
}

const require = createRequire(import.meta.url)
const schema = require('../suite.schema.json')
const branches = {}
for (const [name, field] of [['step', 'op'], ['condition', 'kind']]) {
  branches[name] = new Map()
  schema.$defs[name].oneOf.forEach((entry, index) => {
    const selector = entry.properties[field]
    for (const value of selector.enum ?? [selector.const]) {
      branches[name].set(value, `suite#/$defs/${name}/oneOf/${index}`)
    }
  })
}

export const operations = [...branches.step.keys()]
let ajv
function validator(path) {
  if (!ajv) {
    const Ajv = require('ajv')
    ajv = new Ajv()
    ajv.addSchema(schema, 'suite')
    ajv.addSchema(require('../config.schema.json'), 'config')
  }
  return ajv.getSchema(path)
}

function validate(value, path, label) {
  const check = validator(path)
  if (check(value)) return value
  const error = check.errors[0]
  const field = error.params.missingProperty ?? error.params.additionalProperty
  const location = error.instancePath + (field ? '/' + field : '')
  const hint = field === 'expect' ? ' Supply the state to verify after the action.' : ''
  invalid(`${label} ${location || '/'}: ${error.message}${hint}`, { path: location, field })
}

export function checkConfig(value) {
  return validate(value, 'config', 'Invalid config')
}

export function checkCondition(condition, label = 'Invalid assertion') {
  const path = branches.condition.get(condition?.kind)
  if (!path) invalid(`${label} /kind: expected ${[...branches.condition.keys()].join(', ')}`)
  if (condition.kind === 'all' && Array.isArray(condition.conditions)) {
    condition.conditions.forEach((part, index) => checkCondition(part, `${label}/conditions/${index}`))
  }
  return validate(condition, path, label)
}

export function checkStep(step, label = 'Invalid step') {
  const path = branches.step.get(step?.op)
  if (!path) invalid(`${label} /op: expected ${operations.join(', ')}`)
  const title = `${label} (${step.op})`
  if (step.expect !== undefined) checkCondition(step.expect, title + ' /expect')
  return validate(step, path, title)
}

export function checkSuite(suite) {
  if (Array.isArray(suite?.steps)) {
    suite.steps.forEach((step, index) => checkStep(step, `Invalid step ${index + 1}`))
  }
  return validate(suite, 'suite', 'Invalid suite')
}
