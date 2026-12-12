import { setTimeout as delay } from 'node:timers/promises'
import { TestError } from './spec.js'

export function deadline(timeoutMs, label) {
  const end = performance.now() + timeoutMs
  return {
    async request(operation) {
      const remaining = Math.ceil(end - performance.now())
      const error = new TestError('TIMEOUT', `${label} exceeded ${timeoutMs} ms`)
      if (remaining <= 0) throw error

      let timer
      try {
        return await Promise.race([
          Promise.resolve().then(operation),
          new Promise((_, reject) => { timer = setTimeout(() => reject(error), remaining) }),
        ])
      } finally {
        clearTimeout(timer)
      }
    },

    async wait() {
      const remaining = end - performance.now()
      if (remaining <= 0) return false
      await delay(Math.min(150, remaining))
      return end > performance.now()
    },
  }
}
