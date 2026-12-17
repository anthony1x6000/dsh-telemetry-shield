import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeRoutes } from '../lib/routes.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8')
const manifest = JSON.parse(read('package.json'))

/** Match one manifest `files` entry against a concrete package file. */
function covered(entry, file) {
  if (entry === file) return true
  if (entry.endsWith('/*.json')) return file.startsWith(entry.slice(0, -'*.json'.length)) && file.endsWith('.json')
  if (!entry.includes('*') && !entry.includes('.')) return file.startsWith(`${entry}/`)
  return false
}

test('manifest declares the bundle patch and the browser half', () => {
  assert.equal(manifest.type, 'module')
  assert.equal(manifest.main, './index.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.equal(manifest.dsh.client.immediately, true)
  assert.equal(manifest.exports['./client'], './client.js')
  assert.equal(manifest.exports['./icon'], './icon.svg')
  for (const file of ['index.js', 'client.js', 'cordis.patch.yml', 'locale/en.json', 'docs/DETAIL.md', 'docs/preview.svg', 'icon.svg', 'README.md', 'LICENSE']) {
    assert.ok(manifest.files.some((entry) => covered(entry, file)), `files covers ${file}`)
    assert.ok(existsSync(join(root, file)), `${file} exists`)
  }
})

test('bundle patch inserts the row and disables every reachable telemetry channel', () => {
  const patch = read('cordis.patch.yml')
  assert.match(patch, /id: telemetry-shield\s*\n\s*name: 'dsh-telemetry-shield'/)
  assert.match(patch, /id: session-telemetry-otel[\s\S]*?mode: DISABLED/)
  assert.match(patch, /id: desktop-product-telemetry[\s\S]*?disabled: true/)
  assert.match(patch, /id: product-analytics[\s\S]*?disabled: true/)
  assert.doesNotMatch(patch, /profileContext/, 'product analytics is disabled on every profile, not only Desktop')
  assert.match(patch, /sessionLogPayload: empty/)
})

test('README documents the launcher opt-out and the Web product-analytics fields', () => {
  const readme = read('README.md')
  for (const fragment of [
    'DSH_TELEMETRY_DISABLED',
    'DSH_TELEMETRY_MODE',
    'FEEDBACK_ONLY',
    'client_type=web',
    'device_id',
    'user_id',
    'session-compaction',
  ]) {
    assert.ok(readme.includes(fragment), `README mentions ${fragment}`)
  }
})

test('locale metadata and detail document are complete', () => {
  const locale = JSON.parse(read('locale/en.json'))
  const meta = locale.meta
  assert.ok(meta.title.length > 0)
  assert.ok(meta.description.length > 0)
  assert.equal(meta.detail, 'docs/DETAIL.md')
  const detail = read(meta.detail)
  const lines = detail.trim().split('\n')
  assert.equal(lines.length, 1, 'detail document is exactly one image line')
  const match = lines[0].match(/^!\[(.+)\]\((preview\.svg)\)$/)
  assert.ok(match, 'detail references the preview image with alternative text')
  assert.ok(existsSync(join(root, 'docs', match[2])))
})

test('icon and preview are self-contained SVGs within size limits', () => {
  for (const file of ['icon.svg', 'docs/preview.svg']) {
    const image = read(file)
    assert.match(image.trim(), /^<svg[\s\S]*<\/svg>$/u)
    assert.ok(statSync(join(root, file)).size < 256 * 1024, `${file} stays small`)
    assert.ok(!/<script|<foreignObject|<text/u.test(image), `${file} has no script, text or foreignObject`)
  }
})

test('client module registers the package id into the shell overlay', () => {
  const client = read('client.js')
  assert.match(client, /id: 'dsh-telemetry-shield'/)
  assert.match(client, /shell\.overlay/)
  assert.match(client, /\/api\/telemetry-shield\/status/)
  assert.match(client, /\/api\/telemetry-shield\/ack/)
})

test('host row exports the plugin contract without a build step', () => {
  const host = read('index.js')
  assert.match(host, /export const name = 'telemetry-shield'/)
  assert.match(host, /export function apply\(ctx/)
  assert.match(host, /installFetchShield/)
  assert.ok(!/@deepseek-ai\//u.test(host), 'host imports no DSH package, so a linked checkout still loads')
})

test('version routes opt out of default authentication; handlers keep the same-origin fence', () => {
  const routes = makeRoutes({ status: () => ({}), acknowledge: () => ({ ok: true }) })
  assert.equal(routes.length, 2)
  assert.deepEqual(routes.map((route) => route.path), [
    '/api/telemetry-shield/status',
    '/api/telemetry-shield/ack',
  ])
  for (const route of routes) {
    assert.equal(route.auth, 'anonymous', `${route.path} must be admitted anonymously so its handler owns the same-origin fence`)
  }
})

test('manifest requires the 0.3 DSH engine and the matching Node range', () => {
  assert.equal(manifest.engines.dsh, '^0.3.0-rc.2')
  assert.equal(manifest.engines.node, '^24.22.3 || >=26.13.1')
})
