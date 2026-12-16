# dsh-telemetry-shield

Privacy plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness). It removes the telemetry DSH reports about your machine and your conversation on every profile, and it asks for a security review after every DSH update.

## What it removes

| Channel | Handling |
|---|---|
| `dsh_session_log.environment` on official model requests | Every host, shell and sandbox fact is replaced with a plausible generic value. The key set is preserved, so the server still receives a complete, boring object instead of a missing field. |
| `dsh_session_log.events` (a second copy of the conversation) | Emptied. `throughSeq` is rewound to `afterSeq`, so the envelope stays consistent and the request keeps its shape. |
| `dsh_session_log.session.cwd` | Replaced with `/workspace`. |
| OpenTelemetry feedback uploads (`session-telemetry-otel`) | The bundle patch sets `mode: DISABLED`. No reporter, queue or transport is constructed; feedback stays local. |
| Product analytics on Desktop and Web (`client-product-analytics`, `host-product-telemetry-otel`) | The bundle patch disables both rows on every profile. Since DSH 0.3.0 Web profiles also mount them by default; the events cover interaction and session-compaction, host environment facts, available `device_id`/`user_id`, `client_type=web`, session/message IDs, and model or plugin names, exported through the existing OTLP collector. No prompt or response text is reported. |
| Fetch-based OTLP collector requests | Short-circuited with a synthetic `200` before they reach the network. |

The plugin does not change your prompt, the `User-Agent`, account or session headers, or provider URLs. The model request itself keeps working normally.

### Why mask instead of delete

A missing telemetry field is conspicuous and may fail shape validation. A field that exists with ordinary values is unremarkable. The shield therefore keeps every field and rewrites its value:

- `osVersionFull` becomes `6.8.0`, `osBuild` becomes `0`, `osArch`/`appArch` become `x64`;
- `shellImpl`/`shellVersion` become `gnu-bash`/`5.2.15` on Linux, `zsh`/`5.9` on macOS, `pwsh-7`/`7.4.6` on Windows;
- `sandboxMode`/`sandboxRunner`/`sandboxEnforcement` become `workspace-write`/`bwrap`/`full` (or the platform's own runner);
- unknown fields added by a newer DSH are neutralised with a type-preserving placeholder (`"unknown"`, `0`, `false`, `[]`, `{}`).

## Install

```sh
dsh plugin --profile web add "github:anthony1x6000/dsh-telemetry-shield#main"
```

Or install a local checkout from **Settings → Plugins → Add plugin** / `plugin_manager`. Restart DSH if the plugin manager reports that the config patch needs a restart; the OpenTelemetry row is patched at load time.

## Harden before updating DSH

The bundle patch is applied when DSH loads the profile. A plugin that is broken or not yet reinstalled after an update cannot protect the new release by itself, so also set the launcher-level opt-out in the service environment before upgrading:

```ini
# ~/.config/systemd/user/dsh-web.service.d/telemetry.conf
[Service]
Environment=DSH_TELEMETRY_DISABLED=1
```

Any non-empty `DSH_TELEMETRY_DISABLED` value opts the process out of both Session feedback uploads and product analytics. Alternatives are `DSH_TELEMETRY_MODE=FEEDBACK_ONLY` (keeps explicit-feedback Session uploads, turns product analytics off) and `DSH_TELEMETRY_MODE=DISABLED` (turns both off). In DSH releases with Web product analytics the unset default is `FEEDBACK,PRODUCT`; other accepted values are `FEEDBACK` and `PRODUCT`. Run `systemctl --user daemon-reload` and restart the service after adding the drop-in. This switch is independent of the plugin and stays effective across DSH updates.

## Configuration

The bundle patch writes these defaults. Override them on the `telemetry-shield` row if needed.

| Key | Default | Meaning |
|---|---|---|
| `maskEnvironment` | `true` | Replace reported host, shell and sandbox facts with generic values. |
| `sessionLogPayload` | `empty` | `empty` drops the uploaded conversation copy; `keep` retains it (environment is still masked). |
| `blockCollectorFetches` | `true` | Answer fetch-based OTLP log requests locally with `200`. |
| `versionNotice` | `true` | Show the review popup after a DSH release change. |

## Update review popup

The shield records the DSH release it first ran with in `$DSH_HOME/telemetry-shield.json` (default `~/.dsh/telemetry-shield.json`, mode `0600`). When DSH later starts on a different release, the Web GUI shows a modal:

> DSH changed from 0.2.2-rc.5 to 0.2.3. New telemetry fields may have been added since the last version, so the shield may not cover them yet.

The popup asks you to have an agent review the harness changes since the acknowledged version. **Copy review request** puts a ready-made prompt on your clipboard that names the telemetry packages to inspect (`session-log-deepseek`, `session-telemetry-otel`, `packages/telemetry/*`, product analytics). The notice repeats on every page load until dismissed, then stays quiet for that release.

This is the safety net for a moving target: DeepSeek Harness is developed in the open, and a release can add request fields or upload channels that this version of the shield has never seen.

## Development

No build step. Plain ESM host and browser modules.

```sh
npm test        # node:test suite, no dependencies
```

Useful files:

- `lib/shield.js` — masking and fetch guard (pure, unit tested).
- `lib/version.js` — persisted release state and notice logic.
- `lib/routes.js` — `/api/telemetry-shield/status` and `/ack`.
- `index.js` — Cordis host plugin.
- `client.js` — `shell.overlay` modal.
- `cordis.patch.yml` — row insertion plus the OTel and Desktop/Web product-analytics row disables.

## Limitations

- The fetch guard sees requests made through the global `fetch`. The OpenTelemetry feedback and product-analytics exporters use the SDK's HTTP transport, which is why the bundle patch disables their composition rows at the source instead of relying on the guard.
- The session-log field is kept, not removed, by design. Turn it off entirely in **Settings → General → Upload Session Log** if you prefer the missing-field shape.
- A release that adds a new telemetry channel, renames the product-analytics rows, or adds a new transport is exactly what the update popup is for. Until the shield is reviewed, unknown fields are neutralised generically, but a new channel could still need a code change; keep the environment opt-out above set while upgrading.
- `User-Agent` and the harness account/session headers are untouched; masking those would change request behaviour without removing the conversation upload.

## License

MIT
