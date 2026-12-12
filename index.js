/**
 * dsh-telemetry-shield — host half.
 *
 * Removes the telemetry DeepSeek Harness reports about the machine and the
 * conversation, and remembers the running release so a change can be reviewed:
 *
 * - masks the `dsh_session_log.environment` facts on every official request
 *   and empties its event payload while keeping the field's shape;
 * - blocks fetch-based OTLP log uploads as a last line of defence;
 * - persists the running release and serves the version-change notice used by
 *   the browser half (the bundle patch disables the OTel feedback channel and
 *   the product-analytics rows).
 *
 * The plugin deliberately imports only Node builtins and its own relative
 * modules: a locally linked bundle resolves modules from its checkout, where
 * DSH's `@deepseek-ai` packages are not on the module path.
 *
 * @module dsh-telemetry-shield
 */

import { installFetchShield, isFetchShieldInstalled } from './lib/shield.js'
import { makeRoutes } from './lib/routes.js'
import {
  acknowledged,
  initialState,
  noticeFor,
  readState,
  runningDshVersion,
  statePathFor,
  writeState,
} from './lib/version.js'

/** Stable Cordis plugin name. */
export const name = 'telemetry-shield'

/**
 * Mount the guard.
 * @param ctx - Cordis host context.
 * @param config - row configuration from the bundle patch.
 */
export function apply(ctx, config = {}) {
  const options = {
    maskEnvironment: config.maskEnvironment !== false,
    sessionLogPayload: config.sessionLogPayload === 'keep' ? 'keep' : 'empty',
    blockCollectorFetches: config.blockCollectorFetches !== false,
  }
  const version = runningDshVersion(process.env)
  const statePath = statePathFor(process.env)

  let state = readState(statePath)
  if (state === undefined) state = initialState(version)
  else if (state.installedVersion !== version) state = { ...state, installedVersion: version }
  try {
    writeState(statePath, state)
  } catch (error) {
    ctx.logger.warn('telemetry-shield: could not persist its version state', error)
  }

  const stats = { sanitized: 0, blocked: 0, lastSanitizedAt: undefined, since: Date.now() }
  const guard = installFetchShield({
    target: globalThis,
    env: process.env,
    stats,
    ...options,
    onWarning: (message, error) => ctx.logger.warn(message, error),
  })
  ctx.effect(() => guard.dispose, 'telemetry-shield: outbound request guard')

  if (config.versionNotice === false) return

  const sharing = () => {
    try {
      return ctx.get('sessionTelemetry')?.sharing ?? null
    } catch {
      return null
    }
  }
  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => {
      const routes = makeRoutes({
        status: () => ({
          version,
          notice: noticeFor(state, version) ?? null,
          shield: {
            active: isFetchShieldInstalled(globalThis),
            sharing: sharing(),
            maskEnvironment: options.maskEnvironment,
            sessionLogPayload: options.sessionLogPayload,
            blockCollectorFetches: options.blockCollectorFetches,
            sanitized: stats.sanitized,
            blocked: stats.blocked,
            lastSanitizedAt: stats.lastSanitizedAt ?? null,
            since: stats.since,
          },
        }),
        acknowledge: () => {
          state = acknowledged(state, version)
          try {
            writeState(statePath, state)
          } catch (error) {
            ctx.logger.warn('telemetry-shield: could not persist the acknowledged version', error)
          }
          return { ok: true, version }
        },
      })
      const disposers = routes.map((route) => scope.webServer.register(route))
      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'telemetry-shield: version notice routes')
  })
}
