/**
 * Version-change notice state for DeepSeek Harness.
 *
 * The shield knows the telemetry fields that existed when it was written. A
 * newer DSH may report more, so every release change is remembered once and
 * the Web client asks the user to have an agent review the harness diff.
 *
 * @module dsh-telemetry-shield/version
 */

import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The harness home file that remembers the last acknowledged release. */
const STATE_FILE = 'telemetry-shield.json'

/** Whether a value is a plain JSON object. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Recover the installed `@deepseek-ai/dsh` directory from the process entry
 * script, which lives at `<dir>/lib/bin.js`.
 * @param argv1 - `process.argv[1]`.
 * @returns the package directory, or `undefined` when the path is unrelated.
 */
export function installDirFromArgv(argv1) {
  if (typeof argv1 !== 'string' || argv1 === '') return undefined
  const matches = [...argv1.matchAll(/[\\/]@deepseek-ai[\\/]dsh[\\/]/gu)]
  const last = matches.at(-1)
  if (last === undefined) return undefined
  return argv1.slice(0, last.index + last[0].length - 1)
}

/** Read one package manifest version, or `undefined`. */
function readManifestVersion(directory) {
  if (typeof directory !== 'string' || directory === '') return undefined
  try {
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
    return typeof manifest.version === 'string' && manifest.version !== '' ? manifest.version : undefined
  } catch {
    return undefined
  }
}

/**
 * Read the running harness release without importing any `@deepseek-ai`
 * package. A locally linked plugin resolves modules from its own checkout, so
 * DSH's packages are not on its module path; the launcher facts and the entry
 * script path are.
 * @param env - environment carrying the launcher facts.
 * @returns the release string, or `'unknown'` when no source is readable.
 */
export function runningDshVersion(env = {}) {
  const fromEnv = readManifestVersion(env?.DSH_INSTALL_DIR)
  if (fromEnv !== undefined) return fromEnv
  const fromArgv = readManifestVersion(installDirFromArgv(process.argv[1]))
  if (fromArgv !== undefined) return fromArgv
  const appVersion = env?.DSH_APP_VERSION
  if (typeof appVersion === 'string' && appVersion !== '') return appVersion
  try {
    const manifestPath = createRequire(import.meta.url).resolve('@deepseek-ai/dsh/package.json')
    return readManifestVersion(dirname(manifestPath)) ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Resolve the state file path.
 * @param env - environment carrying an optional `DSH_HOME`.
 * @param homeDir - OS home used when `DSH_HOME` is absent.
 * @returns the absolute state path.
 */
export function statePathFor(env = {}, homeDir = homedir()) {
  const configured = env?.DSH_HOME
  if (typeof configured === 'string' && configured.trim() !== '') return join(configured, STATE_FILE)
  return join(homeDir, '.dsh', STATE_FILE)
}

/** State written the first time the shield ever runs for an installation. */
export function initialState(currentVersion, now = Date.now()) {
  return { installedVersion: currentVersion, acknowledgedVersion: currentVersion, firstSeenAt: now }
}

/**
 * Build the review request the popup copies for the user's agent.
 * @param from - last release the user acknowledged.
 * @param to - running release.
 * @returns a self-contained review instruction.
 */
export function reviewPrompt(from, to) {
  return [
    `Review DeepSeek Harness telemetry changes between ${from} and ${to}.`,
    'Inspect packages/session/session-log-deepseek, packages/session/session-telemetry-otel,',
    'packages/host/product-telemetry-otel, packages/client/product-analytics,',
    'packages/telemetry/host-environment, packages/telemetry/otel, packages/bundle/web-app,',
    'and packages/boot/app-boot for newly',
    'added request fields, OTLP attributes, events, default-on channels, or upload endpoints.',
    'Then extend dsh-telemetry-shield so every new telemetry field is masked or removed,',
    'and run its test suite.',
  ].join(' ')
}

/**
 * Decide whether the popup should appear.
 * @param state - persisted state, possibly missing or malformed.
 * @param currentVersion - running harness release.
 * @returns the notice, or `undefined` when the release was acknowledged or this is a first run.
 */
export function noticeFor(state, currentVersion) {
  if (!isPlainObject(state)) return undefined
  const from = state.acknowledgedVersion
  if (typeof from !== 'string' || from === '' || from === currentVersion) return undefined
  return { from, to: currentVersion, prompt: reviewPrompt(from, currentVersion) }
}

/** Mark the running release as reviewed without losing the first-run timestamp. */
export function acknowledged(state, currentVersion) {
  return {
    ...(isPlainObject(state) ? state : initialState(currentVersion)),
    installedVersion: currentVersion,
    acknowledgedVersion: currentVersion,
  }
}

/**
 * Read the persisted state, treating absence and malformed content as a first run.
 * @param path - state file path.
 * @returns the state, or `undefined` when it cannot be trusted.
 */
export function readState(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (!isPlainObject(parsed)) return undefined
    if (typeof parsed.acknowledgedVersion !== 'string' || parsed.acknowledgedVersion === '') return undefined
    return parsed
  } catch {
    return undefined
  }
}

/**
 * Persist state atomically with owner-only permissions.
 * @param path - destination file.
 * @param state - state document to write.
 */
export function writeState(path, state) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, path)
    chmodSync(path, 0o600)
  } finally {
    rmSync(temporary, { force: true })
  }
}
