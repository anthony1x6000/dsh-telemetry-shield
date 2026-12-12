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
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/** The harness home file that remembers the last acknowledged release. */
const STATE_FILE = 'telemetry-shield.json'

/** Whether a value is a plain JSON object. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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
    'packages/telemetry/*, and the product analytics packages for newly added request fields,',
    'OTLP attributes, or upload channels. Then extend dsh-telemetry-shield so every new',
    'telemetry field is masked or removed, and run its test suite.',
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
