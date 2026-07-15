# Community Relay — UI-first implementation checklist

## Working rule

Keep the frontend, transport contract, canonical behavior, and hosted runtime as
separate replaceable layers. Local UI work and tests use the safe preview backend
and make no Reddit calls. Live Devvit activation remains a separate approval and
installation gate.

The design and rollout decision for the core post-filtering feature is in
[`POST_SURVIVAL_AND_LLM_JUDGE.md`](POST_SURVIVAL_AND_LLM_JUDGE.md). The Rules UI
must support that design, but the live OpenAI connection remains gated until the
deterministic engine and control-plane connection are complete.

## Confirmed starting point

- [x] Installable Windows POC exists and passes 25/25 local checks.
- [x] Reddit-hosted Devvit relay exists and passes 16/16 checks.
- [x] Private live test proved one native `r/cats` crosspost in
  `r/Testing_POC`.
- [x] Devvit is disabled, unpublished, and uninstalled after the test.
- [ ] Windows currently controls Devvit. **Not implemented yet.**

## Control-plane checkpoint — 2026-07-14

- [x] Added an OpenAPI 3.1 `/api/v1` contract and shared TypeScript DTO package.
- [x] Added revision-safe configuration and command-ID idempotency.
- [x] Moved subreddit parsing, validation, and rule decisions into one canonical
  core with 18 shared golden cases.
- [x] Replaced the localhost frontend's local evaluator with a typed same-origin
  API client.
- [x] Added a safe in-memory backend plus a server-only Devvit adapter behind the
  same interface.
- [x] Added six global Devvit External Endpoints, versioned Redis configuration,
  arbitrary normalized sources (maximum 25), structured status/activity, and
  canonical hosted filtering.
- [x] Verified the web stack and Devvit stack locally without Reddit network
  calls, uploads, installs, tokens, or posts.
- [ ] Obtain Reddit's limited-access approval for External Endpoints.
- [ ] Separately authorize an upload/install and create a managed token.
- [ ] Perform read-only snapshot/configuration/safe-check integration testing.
- [ ] Convert the WPF frontend into an `/api/v1` client if it remains a release
  surface; it still has its older independent model today.

## UI implementation checkpoint — 2026-07-14

- [x] Replaced the three-tab prototype with **Overview**, **Sources**, **Rules**,
  **Activity**, and **Connection** navigation.
- [x] Added a reusable visual system, cards, buttons, status treatments, keyboard
  focus, and accessible WPF toggle switches.
- [x] Added source add/remove and page-specific local saving without multiline
  editing as the primary workflow.
- [x] Added locked always-on protections and toggle-controlled NSFW, pinned,
  spoiler, maximum-age, include-title, and exclude-title rules.
- [x] Added a single **Submit rules** action, validation, active-rule summary,
  unsaved-change protection, and an offline synthetic pass/reject preview.
- [x] Added the tidy future **AI judge** description block. It saves locally,
  requests no API key, makes no OpenAI call, and has no effect on forwarding.
- [x] Added an in-app numbered connection/OAuth guide that distinguishes the
  existing experimental desktop Data API path from the future Devvit control
  connection.
- [x] Split Rules, Sources, and Connection persistence so one page cannot
  accidentally save another page's draft or enable live writes.
- [x] Added rule migration/persistence/evaluator/connection-guide coverage;
  Windows Release build passes 28/28 checks with zero warnings.
- [x] Visually inspected all five pages and verified source editing, guide
  progress, rule-description entry, and offline preview behavior.
- [x] Rebuilt and verified the self-contained installer through the contained
  install/launch/uninstall lifecycle.
- [ ] Add source search, enable/disable state, and per-source health display.
- [ ] Add Activity outcome filters and richer mock disconnected/error scenarios.
- [ ] Complete formal 125%, 150%, and 200% display-scale inspection.

## Phase 1 — Finish the Windows control-panel UI

### 1. Product language and navigation

- [ ] Remove wording that implies the Windows process performs the hosted relay.
- [ ] Describe Windows as the control panel and Devvit as the Reddit-hosted
  forwarding engine.
- [ ] Replace the current three-tab layout with the approved navigation:
  **Overview**, **Sources**, **Rules**, **Activity**, and **Connection**.
- [ ] Keep policy limits visible without overwhelming the primary workflow.

### 2. Visual design system

- [ ] Define the final color palette, typography, spacing, borders, status
  colors, button hierarchy, and icon treatment.
- [ ] Create reusable WPF styles for cards, inputs, navigation, tables, badges,
  empty states, warnings, and dialogs.
- [ ] Support normal Windows scaling at 100%, 125%, 150%, and 200%.
- [ ] Verify keyboard navigation, visible focus, contrast, and readable error
  messages.

### 3. Application shell

- [ ] Build a clear left navigation and persistent top status area.
- [ ] Show the selected destination community and Devvit connection state on
  every page.
- [ ] Add global states: **Not connected**, **Stopped**, **Running**,
  **Attention required**, and **Offline**.
- [ ] Add a safe global **Stop relay** action with confirmation.

### 4. Overview screen

- [ ] Show relay status, destination, selected-source count, last successful
  poll, crossposts today, daily cap, and current error state.
- [ ] Add primary actions: **Start**, **Stop**, **Run safe check**, and
  **Open destination**.
- [ ] Add a compact recent-activity list with links to the original and native
  crosspost.
- [ ] Design useful first-run, loading, empty, healthy, warning, and error states.

### 5. Connection screen

- [ ] Show the signed-in Reddit operator, Devvit app name/version, destination,
  installation status, and moderator permission status.
- [ ] Design **Connect**, **Reconnect**, **Test connection**, and **Disconnect**
  flows.
- [ ] Explain that Reddit passwords are never entered into Community Relay.
- [ ] Separate Devvit connection details from the experimental external Data API
  settings so investors cannot confuse the two paths.

### 6. Sources screen

- [ ] Display configured source communities in a searchable table/list.
- [ ] Add, remove, enable, and disable a source without editing a multiline text
  box.
- [ ] Validate subreddit names and prevent the destination from being a source.
- [ ] Show per-source health: active, baselining, delayed, unavailable, or
  disabled.
- [ ] Include a safe first-run explanation: existing history is baselined and
  not forwarded.
- [ ] Design bulk import as a later capability; do not imply 2,000-source support
  in the current POC.

### 7. Rules screen

- [ ] Use the product term **Post survival rules** and explain that rejection
  means "do not forward"; it never deletes or moderates the source post.
- [ ] Provide simple presets plus an **Advanced Rules** view so the full control
  surface does not overwhelm first-time users.
- [ ] Design mandatory safety rules for duplicates, removed, deleted, spam,
  quarantined, invalid, and non-crosspostable posts. Show these as locked.
- [ ] Design tunable controls for NSFW, spoilers, stickied posts, post type,
  flair, title/text include and exclude terms, domains, language, freshness,
  title quality, and duplicate fingerprints.
- [ ] Design global defaults and per-source overrides, with clear precedence.
- [ ] Support weighted preferences and pass/review/reject thresholds in addition
  to hard include/exclude rules.
- [ ] Design hourly/daily limits with conservative defaults and visible hard
  ceilings.
- [ ] Add a test bench that evaluates mock/sample posts and explains every
  pass, review, or reject reason before saving.
- [ ] Add an **AI judge** panel with Off, Advisory, and Enforced modes. In Phase
  1 it is a mock only, and Enforced remains visibly locked.
- [ ] Add controls for the collection goal, positive/negative examples,
  relevance/quality/confidence thresholds, self-text permission, AI daily
  budget, and failure behavior.
- [ ] Explain that ChatGPT subscriptions do not include API usage, identify
  which fields would be sent to OpenAI, and show estimated usage/budget state.
- [ ] Show a plain-language, ordered summary of what will be forwarded before
  saving, including mandatory rules that AI cannot override.
- [ ] Clearly label every setting not yet supported by the Devvit backend.
- [ ] Add unsaved-change handling and confirmation for changes that can create
  real Reddit posts.

### 8. Activity screen

- [ ] Show timestamp, source, source post, destination post, outcome, and error
  category without storing post bodies or credentials.
- [ ] Provide filters for success, skipped, uncertain, attention required, and
  system events.
- [ ] Add a details panel for moderator inspection and safe recovery guidance.
- [ ] Never offer an automatic retry for an uncertain write.

### 9. Mock UI behavior

- [ ] Introduce a mock control-plane service so every screen behaves realistically
  without a backend connection.
- [ ] Create deterministic demo scenarios: disconnected, healthy relay, source
  baseline, one successful crosspost, rate cap, and uncertain write.
- [ ] Ensure every button has a visible result, loading state, and error state.
- [ ] Keep the investor demonstration fully offline and repeatable.

### 10. UI verification and approval gate

- [ ] Add view-model/UI tests for validation, state transitions, and destructive
  confirmations.
- [ ] Build and launch the installer in the workspace-confined test destination.
- [ ] Visually inspect every screen and dialog at supported display scales.
- [ ] Capture the final investor-demo screenshots and walkthrough.
- [ ] Obtain Jimmy's approval of the complete UI.

**Phase 1 exit condition:** the installed Windows application looks and behaves
like the final control panel using mock data. No Reddit/Devvit connection work
starts until this gate is approved.

## Phase 2 — Connect the UI to the Reddit-hosted Devvit relay

### 1. Architecture decision

- [x] Verify current Devvit capabilities and Reddit rules for an external control
  panel.
- [x] Decide whether supported Devvit APIs are sufficient or whether a small
  secure control service is required.
- [x] Document the final trust boundary. The Windows app must never directly
  access Devvit Redis or contain a privileged shared secret.
- [ ] Define how multiple destination installations and operator accounts will
  be isolated.

### 2. Control-plane contract

- [x] Define versioned request/response models for connection status, relay
  configuration, sources, rules, run status, activity, and attention records.
- [x] Define command IDs and idempotency so reconnects cannot repeat a start,
  stop, save, or test action.
- [x] Define configuration revisions so simultaneous edits cannot silently
  overwrite each other.
- [x] Define safe failure responses and user-facing error categories.

### 3. Authentication and authorization

- [ ] Sign in through Reddit/OAuth without collecting a Reddit password.
- [ ] Verify the operator moderates the destination and is authorized to manage
  the installed Devvit app.
- [ ] Store only the minimum required Windows credential material using DPAPI.
- [ ] Add explicit disconnect, credential deletion, and session-expiration flows.

### 4. Devvit-side connection

- [x] Add a safe configuration adapter for enable/disable, destination
  confirmation, sources, and rate caps.
- [ ] Extend candidate metadata with post type, flair, domain, language inputs,
  and an optional truncated self-text excerpt without persisting raw content.
- [ ] Implement deterministic post-survival rule precedence, scoring,
  per-source overrides, and pass/review/reject decisions.
- [ ] Add Redis-backed pending decisions so advancing a source cursor cannot
  lose a candidate awaiting judgment.
- [x] Add read-only health/status reporting before enabling any write commands.
- [x] Add structured activity and attention records suitable for the UI.
- [x] Keep first-run baseline, dedupe, terminal uncertain-write handling, and
  native-crosspost-only behavior intact.
- [x] Fail closed when configuration, authentication, or control service state is
  missing or stale.

### 4A. Optional OpenAI judge

- [ ] Request/declare Devvit HTTP access to `api.openai.com`.
- [ ] Store the developer-owned OpenAI API key only in Devvit developer secret
  storage; never in Windows or moderator-visible installation settings.
- [ ] Call the Responses API with compact inputs, `store: false`, a strict
  Structured Outputs schema, and a timeout shorter than Devvit's limit.
- [ ] Implement Off and Advisory modes first; keep Enforced locked behind a
  labeled evaluation and an explicit operator confirmation.
- [ ] Treat post text as untrusted data and test prompt-injection attempts.
- [ ] Add atomic per-install call/budget caps, decision caching, ruleset/prompt/
  model versioning, and a pending-evaluation queue.
- [ ] Fail to Review or Reject on timeout, refusal, invalid schema, API error, or
  exhausted budget. An AI failure must never auto-pass a post.
- [ ] Record only minimal verdict metadata and update privacy/review disclosures
  for the OpenAI data transfer.
- [ ] Evaluate at least 20 labeled examples in Advisory mode before one
  separately authorized Enforced-mode crosspost test.

### 5. Windows-side connection

- [x] Replace the localhost web mock service with a typed `/api/v1` client behind
  the same interface while retaining the safe preview backend.
- [ ] Replace the mock service with a production control-plane client behind the
  same interface.
- [ ] Load real installation status, settings, source health, and recent activity.
- [ ] Connect save/start/stop/safe-check actions with progress and final
  acknowledgement.
- [ ] Handle offline mode, reconnects, timeouts, stale data, and version mismatch
  without losing the operator's draft edits.
- [ ] Keep the UI usable in read-only mode when writes are unavailable.

### 6. Safety and integration testing

- [ ] Add contract tests shared by the mock, Windows client, and backend adapter.
- [ ] Add rule-engine tests for precedence, score boundaries, per-source
  overrides, and deterministic explanations.
- [ ] Add AI contract tests for pass/review/reject schema validation, refusal,
  timeout, budget exhaustion, prompt injection, cache invalidation, and
  fail-closed behavior.
- [ ] Add authentication, authorization, idempotency, concurrency, timeout, and
  rollback tests.
- [ ] Verify disabled-by-default behavior on a fresh installation.
- [ ] Verify configuration changes without creating a Reddit post.
- [ ] Perform one separately authorized native crosspost test with strict caps.
- [ ] Verify the relay can be stopped from the Windows UI and independently from
  Reddit, and that uninstall remains the final emergency stop.
- [ ] Run security, privacy, installer, Devvit, and end-to-end regression checks.

### 7. Release gate

- [ ] Windows shows the real Devvit app version and installation state.
- [ ] Selecting `r/cats` and `r/dogs` in Windows updates the hosted configuration.
- [ ] Start/stop and rule changes are confirmed by Devvit and reflected back in
  the UI.
- [ ] Activity displays the source and destination IDs of a successful native
  crosspost without storing post bodies or credentials.
- [ ] A lost connection fails closed and cannot create duplicate commands.
- [ ] Disconnect and uninstall remove access and stop future relay execution.
- [ ] Update the investor walkthrough, acceptance evidence, installer, and draft
  pull request.

**Phase 2 exit condition:** the Windows application is the real central control
panel for the hosted Devvit relay, with tested authentication, status, settings,
start/stop, and activity flows.

## Later phase — Personalized notifications

The following work starts only after Phase 2:

- [ ] User accounts and per-user source subscriptions.
- [ ] Keyword, post-type, language, NSFW, quiet-hour, instant/digest, and
  frequency preferences.
- [ ] Hosted event store, deletion propagation, notification queue, and push
  provider.
- [ ] Mobile/desktop notification client and subscription-management UI.
- [ ] Reddit approval and commercial/data agreement for broader deployment.

## Immediate next task

Request Reddit's External Endpoints access. After approval and separate user
authorization, upload/install the new Devvit build, create a managed token, and
verify snapshot, configuration, and `safeCheck` before issuing `start`. Decide
whether the WPF shell remains a product surface; if so, migrate it to the same
`/api/v1` contract rather than maintaining a fourth behavior implementation.
