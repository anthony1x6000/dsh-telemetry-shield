import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acknowledged,
  initialState,
  installDirFromArgv,
  noticeFor,
  readState,
  reviewPrompt,
  runningDshVersion,
  statePathFor,
  writeState,
} from '../lib/version.js'

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-telemetry-shield-'))
}

test('statePathFor prefers DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(statePathFor({ DSH_HOME: '/opt/dsh' }, '/home/alice'), '/opt/dsh/telemetry-shield.json')
  assert.equal(statePathFor({}, '/home/alice'), '/home/alice/.dsh/telemetry-shield.json')
  assert.equal(statePathFor({ DSH_HOME: '' }, '/home/alice'), '/home/alice/.dsh/telemetry-shield.json')
})

test('initialState records the running version without creating a notice', () => {
  const state = initialState('0.2.2-rc.5', 1000)
  assert.deepEqual(state, {
    installedVersion: '0.2.2-rc.5',
    acknowledgedVersion: '0.2.2-rc.5',
    firstSeenAt: 1000,
  })
  assert.equal(noticeFor(state, '0.2.2-rc.5'), undefined)
})

test('noticeFor reports one update from the acknowledged version', () => {
  const state = { installedVersion: '0.2.2-rc.5', acknowledgedVersion: '0.2.2-rc.5', firstSeenAt: 1 }
  const notice = noticeFor(state, '0.2.3')
  assert.equal(notice.from, '0.2.2-rc.5')
  assert.equal(notice.to, '0.2.3')
  assert.match(notice.prompt, /0\.2\.2-rc\.5/)
  assert.match(notice.prompt, /0\.2\.3/)
  assert.match(notice.prompt, /session-log-deepseek/)
  assert.match(notice.prompt, /session-telemetry-otel/)
  assert.equal(noticeFor(state, '0.2.3').to, '0.2.3', 'notice repeats until acknowledged')
})

test('noticeFor does not fire without a prior acknowledgement', () => {
  assert.equal(noticeFor(undefined, '0.2.3'), undefined)
  assert.equal(noticeFor({ installedVersion: '0.2.2' }, '0.2.3'), undefined)
  assert.equal(noticeFor({ acknowledgedVersion: '' }, '0.2.3'), undefined)
})

test('acknowledged records the new version', () => {
  const state = { installedVersion: '0.2.2', acknowledgedVersion: '0.2.2', firstSeenAt: 1 }
  assert.deepEqual(acknowledged(state, '0.2.3'), {
    installedVersion: '0.2.3',
    acknowledgedVersion: '0.2.3',
    firstSeenAt: 1,
  })
})

test('readState tolerates missing, malformed and foreign files', () => {
  const directory = tempDir()
  try {
    const path = join(directory, 'telemetry-shield.json')
    assert.equal(readState(path), undefined)
    writeFileSync(path, JSON.stringify({ acknowledgedVersion: '0.2.2', installedVersion: '0.2.2' }))
    assert.equal(readState(path).acknowledgedVersion, '0.2.2')
    writeFileSync(path, '{"acknowledgedVersion": 42}')
    assert.equal(readState(path), undefined)
    writeFileSync(path, 'not json')
    assert.equal(readState(path), undefined)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('writeState persists atomically with owner-only permissions', () => {
  const directory = tempDir()
  try {
    const path = join(directory, 'nested', 'telemetry-shield.json')
    writeState(path, initialState('0.2.3', 7))
    const saved = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(saved.acknowledgedVersion, '0.2.3')
    assert.equal(saved.firstSeenAt, 7)
    assert.equal(statSync(path).mode & 0o777, 0o600)
    assert.deepEqual(readState(path), saved)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('reviewPrompt names the version range and every telemetry source', () => {
  const prompt = reviewPrompt('0.2.2', '0.2.3')
  for (const fragment of [
    '0.2.2',
    '0.2.3',
    'session-log-deepseek',
    'session-telemetry-otel',
    'product-telemetry-otel',
    'product-analytics',
    'host-environment',
    'telemetry',
    'product',
  ]) {
    assert.ok(prompt.includes(fragment), `prompt mentions ${fragment}`)
  }
})

test('runningDshVersion reads the launcher install directory without importing DSH', () => {
  const directory = tempDir()
  try {
    writeFileSync(join(directory, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.2.3' }))
    assert.equal(runningDshVersion({ DSH_INSTALL_DIR: directory }), '0.2.3')
    assert.equal(runningDshVersion({ DSH_INSTALL_DIR: directory, DSH_APP_VERSION: '9.9.9' }), '0.2.3')
    assert.equal(runningDshVersion({ DSH_APP_VERSION: '0.2.4' }), '0.2.4')
    assert.equal(typeof runningDshVersion({ DSH_INSTALL_DIR: join(directory, 'missing') }), 'string')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('installDirFromArgv recovers the package directory from the entry script', () => {
  assert.equal(
    installDirFromArgv('/opt/node_modules/@deepseek-ai/dsh/lib/bin.js'),
    '/opt/node_modules/@deepseek-ai/dsh',
  )
  assert.equal(
    installDirFromArgv('C:\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js'),
    'C:\\node_modules\\@deepseek-ai\\dsh',
  )
  assert.equal(installDirFromArgv('/usr/lib/node_modules/other/lib/bin.js'), undefined)
  assert.equal(installDirFromArgv(undefined), undefined)
})
