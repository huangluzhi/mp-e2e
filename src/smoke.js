import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runSuite } from './runner.js'
import { connectTarget } from './session.js'
import { readJson } from './spec.js'

export async function runPackagedSmoke(options) {
  const source = new URL('../examples/', import.meta.url)
  const suite = await readJson(new URL('fixture.json', source))
  const root = resolve(options.outDir)
  let project
  const report = await runSuite(suite, root, async () => {
    await mkdir(root, { recursive: true })
    const output = await mkdtemp(root + sep + 'smoke-')
    project = join(output, 'miniapp')
    await cp(fileURLToPath(new URL('miniapp/', source)), project, { recursive: true })
    const configPath = join(project, 'project.config.json')
    const config = await readJson(configPath)
    await writeFile(configPath, JSON.stringify({ ...config, appid: options.appid }, null, 2) + '\n')
    return connectTarget({ ...options, project, launch: true })
  }, options)
  return { ...report, project, port: report.session?.port }
}
