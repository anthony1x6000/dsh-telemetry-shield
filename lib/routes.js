/**
 * Version-notice routes served by the shield's host half.
 *
 * The Web client reads `/api/telemetry-shield/status` at boot and posts
 * `/api/telemetry-shield/ack` after showing the notice. Both are same-origin
 * only: they expose the running release and persist a local acknowledgement,
 * never credentials.
 *
 * @module dsh-telemetry-shield/routes
 */

/** Route prefix of the shield's status API. */
export const SHIELD_API_PREFIX = '/api/telemetry-shield'

/** Cap on the acknowledgement body. */
const MAX_BODY_BYTES = 4 * 1024

/** Write one JSON response. */
function writeJson(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
  })
  response.end(body)
}

/** Same-origin check for a low-risk status endpoint. */
function sameOrigin(request) {
  const host = request.headers.host
  if (typeof host !== 'string' || host === '') return false
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  if (typeof origin !== 'string' || origin === '') return true
  try {
    return new URL(origin).host === new URL(`http://${host}`).host
  } catch {
    return false
  }
}

/** Drain and discard a bounded request body. */
function drain(request) {
  return new Promise((resolve, reject) => {
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('body too large'))
        request.destroy()
      }
    })
    request.on('end', resolve)
    request.on('error', reject)
  })
}

/**
 * Build the route table.
 * @param handlers - `status()` returns the body; `acknowledge()` records the running release.
 * @returns exact-path routes for the host web server.
 */
export function makeRoutes(handlers) {
  return [
    {
      kind: 'exact',
      path: `${SHIELD_API_PREFIX}/status`,
      // Same-origin fence lives in the handler; 0.3 defaults omitted auth to required.
      auth: 'anonymous',
      handler: (request, response) => {
        if (request.method !== 'GET' || !sameOrigin(request)) {
          writeJson(response, 403, { error: 'forbidden' })
          return
        }
        writeJson(response, 200, handlers.status())
      },
    },
    {
      kind: 'exact',
      path: `${SHIELD_API_PREFIX}/ack`,
      // Same-origin fence lives in the handler; 0.3 defaults omitted auth to required.
      auth: 'anonymous',
      handler: async (request, response) => {
        if (request.method !== 'POST' || !sameOrigin(request)) {
          writeJson(response, 403, { error: 'forbidden' })
          return
        }
        try {
          await drain(request)
        } catch {
          writeJson(response, 400, { error: 'invalid request body' })
          return
        }
        writeJson(response, 200, handlers.acknowledge())
      },
    },
  ]
}
