# Community Relay control-plane API

Status: implemented and locally verified on 2026-07-14.

## Architecture

```mermaid
flowchart LR
  UI["React frontend"] -->|"same-origin /api/v1"| API["Local control API"]
  API -->|"no bindings"| Preview["In-memory safe preview"]
  API -->|"server-only URL + managed token"| Adapter["Devvit adapter"]
  Preview --> Core["Canonical relay-core rules"]
  Adapter -->|"/external/control/v1"| Devvit["Reddit-hosted Devvit runtime"]
  Devvit --> Core
  Devvit --> Redis["Devvit Redis state"]
  Devvit --> Reddit["Native Reddit crossposts"]
```

The frontend imports only the DTO contract and typed same-origin client. It does
not import Devvit, Redis, the relay runtime, or a Reddit credential. The backend
selects one of two implementations behind the same `ControlPlaneService`
interface:

- **Preview:** module-lifetime in-memory state, deterministic sample evaluation,
  and no Reddit network requests or writes.
- **Devvit:** a server-side adapter that sends authenticated requests to the
  installed Devvit app. Its managed token never reaches browser JavaScript.

Both implementations use `relay-rules-1` from `packages/relay-core`. Shared
golden fixtures prevent preview and hosted filtering from silently drifting.

## Version 1 contract

The source of truth is [`contracts/openapi.v1.yaml`](../contracts/openapi.v1.yaml).
The transport prefix is `/api/v1`, JSON fields use camel case, and every response
is wrapped in one of these envelopes:

```json
{ "apiVersion": "1.0", "requestId": "...", "data": {} }
```

```json
{ "apiVersion": "1.0", "requestId": "...", "error": { "code": "...", "message": "...", "retryable": false } }
```

Implemented routes:

| Route | Purpose |
| --- | --- |
| `GET /health` | Contract, behavior, and selected-backend versions |
| `GET /bootstrap` | Capabilities, connection, configuration, status, activity, and attention |
| `GET/PUT /configuration` | Read or atomically save a revisioned configuration |
| `POST /rules/preview` | Evaluate samples with the canonical backend rules |
| `POST /commands` | Idempotent start, stop, or safe-check command |
| `GET /activity` | Recent structured events without stored post bodies |
| `GET /attention` | Terminal attempts requiring manual inspection |
| `GET /communities/suggest` | Prefix autocomplete; provider and verification state are explicit |
| `POST /communities/resolve` | Normalize a name, `r/name`, or Reddit community URL |
| `GET /connection` | Backend-verified connection state |

Configuration writes require `expectedRevision`; stale writes fail with
`REVISION_CONFLICT`. Commands use `commandId` as their idempotency key. Repeating
the same command ID and command kind returns the original result; reusing it for
a different command kind fails with `IDEMPOTENCY_CONFLICT`.

## Devvit route mapping

The local backend adapts the public control API to six Reddit-hosted endpoints:

| Local operation | Devvit external route |
| --- | --- |
| Bootstrap/connection | `/external/control/v1/snapshot` |
| Read/save configuration | `/external/control/v1/configuration` |
| Rules preview | `/external/control/v1/rules-preview` |
| Commands | `/external/control/v1/commands` |
| Activity | `/external/control/v1/activity` |
| Attention | `/external/control/v1/attention` |

The Devvit runtime persists versioned configuration, desired state, commands,
activity, and attention state in Redis. It preserves first-run baselining,
deduplication, hourly/daily caps, crosspost locks, native-crosspost-only writes,
and terminal handling for uncertain writes.

`safeCheck` never reads or writes Reddit. `start` changes desired state but does
not bypass the scheduler, installation/destination check, rules, baselining, or
caps. `runOnce` exists in the Devvit contract but is intentionally not exposed
by the current non-technical frontend.

## Run and verify locally

From `G:\Try_out`:

```powershell
.\scripts\test-control-plane.ps1
```

To open the safe preview:

```powershell
cd G:\Try_out\web-preview
npm run dev
```

Without both server-side bindings, the Worker always selects preview mode:

- `DEVVIT_CONTROL_BASE_URL` — the exact installation prefix, for example
  `https://<app-slug>-<subreddit-id>-external.devvit.net/external/control/v1`
- `DEVVIT_CONTROL_TOKEN` — the Reddit-managed `devvit_at_...` secret

These values belong in the server/Worker secret environment only. Do not put
them in a frontend environment variable, JavaScript bundle, source file, or
installer. For a workspace-confined local integration, copy
`web-preview/.dev.vars.example` to the ignored `web-preview/.dev.vars` file and
replace both placeholders. Production hosting must use its server-side secret
binding mechanism instead of a committed file.

The current POC assumes an owner-run localhost control API. Do not expose it on
a public network with a managed token configured: multi-user operator sign-in,
moderator authorization, installation isolation, disconnect, and token rotation
are still release-gate work. Devvit installation approval and the server-managed
token replace a browser-held Reddit OAuth token; the frontend never asks for a
Reddit password.

## Live activation gate

The code path is implemented, but it is not an active Reddit connection yet.
Reddit currently labels External Endpoints as limited access. Live activation
therefore still requires:

1. Reddit approval for External Endpoints.
2. A separately authorized upload/install of this Devvit version.
3. A managed token created in Reddit Developer Settings.
4. The exact installed external endpoint prefix and token stored in the local
   backend's server-only secret environment.
5. Read-only snapshot/configuration/safe-check verification before any start or
   run-once command.
6. Operator authentication and authorization before any non-local deployment.

No upload, install, token creation, login, live endpoint call, or Reddit post is
performed by the local test suite.

Official references:

- [Devvit External Endpoints](https://developers.reddit.com/docs/capabilities/server/external-endpoints)
- [Devvit Web overview](https://developers.reddit.com/docs/capabilities/devvit-web/devvit_web_overview)
