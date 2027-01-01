# Anonymous Telemetry

The game records a small set of anonymous gameplay events so the team can see where players drop off, which errors they hit, and how long they play. Nothing in this system is game-specific. Game code can add its own events after kickoff.

## What is recorded

Every event uses the same envelope (`schemas/telemetry-event.schema.json`):

| Field | Meaning |
| --- | --- |
| `schemaVersion` | `1` |
| `sessionId` | Random id created when the page loads. It lives in memory only and is never saved. |
| `seq` | Event number within the session, starting at 0. |
| `t` | Seconds since the session started, rounded to 0.1 s. The game records no wall-clock time. |
| `env` | Coarse environment: `browser` (chrome, firefox, safari, edge, opera, other), `screen` (small, medium, large, xlarge by the longer screen side), `language` (language only, such as `en`), `embedded` (true when the game runs inside an iframe, as on itch.io), `build` (dev, production, sim). |
| `name`, `props` | Event name and its properties. |

Core events:

| Event | When | Properties |
| --- | --- | --- |
| `session_start` | Page load | `reason` (load, reload, sim), optional `installId` |
| `session_end` | Page hide or dispose | `durationSeconds`, `activeSeconds`, `reason` (pagehide, hidden, manual, dispose, sim) |
| `scene_enter` | Scene flow enters a scene (automatic) | `scene`, `from`, `visit` |
| `scene_exit` | Scene flow leaves a scene (automatic) | `scene`, `to`, `durationSeconds` |
| `funnel_step` | Game code calls `funnelStep` | `funnel`, `step`, `index` |
| `error` | Window error, unhandled promise rejection, or `captureError` | `kind`, `message`, `stack`, `signature`, `scene` |
| `heartbeat` | Every 30 s | `activeSeconds`, `idleSeconds`, `hiddenSeconds`, `visible`, `scene` |
| `setting_changed` | Audio or accessibility setting changes, and other settings the game reports | `setting`, `value` |
| `run_start` | A run starts (Start, Continue and Play Again in the starter) | `runIndex`, `source` |
| `run_end` | A run ends (End Run, Return to Title and Play Again in the starter) | `outcome`, `durationSeconds`, `runIndex`, `numbers` |
| custom | Game code calls `track(name, props)` | numbers, booleans and short tokens |

Time counts as active when the tab is visible and the player used the keyboard, pointer, touch or a gamepad in the last 30 seconds. Otherwise it counts as idle, or as hidden when the tab is in the background.

The starter records `run_end` with outcome `quit` for End Run, `abandoned` for Return to Title, and `complete` for Play Again on the ending screen. Game code can use its own outcomes.

## Privacy guarantees

- No names, emails, account ids, IP addresses, fingerprints or user agent strings are collected. The user agent is only read to pick a browser family.
- The session id is random and kept in memory only. Reloading the page starts a new session.
- No cookies are set. The only stored values are the player's telemetry choice (`ai_jam_telemetry_opt_out`) and, if enabled, the optional install id.
- Event times are seconds since the session started. The game sends no wall-clock timestamp; PostHog records when it received the event.
- Strings are limited to 64 characters and reduced to letters, digits and `_ . : -`. Error messages are capped at 200 characters, and stacks at 600 characters and 6 lines. Emails, URLs, IP addresses and long hex ids are replaced with placeholders, and query strings are removed from stacks.
- Property keys that look like personal data (`email`, `userName`, `ip`, `userAgent`, `accountId`, `token` and similar) are dropped.
- Each request to PostHog sets `$ip: null`, `$geoip_disable: true` and `$process_person_profile: false`, uses `credentials: 'omit'` and sends no referrer. PostHog still receives the connection's IP address to deliver the request; these properties ask it not to store the IP or look up a location. `telemetry.report` with `source: "posthog"` lists any IP or geo properties that were stored anyway, in `storedIpOrGeoFields`.
- Players can turn telemetry off with the "Share anonymous gameplay stats" toggle in Settings, or by adding `?telemetry=0` to the URL. When the browser sends Do Not Track or Global Privacy Control, telemetry starts off. A player can still turn it on with the Settings toggle.
- Dev builds never send to the network unless `enabled.dev` and `devNetwork` are both true in `telemetry.config.json`.
- Turning telemetry off drops queued events and deletes the install id.

### Optional install id

`installId` in the config is `false` by default. When it is `true`, the game stores a random id in localStorage and sends it with `session_start`, so reports can tell returning players from new ones. The tradeoff is that this id stays on the player's device across sessions, which makes sessions linkable. It is removed when the player opts out. Leave it off unless the team decides the extra detail is worth it.

## Configuration

`telemetry.config.json` (schema: `schemas/telemetry-config.schema.json`):

| Field | Meaning |
| --- | --- |
| `provider` | `posthog` |
| `host` | `us` or `eu`. Capture goes to `https://<host>.i.posthog.com/batch/`. |
| `projectKey` | PostHog project API key. It is public and write-only, so it can live in the config. |
| `projectId` | PostHog project id, used by `telemetry.report`. |
| `enabled.dev`, `enabled.production` | Turns the HTTP sink on for dev or release builds. |
| `devNetwork` | Second switch for dev builds. Dev sends only when this and `enabled.dev` are true. |
| `sampleRate` | Share of sessions that record events, 0 to 1. |
| `installId` | Optional persistent random id, default `false`. |
| `flushIntervalSeconds`, `heartbeatSeconds` | Flush and heartbeat timers. |
| `maxEventsPerSession`, `maxBatchSize` | Hard cap per session and maximum events per request. |
| `sinks.console` | Also print events to the console. |

The game sends only when the HTTP sink is enabled for the current build, the key is set, the player has not opted out, and the session is sampled in. Events are batched and sent on the interval, when a batch fills, and on page hide with `sendBeacon` or `fetch` keepalive. Failed sends are dropped. Nothing throws into the game, so a blocked network does not affect play.

## Adding game events

```ts
runtime.telemetry.track('item_picked', { item: 'example_item_a', count: 2, first: true });
runtime.telemetry.funnelStep('run', 'first_room', 2);
runtime.telemetry.runStart('new');
runtime.telemetry.runEnd('win', { score: 120 });
runtime.telemetry.captureError('caught', err);
```

`track` accepts numbers, booleans and short strings. Strings become tokens, so don't pass free text. Custom names use lowercase letters, digits and underscores, and can't reuse a core event name.

## Sinks

- memory: keeps the last 2000 events in the page. The dev bridge reads it.
- console: optional, prints each event.
- dev bridge: `telemetry.live`, `telemetry.recent`, `telemetry.flush`, `telemetry.setEnabled`.
- JSONL file: `qa.simulate` and `qa.playtime` write the same event format when given `telemetryPath`.
- HTTP: PostHog capture API, plain `fetch`, no SDK.

## QA simulations

```bash
npm run -s tool -- qa.simulate --input '{"seeds":{"count":200},"telemetryPath":"reports/telemetry/qa-simulate.jsonl"}'
npm run -s tool -- qa.playtime --input '{"adapter":"<adapter>","telemetryPath":"reports/telemetry/qa-playtime.jsonl"}'
npm run -s tool -- telemetry.report --input '{"paths":["reports/telemetry/qa-simulate.jsonl"]}'
```

Each simulated run becomes one session: `session_start`, title and game scenes, `run_start`, funnel `run` steps (`start`, `began_at_start`, `acted`, `ending`), `run_end` and `session_end`. The output is deterministic for the same seeds. `reports/` is gitignored.

## Tools

```bash
npm run -s tool -- telemetry.status --input '{}'
npm run -s tool -- telemetry.events --input '{"source":"dev","name":"error"}'
npm run -s tool -- telemetry.events --input '{"source":"jsonl","paths":["reports/telemetry/qa-simulate.jsonl"]}'
npm run -s tool -- telemetry.report --input '{"source":"jsonl"}'
npm run -s tool -- telemetry.report --input '{"source":"posthog","sinceDays":7}'
npm run bridge -- call telemetry.flush
npm run bridge -- call telemetry.setEnabled '{"enabled":false}'
```

- `telemetry.status` shows the config (never key values), whether the personal key is set, and the live state of a connected dev game.
- `telemetry.events` reads events from the dev game (`source: "dev"`) or from JSONL files (`source: "jsonl"`, default `reports/telemetry/*.jsonl`), filtered by `name` and `sessionId`.
- `telemetry.report` returns funnel drop-off by step, scene reach and last scene per session, errors grouped by signature, and engagement percentiles: session length, active time, runs per session, retries, completion rate and settings use. With `source: "posthog"` it queries the configured project and needs `POSTHOG_PERSONAL_API_KEY`; without the key it returns `MISSING_KEY`. `reportPath` saves the report.

A session counts as completed when it has a `run_end` with outcome `win` or `complete`, or when it entered the `ending` scene. A funnel step counts a session if that session reached the step or any later step of the same funnel.

## Privacy note text

For the itch.io page description:

> This game sends anonymous gameplay stats, such as which screens players reach, how long sessions last, and errors, so we can improve it. It does not collect names, email addresses, account ids or IP addresses, and it uses no cookies. You can turn this off in Settings, and the game respects Do Not Track and Global Privacy Control.

For the in-game credits, the credits screen already shows one of these lines, depending on whether sending is on:

> This game sends anonymous gameplay stats (scenes reached, runs, errors, session length) to help improve it. No names, accounts, IP addresses or device fingerprints are collected. You can turn this off in Settings.

> Anonymous gameplay stats are not sent anywhere in this build. You can change the telemetry setting at any time in Settings.
