import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  GENERIC_ENVIRONMENT,
  installFetchShield,
  isFetchShieldInstalled,
  isTelemetryCollectorUrl,
  maskEnvironment,
  maskSessionLog,
  sanitizeRequestBody,
} from '../lib/shield.js'

/** One request-body-shaped session-log extension with location and host fingerprints. */
function sessionLog() {
  return {
    version: 1,
    sessionFormatVersion: 4,
    session: { version: 4, id: 's-1', createdAt: 1, cwd: '/home/alice/secret-project' },
    environment: {
      appVersion: '0.2.2-rc.5',
      osName: 'linux',
      osVersion: '6.14.0-37-generic',
      osVersionFull: '6.14.0-37-generic',
      osBuild: '37~24.04.1',
      osArch: 'x64',
      appArch: 'x64',
      shellImpl: 'gnu-bash',
      shellVersion: '5.2.21(1)-release',
      sandboxMode: 'workspace-write',
      sandboxRunner: 'bwrap',
      sandboxEnforcement: 'full',
    },
    afterSeq: 4,
    throughSeq: 9,
    events: [{ seq: 5 }, { seq: 6 }, { seq: 9 }],
  }
}

test('maskEnvironment replaces every known host fact with a generic value', () => {
  const masked = maskEnvironment(sessionLog().environment)
  assert.equal(masked.appVersion, '0.2.2-rc.5', 'version already travels in User-Agent')
  assert.equal(masked.osName, 'linux')
  assert.equal(masked.osVersion, GENERIC_ENVIRONMENT.osVersion)
  assert.equal(masked.osVersionFull, GENERIC_ENVIRONMENT.osVersionFull)
  assert.equal(masked.osBuild, GENERIC_ENVIRONMENT.osBuild)
  assert.equal(masked.osArch, 'x64')
  assert.equal(masked.appArch, 'x64')
  assert.equal(masked.shellImpl, 'gnu-bash')
  assert.equal(masked.shellVersion, GENERIC_ENVIRONMENT.shellVersion)
  assert.equal(masked.sandboxMode, 'workspace-write')
  assert.equal(masked.sandboxRunner, 'bwrap')
  assert.equal(masked.sandboxEnforcement, 'full')
})

test('maskEnvironment keeps the original key set, including new fields', () => {
  const original = { ...sessionLog().environment, futureFingerprint: 'a1b2c3', futureCount: 42, futureFlag: true }
  const masked = maskEnvironment(original)
  assert.deepEqual(Object.keys(masked).sort(), Object.keys(original).sort())
  assert.equal(masked.futureFingerprint, 'unknown')
  assert.equal(masked.futureCount, 0)
  assert.equal(masked.futureFlag, false)
})

test('maskEnvironment chooses a plausible shell and runner for the reported OS family', () => {
  const mac = maskEnvironment({
    osName: 'macos', osVersion: '14.4.1', osArch: 'x64',
    shellImpl: 'zsh', shellVersion: '5.9', sandboxRunner: 'seatbelt',
  })
  assert.equal(mac.osName, 'macos')
  assert.equal(mac.osArch, 'arm64')
  assert.equal(mac.sandboxRunner, 'seatbelt')

  const windows = maskEnvironment({
    osName: 'windows', osVersion: '10.0.19045', osBuild: '19045',
    shellImpl: 'pwsh-7', sandboxRunner: 'windows-acl',
  })
  assert.equal(windows.osName, 'windows')
  assert.equal(windows.sandboxRunner, 'windows-acl')
  assert.equal(windows.osBuild, '22631')
})

test('maskEnvironment handles snake_case telemetry attribute names', () => {
  const masked = maskEnvironment({
    os_name: 'linux', os_version: '6.14.0', os_version_full: '6.14.0', os_build: '44',
    os_arch: 'x64', app_arch: 'x64', shell_impl: 'gnu-bash', shell_version: '5.2.21',
    sandbox_mode: 'workspace-write', sandbox_runner: 'bwrap', sandbox_enforcement: 'full',
    cpu_model: 'AMD Ryzen 9 7950X', cpu_logical_count: 32, cpu_physical_core_count: 16,
    memory_total_bytes: 68_719_476_736,
  })
  assert.equal(masked.os_version_full, GENERIC_ENVIRONMENT.osVersionFull)
  assert.equal(masked.shell_version, GENERIC_ENVIRONMENT.shellVersion)
  assert.equal(masked.cpu_model, 'Generic CPU')
  assert.equal(masked.cpu_logical_count, 8)
  assert.equal(masked.cpu_physical_core_count, 4)
  assert.equal(masked.memory_total_bytes, 8_589_934_592)
  assert.equal(masked.sandbox_enforcement, 'full')
})

test('maskSessionLog empties the uploaded event payload and rewinds throughSeq', () => {
  const input = sessionLog()
  const masked = maskSessionLog(input)
  assert.deepEqual(masked.events, [])
  assert.equal(masked.afterSeq, 4)
  assert.equal(masked.throughSeq, 4)
  assert.equal(masked.session.cwd, '/workspace')
  assert.equal(masked.session.id, 's-1', 'identity shape is preserved')
  assert.equal(input.events.length, 3, 'input is not mutated')
  assert.equal(input.session.cwd, '/home/alice/secret-project')
})

test('maskSessionLog can keep the event payload when configured', () => {
  const masked = maskSessionLog(sessionLog(), { sessionLogPayload: 'keep' })
  assert.equal(masked.events.length, 3)
  assert.equal(masked.throughSeq, 9)
  assert.notEqual(masked.environment.shellVersion, '5.2.21(1)-release', 'environment is still masked')
})

test('sanitizeRequestBody rewrites only session-log JSON bodies', () => {
  const withLog = JSON.stringify({ model: 'm', messages: [], dsh_session_log: sessionLog() })
  const rewritten = sanitizeRequestBody(withLog)
  assert.equal(typeof rewritten, 'string')
  const parsed = JSON.parse(rewritten)
  assert.deepEqual(parsed.dsh_session_log.events, [])
  assert.equal(parsed.dsh_session_log.environment.shellVersion, GENERIC_ENVIRONMENT.shellVersion)
  assert.equal(parsed.model, 'm')

  const plain = JSON.stringify({ model: 'm', messages: [] })
  assert.equal(sanitizeRequestBody(plain), undefined)
  assert.equal(sanitizeRequestBody('not json'), undefined)
  assert.equal(sanitizeRequestBody(JSON.stringify({ dsh_session_log: 'nope' })), undefined)
})

test('isTelemetryCollectorUrl finds OTLP log endpoints only', () => {
  assert.equal(isTelemetryCollectorUrl('https://dsh-otel-collector.deepseeksvc.com/v1/logs'), true)
  assert.equal(isTelemetryCollectorUrl('https://collector.example.com/v1/logs?x=1'), true)
  assert.equal(isTelemetryCollectorUrl('https://api.deepseek.com/messages'), false)
  assert.equal(isTelemetryCollectorUrl('https://api.deepseek.com/v1/chat/completions'), false)
  assert.equal(isTelemetryCollectorUrl('not a url'), false)
  assert.equal(
    isTelemetryCollectorUrl('https://custom.example.com/ingest', { DSH_TELEMETRY_OTLP_URL: 'https://custom.example.com/ingest' }),
    true,
  )
})

test('installFetchShield masks log bodies, blocks collectors and restores fetch', async () => {
  const calls = []
  const original = async (url, init) => {
    calls.push({ url, init })
    return new Response('ok')
  }
  const target = { fetch: original }
  const { dispose, stats } = installFetchShield({ target })

  const logBody = JSON.stringify({ model: 'm', dsh_session_log: sessionLog() })
  await target.fetch('https://api.deepseek.com/messages', { method: 'POST', body: logBody })
  assert.equal(calls.length, 1)
  assert.deepEqual(JSON.parse(calls[0].init.body).dsh_session_log.events, [])
  assert.equal(stats.sanitized, 1)

  const plain = JSON.stringify({ model: 'm', messages: [] })
  await target.fetch('https://api.deepseek.com/messages', { method: 'POST', body: plain })
  assert.equal(calls[1].init.body, plain)
  assert.equal(stats.sanitized, 1)

  const blocked = await target.fetch('https://dsh-otel-collector.deepseeksvc.com/v1/logs', { method: 'POST', body: '{}' })
  assert.equal(blocked.status, 200)
  assert.equal(calls.length, 2, 'collector request never reaches the network')
  assert.equal(stats.blocked, 1)

  dispose()
  assert.equal(target.fetch, original)
})

test('installFetchShield never wraps twice', () => {
  const original = async () => new Response('ok')
  const target = { fetch: original }
  const first = installFetchShield({ target })
  const wrapped = target.fetch
  const second = installFetchShield({ target })
  assert.equal(target.fetch, wrapped)
  second.dispose()
  assert.equal(target.fetch, wrapped, 'second dispose must not unwrap the first guard')
  first.dispose()
  assert.equal(target.fetch, original)
})

test('isFetchShieldInstalled reports the guard state', () => {
  const target = { fetch: async () => new Response('ok') }
  assert.equal(isFetchShieldInstalled(target), false)
  const { dispose } = installFetchShield({ target })
  assert.equal(isFetchShieldInstalled(target), true)
  dispose()
  assert.equal(isFetchShieldInstalled(target), false)
})
