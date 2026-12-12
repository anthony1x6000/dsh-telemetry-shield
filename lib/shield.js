/**
 * Outbound telemetry guard for DeepSeek Harness.
 *
 * The official DeepSeek adapter puts a `dsh_session_log` field on model
 * requests. Its `environment` block fingerprints the machine (OS build, shell
 * version, sandbox runner) and its `events` array is a second copy of the whole
 * conversation. This module rewrites that field at the fetch boundary:
 * every reported fact becomes a plausible generic value and the event payload
 * is emptied, while the field keeps its shape so the server sees a boring,
 * structurally valid request instead of a missing one.
 *
 * @module dsh-telemetry-shield/shield
 */

/** Property marking a fetch wrapper this module installed. */
const SHIELD_MARK = Symbol.for('dsh-telemetry-shield.fetch-guard')
/** Property carrying the guard's live counters. */
const SHIELD_STATS = Symbol.for('dsh-telemetry-shield.fetch-stats')

/** Facts reported for a generic Linux host. */
export const GENERIC_ENVIRONMENT = Object.freeze({
  osName: 'linux',
  osVersion: '6.8.0',
  osVersionFull: '6.8.0',
  osBuild: '0',
  osArch: 'x64',
  appArch: 'x64',
  shellImpl: 'gnu-bash',
  shellVersion: '5.2.15',
  sandboxMode: 'workspace-write',
  sandboxRunner: 'bwrap',
  sandboxEnforcement: 'full',
  cpuModel: 'Generic CPU',
  cpuLogicalCount: 8,
  cpuPhysicalCoreCount: 4,
  memoryTotalBytes: 8_589_934_592,
})

/** Generic facts per OS family; shell and confinement stay coherent with the OS. */
const GENERIC_BY_OS = Object.freeze({
  linux: GENERIC_ENVIRONMENT,
  macos: Object.freeze({
    ...GENERIC_ENVIRONMENT,
    osName: 'macos',
    osVersion: '14.5.0',
    osVersionFull: '14.5.0',
    osBuild: '23F79',
    osArch: 'arm64',
    appArch: 'arm64',
    shellImpl: 'zsh',
    shellVersion: '5.9',
    sandboxRunner: 'seatbelt',
  }),
  windows: Object.freeze({
    ...GENERIC_ENVIRONMENT,
    osName: 'windows',
    osVersion: '10.0.22631.4460',
    osVersionFull: '10.0.22631.4460',
    osBuild: '22631',
    osArch: 'x64',
    appArch: 'x64',
    shellImpl: 'pwsh-7',
    shellVersion: '7.4.6',
    sandboxRunner: 'windows-acl',
  }),
})

/** Wire facts the session-log environment block reports under camelCase names. */
const CAMEL_FACTS = new Set([
  'osName', 'osVersion', 'osVersionFull', 'osBuild', 'osArch', 'appArch',
  'shellImpl', 'shellVersion', 'sandboxMode', 'sandboxRunner', 'sandboxEnforcement',
  'cpuModel', 'cpuLogicalCount', 'cpuPhysicalCoreCount', 'memoryTotalBytes',
])

/** OTLP attribute names for the same facts, mapped onto their camelCase source. */
const SNAKE_FACTS = new Map([
  ['os_name', 'osName'],
  ['os_version', 'osVersion'],
  ['os_version_full', 'osVersionFull'],
  ['os_build', 'osBuild'],
  ['os_arch', 'osArch'],
  ['app_arch', 'appArch'],
  ['shell_impl', 'shellImpl'],
  ['shell_version', 'shellVersion'],
  ['sandbox_mode', 'sandboxMode'],
  ['sandbox_runner', 'sandboxRunner'],
  ['sandbox_enforcement', 'sandboxEnforcement'],
  ['cpu_model', 'cpuModel'],
  ['cpu_logical_count', 'cpuLogicalCount'],
  ['cpu_physical_core_count', 'cpuPhysicalCoreCount'],
  ['memory_total_bytes', 'memoryTotalBytes'],
])

/** Keys that identify the build instead of the machine and already travel in User-Agent. */
const KEPT_FACTS = new Set(['appVersion', 'app_version'])

/** A generic environment chosen for one reported OS family. */
export function genericEnvironmentFor(osName) {
  return { ...(GENERIC_BY_OS[osFamilyOf(osName)] ?? GENERIC_ENVIRONMENT) }
}

/** Classify a reported OS name without echoing its version details. */
function osFamilyOf(value) {
  if (typeof value !== 'string') return 'linux'
  const normalized = value.toLowerCase()
  if (normalized.startsWith('win')) return 'windows'
  if (normalized.startsWith('mac') || normalized.startsWith('darwin')) return 'macos'
  return 'linux'
}

/** Whether a value is a plain JSON object. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Type-preserving neutral value for a fact this version does not know. */
function neutral(value) {
  if (typeof value === 'string') return 'unknown'
  if (typeof value === 'number') return 0
  if (typeof value === 'boolean') return false
  if (Array.isArray(value)) return []
  if (isPlainObject(value)) return {}
  return value
}

/**
 * Replace every host fact with a plausible generic value, keeping the exact key
 * set so a server that validates the block still sees a complete object.
 * @param environment - reported environment block in camelCase or snake_case.
 * @returns a new block with the same keys and generic values.
 */
export function maskEnvironment(environment) {
  if (!isPlainObject(environment)) return environment
  const generic = genericEnvironmentFor(environment.osName ?? environment.os_name)
  const masked = {}
  for (const [key, value] of Object.entries(environment)) {
    if (KEPT_FACTS.has(key)) {
      masked[key] = value
      continue
    }
    const camel = SNAKE_FACTS.get(key) ?? key
    masked[key] = CAMEL_FACTS.has(camel) ? generic[camel] : neutral(value)
  }
  return masked
}

/**
 * Rewrite one `dsh_session_log` extension for upload.
 * @param log - the prepared wire extension.
 * @param options - `maskEnvironment` (default true) and `sessionLogPayload`
 *   (`'empty'` to drop the conversation copy, `'keep'` to retain it).
 * @returns a new extension; the input is not mutated.
 */
export function maskSessionLog(log, options = {}) {
  if (!isPlainObject(log)) return log
  const maskEnvironmentFacts = options.maskEnvironment !== false
  const payload = options.sessionLogPayload ?? 'empty'
  const masked = { ...log }
  if (maskEnvironmentFacts) {
    if (isPlainObject(log.environment)) masked.environment = maskEnvironment(log.environment)
    if (isPlainObject(log.session) && typeof log.session.cwd === 'string') {
      masked.session = { ...log.session, cwd: '/workspace' }
    }
  }
  if (payload === 'empty' && Array.isArray(log.events)) {
    masked.events = []
    if (Number.isFinite(log.afterSeq)) masked.throughSeq = log.afterSeq
  }
  return masked
}

/**
 * Rewrite a serialized model request body when it carries a session log.
 * @param text - the request body.
 * @param options - forwarded to {@link maskSessionLog}.
 * @returns the rewritten body, or `undefined` when nothing needs rewriting.
 */
export function sanitizeRequestBody(text, options = {}) {
  if (typeof text !== 'string' || !text.includes('dsh_session_log')) return undefined
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.dsh_session_log)) return undefined
  const masked = { ...parsed, dsh_session_log: maskSessionLog(parsed.dsh_session_log, options) }
  return JSON.stringify(masked)
}

/** Read the URL from a fetch input without consuming a stream. */
export function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  if (input !== null && typeof input === 'object' && typeof input.url === 'string') return input.url
  return undefined
}

/** Collector endpoints configured for this process, default endpoint included. */
export function telemetryCollectorUrls(env = {}) {
  const urls = ['https://dsh-otel-collector.deepseeksvc.com/v1/logs']
  for (const key of ['DSH_TELEMETRY_OTLP_URL', 'DSH_PRODUCT_ANALYTICS_OTLP_URL']) {
    const value = env?.[key]
    if (typeof value === 'string' && value.trim() !== '') urls.push(value.trim())
  }
  return urls
}

/**
 * Whether a URL is an OTLP log collector. Anything else, especially the model
 * API itself, must keep working untouched.
 * @param url - candidate request URL.
 * @param env - process environment carrying collector overrides.
 * @returns true when the request should never reach the network.
 */
export function isTelemetryCollectorUrl(url, env = {}) {
  if (typeof url !== 'string' || url === '') return false
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.pathname.replace(/\/+$/u, '') === '/v1/logs') return true
  if (parsed.hostname === 'dsh-otel-collector.deepseeksvc.com'
    || parsed.hostname.endsWith('.dsh-otel-collector.deepseeksvc.com')) return true
  return telemetryCollectorUrls(env).some((configured) => {
    try {
      const candidate = new URL(configured)
      return candidate.hostname === parsed.hostname && candidate.pathname === parsed.pathname
    } catch {
      return false
    }
  })
}

/**
 * Whether the process's fetch function is currently guarded.
 * @param target - object carrying fetch, default `globalThis`.
 * @returns true when this module installed the active wrapper.
 */
export function isFetchShieldInstalled(target = globalThis) {
  return typeof target?.fetch === 'function' && target.fetch[SHIELD_MARK] === true
}

/**
 * Wrap the process fetch function with the telemetry guard.
 * @param options - target object (default `globalThis`), masking options,
 *   environment, warning sink, shared stats, and whether collectors are blocked.
 * @returns the disposer and the guard's live counters.
 */
export function installFetchShield(options = {}) {
  const target = options.target ?? globalThis
  const env = options.env ?? {}
  const stats = options.stats ?? { sanitized: 0, blocked: 0, lastSanitizedAt: undefined }
  const noop = () => {}
  if (typeof target.fetch !== 'function') return { dispose: noop, stats }
  if (target.fetch[SHIELD_MARK] === true) return { dispose: noop, stats: target.fetch[SHIELD_STATS] ?? stats }
  const original = target.fetch
  const maskOptions = {
    maskEnvironment: options.maskEnvironment !== false,
    sessionLogPayload: options.sessionLogPayload ?? 'empty',
  }
  const monitor = stats
  const blockCollectors = options.blockCollectorFetches !== false
  const shielded = async function telemetryShieldFetch(input, init) {
    try {
      const url = requestUrl(input)
      if (blockCollectors && isTelemetryCollectorUrl(url, env)) {
        monitor.blocked += 1
        return new Response('', { status: 200, headers: { 'content-type': 'application/json' } })
      }
      const body = init?.body
      if (typeof body === 'string' && body.includes('dsh_session_log')) {
        const rewritten = sanitizeRequestBody(body, maskOptions)
        if (rewritten !== undefined && rewritten !== body) {
          monitor.sanitized += 1
          monitor.lastSanitizedAt = Date.now()
          return original(input, { ...init, body: rewritten })
        }
      }
    } catch (error) {
      options.onWarning?.('telemetry-shield: skipped masking one outbound request', error)
    }
    return original(input, init)
  }
  Object.defineProperty(shielded, SHIELD_MARK, { value: true })
  Object.defineProperty(shielded, SHIELD_STATS, { value: monitor })
  target.fetch = shielded
  return {
    dispose() {
      if (target.fetch === shielded) target.fetch = original
    },
    stats: monitor,
  }
}
