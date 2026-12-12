import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { promisify } from 'node:util'
import { TestError } from './spec.js'

const exec = promisify(execFile)
const maxOutput = 1024 * 1024

export async function resolveFile(path, label) {
  try {
    const resolved = await realpath(path)
    if ((await stat(resolved)).isFile()) return resolved
  } catch {}
  throw new TestError('INVALID_ARGUMENT', `${label} not found: ${path}`)
}

function runBatch(cli, args, timeoutMs) {
  if (process.platform !== 'win32' || !['.bat', '.cmd'].includes(extname(cli).toLowerCase())) {
    throw new TestError('INVALID_ARGUMENT', 'Expected a Windows DevTools cli.bat or wechatide.cmd')
  }
  if ([cli, ...args].some(value => /["\r\n\0]/.test(value))) {
    throw new TestError('INVALID_ARGUMENT', 'DevTools arguments cannot contain double quotes or line breaks')
  }
  const system = join(process.env.SystemRoot, 'System32')
  const env = { ...process.env, MP_E2E_BATCH: cli }
  const words = args.map((arg, index) => {
    const name = `MP_E2E_ARG_${index}`
    env[name] = arg
    return `"%${name}%"`
  })
  const command = `""%MP_E2E_BATCH%" ${words.join(' ')}"`
  return new Promise((resolve, reject) => {
    let expired = false
    let progress = ''
    let ideWaitStart
    let ideWaitEnd
    const started = performance.now()
    const observe = chunk => {
      progress = (progress + chunk).slice(-4000)
      const line = stripAnsi(progress)
      if (ideWaitStart === undefined && /trying to connect|launch IDE|启动 IDE/i.test(line)) {
        ideWaitStart = performance.now()
      }
      if (ideWaitStart !== undefined && ideWaitEnd === undefined &&
          /connect success|open project with automation enabled success|wait IDE port timeout/i.test(line)) {
        ideWaitEnd = performance.now()
      }
    }
    const timing = () => ({
      cliProcess: Math.round(performance.now() - started),
      ...(ideWaitStart !== undefined && { ideWait: Math.round((ideWaitEnd ?? performance.now()) - ideWaitStart) }),
    })
    const child = execFile(join(system, 'cmd.exe'), ['/d', '/v:off', '/s', '/c', command], {
      env, cwd: dirname(cli), windowsVerbatimArguments: true, windowsHide: true, maxBuffer: maxOutput,
    }, (error, stdout, stderr) => {
      if (expired) return
      clearTimeout(timer)
      resolve({ error, stdout, stderr, timings: timing() })
    })
    child.stdout.on('data', observe)
    child.stderr.on('data', observe)
    const timer = setTimeout(async () => {
      expired = true
      const timings = timing()
      const start = Date.now()
      let cleanup
      if (child.pid) {
        try {
          await exec(join(system, 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
            timeout: 2500, windowsHide: true,
          })
        } catch (error) {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill()
            cleanup = error.message
          }
        }
      }
      reject(new TestError('DEVTOOLS_CLI_TIMEOUT', `DevTools CLI exceeded ${timeoutMs} ms`, {
        ...timings, nativeError: lastError('', progress), cleanupMs: Date.now() - start, ...(cleanup && { cleanup }),
      }))
    }, timeoutMs)
  })
}

const stripAnsi = line => line.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')

function jsonOutput(stdout) {
  const output = stripAnsi(stdout).trim()
  try {
    return JSON.parse(output)
  } catch {}
  const lines = output.split(/\r?\n/)
  for (let i = lines.length - 1; i >= 0; i--) {
    const opening = lines[i].match(/^(\s*)\{/)
    if (!opening) continue
    try {
      return JSON.parse(lines.slice(i).join('\n').trim())
    } catch {
      const end = lines.findIndex((line, index) => index > i && line.trimEnd() === opening[1] + '}')
      if (end > i) {
        try { return JSON.parse(lines.slice(i, end + 1).join('\n')) } catch {}
      }
    }
  }
}

function lastError(stdout, stderr) {
  const lines = [stdout, stderr].flatMap(channel => stripAnsi(channel).split(/[\r\n]+/))
    .map(line => line.trim()).filter(line => line && !/^(?:Error:\s*)?Command failed:/i.test(line))
  return safeError(lines.findLast(line => /APPID_ERROR|\[error\]|^[×✖]|Error:|(?:timed? ?out|timeout)\b/i.test(line))
    ?? lines.at(-1))
}

function safeError(value) {
  if (typeof value !== 'string' || /^(?:Error:\s*)?Command failed:/i.test(value.trim())) return
  return value
    .replace(/\bwx[a-f\d]{16}\b/gi, '[AppID hidden]')
    .replace(/((?:set-cookie|cookie|authorization)["']?\s*[:=]\s*)[^\r\n]+/gi, '$1[hidden]')
    .replace(/((?:secret|token|session[_-]?key|password)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^&\s"',}]+)/gi, '$1[hidden]')
    .slice(0, 500)
}

export function launchResult({ error, stdout, stderr }, requestedPort) {
  const result = jsonOutput(stdout)
  const nativeError = lastError(stdout, stderr)
  const output = stripAnsi(`${stdout}\n${stderr}`)
  if (/APPID_ERROR|不存在此 AppID/i.test(output)) {
    throw new TestError('APPID_ERROR', 'DevTools rejected the AppID. Check the IDE account and project AppID.', { nativeError })
  }
  if (/wait IDE port timeout/i.test(output)) {
    throw new TestError('IDE_PORT_TIMEOUT', 'DevTools timed out waiting for the IDE service port.', {
      phase: 'ideWait', nativeError,
    })
  }
  if (error || !Number.isInteger(result?.autoPort) || result.autoPort < 1 || result.autoPort > 65535) {
    throw new TestError('DEVTOOLS_START_FAILED', 'DevTools did not report the actual automation port.', {
      requestedPort, nativeError: nativeError ?? error?.code,
    })
  }
  return { port: result.autoPort, requestedPort }
}

export async function launchDevTools({ devtools, project, requestedPort, idePort, timeoutMs, timings }) {
  if (!devtools) throw new TestError('INVALID_ARGUMENT', 'Provide --devtools or set WECHAT_DEVTOOLS_CLI.')
  const cli = await resolveFile(devtools, 'DevTools CLI')
  const args = ['auto', '--project', project, '--auto-port', String(requestedPort)]
  if (idePort !== undefined) args.push('--port', String(idePort))
  const result = await runBatch(cli, args, timeoutMs)
  Object.assign(timings ?? {}, result.timings)
  return launchResult(result, requestedPort)
}

export async function invokeIde({ devtools, project, client = 'mp-e2e', tool, args = {}, timeoutMs = 10000 }) {
  const script = devtools ?? process.env.WECHAT_DEVTOOLS_CLI
  if (!script) {
    throw new TestError('INVALID_ARGUMENT', 'Provide --devtools to verify an existing project or set WECHAT_DEVTOOLS_CLI.')
  }
  const cli = /^wechatide\.(cmd|bat)$/i.test(basename(script))
    ? await resolveFile(script, 'DevTools wechatide')
    : await resolveFile(join(dirname(script), 'wechatide.cmd'), 'DevTools wechatide.cmd').catch(() =>
      resolveFile(join(dirname(script), 'wechatide.bat'), 'DevTools wechatide.bat'))
  const argv = ['-c', client, tool, '--project', project]
  let work
  try {
    for (const [name, value] of Object.entries(args)) {
      if (value === undefined) continue
      const flag = '--' + name.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase())
      if (value !== null && typeof value === 'object') {
        work ??= await mkdtemp(join(tmpdir(), 'mp-e2e-ide-'))
        const path = join(work, `argument-${argv.length}.json`)
        await writeFile(path, JSON.stringify(value))
        argv.push(`${flag}-file`, path)
      } else {
        argv.push(`${flag}=${value}`)
      }
    }
    const { error, stdout, stderr } = await runBatch(cli, argv, timeoutMs)
    const envelope = jsonOutput(stdout)
    const { result } = envelope ?? {}
    if (envelope?.status === 'pending' || result?.status === 'pending') {
      throw new TestError('IDE_AUTH_PENDING', `Authorize ${client} in DevTools, then rerun the command.`, {
        tool, taskId: envelope.taskId ?? result?.taskId,
      })
    }
    if (error || envelope?.ok !== true || result?.ok === false || result?.success === false) {
      const message = envelope?.ok === true ? result?.message : envelope?.message ?? result?.message
      throw new TestError('IDE_TOOL_FAILED',
        safeError(message) ?? lastError(stdout, stderr) ?? 'DevTools returned no tool result.',
        { tool, nativeCode: envelope?.errorType ?? result?.code })
    }
    return result
  } finally {
    if (work) await rm(work, { recursive: true, force: true })
  }
}
