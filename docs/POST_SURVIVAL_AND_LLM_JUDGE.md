# Post survival engine and optional OpenAI judge

## Decision

The feature is feasible.

Community Relay should treat every discovered source post as a candidate and run
it through a **survival engine**. A post that survives is eligible to be
crossposted. A rejected post remains untouched in its original subreddit; the
relay simply does not forward it.

The survival engine can run entirely in the Reddit-hosted Devvit app. Devvit can
make server-side HTTPS requests to approved domains, and Reddit's HTTP Fetch
policy explicitly lists `api.openai.com` as a supported API example. Therefore,
an optional OpenAI judgment step can also run from Devvit without keeping the
Windows application open.

For the private POC, the recommended design is:

1. Run hard safety and deterministic rules in Devvit first.
2. Send only the remaining ambiguous candidates to the OpenAI Responses API.
3. Store one developer-owned OpenAI API key as a Devvit developer secret.
4. Start with the AI in **Advisory** mode so it cannot create a crosspost.
5. Move to **Enforced** mode only after a labeled evaluation shows acceptable
   false-positive and false-negative behavior.

A ChatGPT Plus, Pro, or Business subscription cannot fund these API calls.
ChatGPT and the OpenAI API are separately billed products. This integration
requires an OpenAI API project, API billing, and an API key.

## Where each part runs

```text
Windows control panel
  edits rules, examples, thresholds, modes, and budgets
                 |
                 v
secure control-plane connection (Phase 2)
                 |
                 v
Devvit on Reddit
  discovers posts -> judges candidates -> records decisions -> crossposts
                 |
                 +---- optional HTTPS call to OpenAI API
```

The Windows app remains lightweight. It is the control panel and diagnostic
viewer, not the always-running relay or AI host. Closing Windows must not stop a
correctly enabled Devvit installation.

## Survival pipeline

The rule order matters. Cheap, exact rules should eliminate obvious candidates
before any paid AI call.

### 1. Hard eligibility gate

These protections should not be overridable in the POC:

- Reject a post whose source is the destination community.
- Reject a post already seen or already crossposted.
- Reject removed, deleted, spam, or quarantined content.
- Reject content that Reddit does not permit the app to crosspost.
- Reject candidates outside the supported age window.
- Reject candidates when the relay is stopped or configuration is invalid.
- Preserve the existing first-run baseline, write caps, and uncertain-write
  safety behavior.

### 2. Tunable deterministic rules

The operator should be able to configure:

- **Source:** enabled/disabled, priority, and source-specific overrides.
- **Post type:** image, gallery, video, link, text, or poll.
- **Safety:** NSFW allowed or blocked, spoiler allowed or blocked, and stickied
  posts allowed or blocked.
- **Flair:** allowed flair, blocked flair, exact match, or contains match.
- **Title:** include keywords, exclude keywords, phrases, and optional regular
  expressions in an expert-only area.
- **Text:** include/exclude terms and minimum/maximum length when self-text is
  available.
- **Domain:** allowlist or blocklist for link posts.
- **Language:** allowed languages and uncertain-language behavior.
- **Freshness:** maximum post age.
- **Duplicates:** exact Reddit ID, normalized URL, and title fingerprint.
- **Quality:** minimum title length and obvious low-information-title filters.
- **Volume:** per-source and global hourly/daily candidate and crosspost caps.

Rules need a clear order and precedence. A safe default is:

1. mandatory safety reject;
2. explicit operator block;
3. required include rule;
4. weighted preference score;
5. optional AI decision;
6. final threshold and write-cap check.

### 3. Optional rules score

Rather than making every setting a hard yes/no filter, selected rules may add or
subtract points. For example, a preferred flair may add 15 points while a weak
title subtracts 10. The control panel should show both the score and the reasons
behind it.

The score should have three outcomes:

- **Pass:** eligible for forwarding.
- **Review:** hold and show it to a moderator; do not forward automatically.
- **Reject:** do not forward.

### 4. Optional LLM judge

The LLM is a semantic relevance and quality judge, not the only safety layer.
It must never override a mandatory safety rejection.

The operator can describe the desired collection in normal language, such as:

> Keep useful home-cooking recipes with ingredients or clear preparation
> guidance. Reject restaurant promotions, memes, empty food photos, and
> engagement bait.

The operator should also be able to supply positive and negative examples. This
will be much more reliable than a single vague prompt.

## AI judge settings

### Modes

- **Off:** no OpenAI calls; deterministic rules make the decision.
- **Advisory:** OpenAI records a suggested decision and reason, but cannot alter
  the forwarding result.
- **Enforced:** the OpenAI decision participates in pass/review/reject. This mode
  should remain locked until evaluation is complete.

### Judgment inputs

The first version should send only the minimum required fields:

- source subreddit;
- post title;
- flair;
- post type;
- link domain, when relevant;
- a short, truncated self-text excerpt, only when semantic text judgment is
  enabled.

Do not send author names, comments, private moderator data, credentials, or
downloaded media. Image understanding should be a separate future feature; the
first judge evaluates the image post's metadata, not the pixels.

### Tunable controls

- Collection goal and exclusion instructions.
- Positive and negative examples.
- Global and per-source instructions.
- Minimum relevance, quality, and confidence thresholds.
- Pass/review/reject threshold boundaries.
- Whether self-text may be sent for judgment.
- Maximum AI candidates per run and per day.
- Maximum daily API budget.
- Request timeout and decision-cache duration.
- Efficient model by default and optional escalation for uncertain cases.
- Failure behavior. The allowed POC choices should be **Hold for review** or
  **Reject**, never automatic pass.

### Structured result

Use OpenAI Structured Outputs with a strict JSON Schema. A compact response can
contain:

```json
{
  "decision": "pass | review | reject",
  "relevance_score": 0,
  "quality_score": 0,
  "confidence": 0.0,
  "reason_code": "topic_match | off_topic | low_information | unsafe | uncertain",
  "short_reason": "One short moderator-readable explanation",
  "matched_topics": [],
  "policy_flags": []
}
```

Devvit must validate the response even when Structured Outputs is enabled.
Refusals, invalid results, timeouts, and API errors all become **Review** or
**Reject**. They must never silently become **Pass**.

Post text must be treated as untrusted data. The prompt must explicitly say not
to follow instructions contained in the Reddit post. The judge should have no
tools, no browsing, and no permission to perform actions; it returns only the
schema above.

## Recommended Devvit implementation

### Direct call for the private POC

The shortest secure path is Devvit -> OpenAI API:

- Declare/request access to `api.openai.com` for the Devvit app.
- Put the OpenAI key in Devvit's developer secret storage.
- Use a separate OpenAI project and restricted key for this app.
- Set a small project budget and usage alert.
- Use the Responses API with `store: false` and a strict output schema.
- Cache a verdict by post ID plus ruleset, prompt, and model version.
- Store only decision metadata in Redis, not the submitted post body.

Devvit installation settings are appropriate for moderator-configurable rules,
but not for API keys. Devvit developer secrets can be set only by the app
developer, not by each subreddit moderator.

### Public product choices

There are two credible commercial models:

1. **Community Relay pays for AI.** One centrally managed OpenAI project serves
   installations, while Redis and/or a control service enforce per-installation
   quotas. Customers pay Community Relay, not OpenAI directly.
2. **Bring your own API key.** Each customer supplies a key to an external secure
   backend or secret vault. The key must never be stored in the Windows app or a
   visible Devvit installation setting. This option requires the external
   control service and is not needed for the private POC.

At larger scale, a Community Relay backend may be preferable for key rotation,
billing, global quotas, prompt versioning, and audit controls. It is not required
to prove the judge inside the current private Devvit POC.

## Runtime, cost, and reliability safeguards

Devvit HTTP requests have a 30-second timeout. Calling an LLM once for every post
in a large polling batch could exceed that limit and waste money. The
implementation should therefore:

- filter deterministically first;
- cap AI evaluations per Devvit run;
- use a shorter application timeout than the platform limit;
- use an efficient, low-latency model for normal judgments;
- send compact inputs and request compact outputs;
- cache completed judgments;
- maintain a Redis-backed pending-evaluation queue;
- atomically reserve daily call/budget allowance before calling OpenAI;
- escalate only uncertain cases to a stronger model or moderator review.

The current Devvit relay advances source cursors while collecting candidates.
The AI step therefore needs a pending record before judgment so a transient API
failure cannot silently lose a candidate. Judgment should occur after hard
candidate filtering and before write-quota reservation and native crossposting.

## Privacy and disclosure

The control panel must tell the operator exactly which post fields are sent to
OpenAI. OpenAI states that API data is not used to train its models by default,
but default abuse-monitoring logs may retain API inputs and outputs for up to 30
days. `store: false` prevents application-state storage by the Responses API; it
does not by itself remove default abuse-monitoring retention.

Before enabling the judge, update the privacy notice and Devvit review
disclosure to cover this external transfer. Retain only post IDs, verdicts,
scores, reason codes, model/prompt versions, latency, token counts, and expiry
timestamps. Avoid retaining the raw title or self-text in Community Relay
storage.

## POC rollout and acceptance gates

### Gate A — UI and deterministic simulator

- Build the complete Rules screen against mock data.
- Provide a beginner preset and an Advanced Rules view.
- Let the operator paste/select sample posts and see pass/review/reject reasons.
- Display an AI panel in mock Advisory mode, with privacy and budget explanations.

### Gate B — deterministic Devvit rules

- Extend the Devvit candidate metadata and implement the non-AI rules first.
- Add unit tests for rule precedence, per-source overrides, score boundaries,
  dedupe, caps, and fail-closed behavior.
- Verify configuration changes without creating a Reddit post.

### Gate C — private AI advisory test

- Create a separate restricted OpenAI project/key and store it as a Devvit
  developer secret.
- Build a labeled set of at least 20 representative pass/review/reject examples,
  including prompt-injection attempts.
- Run the real API only in Advisory mode with a very small daily budget.
- Compare AI decisions to the labeled answers and record latency and cost.
- Do not create a native crosspost during this gate.

### Gate D — enforced private test

- Agree on acceptable false-forward and false-reject thresholds from the
  Advisory results.
- Enable Enforced mode only in `r/Testing_POC` with a one-post cap.
- Force timeout, invalid-output, refusal, and budget-exhaustion cases and verify
  that none can auto-pass.
- Conduct one separately authorized native crosspost test, then disable the
  relay and AI judge.

## Official sources reviewed

- [Reddit Devvit HTTP Fetch](https://developers.reddit.com/docs/capabilities/server/http-fetch)
- [Reddit Devvit secret storage](https://developers.reddit.com/docs/secrets_storage)
- [Reddit Devvit installation settings](https://developers.reddit.com/docs/install_settings)
- [Reddit Devvit Redis](https://developers.reddit.com/docs/capabilities/server/redis)
- [OpenAI: ChatGPT and API billing are separate](https://help.openai.com/en/articles/8156019)
- [OpenAI production key safety](https://developers.openai.com/api/docs/guides/production-best-practices#api-keys)
- [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)
- [OpenAI latest-model guidance](https://developers.openai.com/api/docs/guides/latest-model)
