/**
 * Browser half of dsh-telemetry-shield.
 *
 * Registers one `shell.overlay` entry: after a DeepSeek Harness release change
 * it shows a modal that asks the user to have an agent review the harness
 * telemetry code since the version the user last acknowledged. The host half
 * persists that acknowledgement and serves `/api/telemetry-shield/*`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-telemetry-shield',
  factory(require) {
    const React = require('react')
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    const h = React.createElement

    const NS = 'telemetry-shield'
    const STATUS_URL = '/api/telemetry-shield/status'
    const ACK_URL = '/api/telemetry-shield/ack'
    const REVIEW_URL = 'https://github.com/deepseek-ai/deepseek-harness/commits/master'

    const en = {
      'notice.title': 'Review telemetry after the DSH update',
      'notice.description': 'DSH changed from {from} to {to}. New telemetry fields may have been added since the last version, so the shield may not cover them yet.',
      'notice.body': 'Ask an agent to review the DeepSeek Harness changes since {from} and extend this plugin. The copy button puts a ready-made request on your clipboard.',
      'notice.link': 'Open the DSH commit history',
      'notice.copy': 'Copy review request',
      'notice.copied': 'Copied',
      'notice.copyFailed': 'Copy failed — select the request below',
      'notice.dismiss': 'Dismiss',
    }

    function copyText(text) {
      if (globalThis.navigator?.clipboard?.writeText) return navigator.clipboard.writeText(text)
      return Promise.reject(new Error('clipboard unavailable'))
    }

    function Notice({ t }) {
      const [notice, setNotice] = React.useState(null)
      const [copied, setCopied] = React.useState(false)
      const [copyFailed, setCopyFailed] = React.useState(false)

      React.useEffect(() => {
        let live = true
        fetch(STATUS_URL, { headers: { accept: 'application/json' } })
          .then((response) => (response.ok ? response.json() : undefined))
          .then((body) => {
            if (live && body !== null && typeof body === 'object' && body.notice !== null && body.notice !== undefined) {
              setNotice(body.notice)
            }
          })
          .catch(() => {})
        return () => { live = false }
      }, [])

      const dismiss = React.useCallback(() => {
        setNotice(undefined)
        fetch(ACK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => {})
      }, [])

      const copy = React.useCallback(() => {
        if (notice === null || notice === undefined || typeof notice.prompt !== 'string') return
        copyText(notice.prompt)
          .then(() => { setCopied(true); setCopyFailed(false) })
          .catch(() => setCopyFailed(true))
      }, [notice])

      if (notice === null || notice === undefined) return null
      const footer = h(
        React.Fragment,
        null,
        h(primitives.Button, { variant: 'outline', onClick: dismiss }, t('notice.dismiss')),
        h(primitives.Button, { variant: 'primary', onClick: copy }, copied ? t('notice.copied') : t('notice.copy')),
      )
      return h(
        primitives.Modal,
        {
          open: true,
          title: t('notice.title'),
          description: t('notice.description', { from: notice.from, to: notice.to }),
          closeLabel: t('notice.dismiss'),
          onClose: dismiss,
          footer,
        },
        h(
          'div',
          { style: { display: 'grid', gap: 10, fontSize: 13, lineHeight: 1.5 } },
          h('p', { style: { margin: 0 } }, t('notice.body', { from: notice.from, to: notice.to })),
          h(
            'a',
            { href: REVIEW_URL, target: '_blank', rel: 'noreferrer noopener', style: { color: 'inherit', textDecoration: 'underline' } },
            t('notice.link'),
          ),
          copyFailed
            ? h('textarea', {
              readOnly: true,
              rows: 5,
              value: notice.prompt,
              'aria-label': t('notice.copyFailed'),
              onFocus: (event) => event.currentTarget.select(),
              style: { width: '100%', boxSizing: 'border-box', padding: 8, font: 'inherit', resize: 'vertical' },
            })
            : null,
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en }), 'telemetry-shield: dictionaries')
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'telemetry-shield',
          locale: NS,
        }, Notice))
      },
    }
  },
})
