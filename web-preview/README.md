# Community Relay web control panel

This package contains the lightweight React frontend and its same-origin control
API. The browser never talks directly to Reddit or Devvit and never receives a
managed token.

## Local preview

Requirements: Node.js 22.13 or newer and the dependencies already declared in
`package.json`.

```powershell
cd G:\Try_out\web-preview
npm run dev
```

Open `http://localhost:3000`. With no backend secrets configured, the Worker
uses the safe in-memory implementation. Settings and commands exercise the real
versioned API and canonical rules engine, but no Reddit request or write can
occur.

## Verification

```powershell
cd G:\Try_out
.\scripts\test-control-plane.ps1
```

The web portion runs strict TypeScript, ESLint, shared golden rule fixtures, API
tests, a production Vinext build, server-render checks, and a compiled Worker API
smoke test.

## Package boundaries

- `app/` — React views and browser state
- `frontend/` — typed same-origin API client
- `backend/` — control-plane interface plus preview and Devvit adapters
- `worker/` — `/api/v1` routing before the Vinext renderer
- `../packages/relay-contract/` — transport DTOs and capabilities
- `../packages/relay-core/` — canonical normalization, validation, and decisions
- `../contracts/openapi.v1.yaml` — public version 1 API schema

See [`../docs/CONTROL_PLANE_API.md`](../docs/CONTROL_PLANE_API.md) for the route
map, security boundary, and Reddit live-activation gate.

## Devvit mode

The backend switches to Devvit mode only when both server-side bindings exist:

- `DEVVIT_CONTROL_BASE_URL`
- `DEVVIT_CONTROL_TOKEN`

The base URL must be the installed endpoint prefix ending in
`/external/control/v1`. The token is a Reddit-managed secret and must remain in
the Worker/server environment. Never use a public/client-prefixed environment
variable for it.

For local integration only, copy `.dev.vars.example` to the ignored `.dev.vars`
file after access is approved. Never commit the populated file. Use the hosting
platform's server-side secret binding for any deployed control API.

Reddit currently restricts External Endpoints to approved apps. Until approval,
installation, and token setup are complete, preview mode is the correct and
expected behavior.

This POC control API is owner-run on localhost. Do not make it publicly
reachable with a managed token until operator authentication and moderator
authorization have been implemented.
