# Reddit API Allowance and Relay Latency

> Last verified: 2026-07-28

This document gives the direct answers first, followed by the calculations,
platform differences, and current RedSift proof level.

## Direct answers

### 1. What is the allowance?

**External Reddit Data API:** An OAuth client that Reddit has approved as
eligible for free access receives **100 queries per minute (QPM) per OAuth client
ID**, averaged over a **10-minute window**. That is about 1,000 requests per 10
minutes for the entire client.

The allowance is per client ID, not per Reddit user. Polling, pagination,
crosspost submissions, retries, and other API calls share the budget. Free
access is approval-dependent. Commercial use requires Reddit's written
permission and may require a separate agreement.

**Reddit-hosted Devvit:** Reddit publishes **no numeric Reddit API QPM allowance
and no maximum source-subreddit count**. The external 100-QPM number must not be
presented as a Devvit limit.

### 2. What is the latency?

RedSift must poll arbitrary source communities, so detection is not instant.

| Scenario | Nominal detection latency | Qualification |
| --- | --- | --- |
| Ideal external model: 25 sources every 30 seconds | 0-30 seconds; about 15 seconds average | Capacity calculation, not the current Windows loop |
| Current Windows engine at 25 sources | One roughly 49-second-plus cycle; about half a cycle average | Includes 0.75-second read spacing and a 30-second post-sweep wait; API time and backoff add delay |
| Current Devvit one-minute schedule | Roughly 0-60 seconds; about 30 seconds average, plus execution | Scheduler and runtime delays mean 60 seconds is not guaranteed |
| External model: 50-80 low-volume sources | Roughly 0-60 seconds at one-minute polling | Mathematical planning range, not production-proven |
| External model: 2,000 sources | At least 20 minutes per read-only sweep | About 25 minutes at an 80-QPM planning budget, before writes |

Forwarding occurs after detection. Queues, pagination, retries, scheduler delay,
rate-limit backoff, API duration, and posting controls increase end-to-end
latency.

## Practical near-real-time range

Assuming one listing request per source per poll and retaining about 20%
headroom, the external API planning range is:

| Poll interval | Practical sources before write traffic |
| ---: | ---: |
| 10 seconds | About 10-13 |
| 15 seconds | About 20 |
| 30 seconds | About 30-40 |
| 60 seconds | About 50-80 |

There is no universal maximum based only on subreddit count. A few extremely
active sources can create more forwarding load than many quiet sources.

## What the current POC proves

The authorized live test proved:

- r/cats and r/dogs as sources;
- r/Testing_POC as the destination;
- exactly one native Reddit crosspost; and
- the app was disabled afterward and remained unpublished.

The engine and control-plane contract have a conservative **25-source cap**.
However, the currently usable Devvit installation settings expose only cats and
dogs. General 25-source configuration depends on the limited-access External
Endpoints control path, which is code-ready but not activated.

> Two sources are live-proven. The code has a 25-source safety cap, but a general
> 25-source live configuration and sustained operation at that cap are not yet
> proven.

See [the live-test record](../devvit/docs/LIVE_TEST_2026-07-14.md).

## External API calculation

Let N be the source count, P the polling interval in seconds, F the number of
forwarded posts per minute, and H pagination, retries, and other requests.

~~~text
total QPM = N x (60 / P) + F + H
~~~

The published ceiling is 100 QPM. A safer planning target is approximately 80
total QPM:

~~~text
N x (60 / P) + F + H <= 80 recommended
~~~

Live X-Ratelimit-Used, X-Ratelimit-Remaining, and X-Ratelimit-Reset headers must
still be monitored.

## Capacity by polling interval

| Poll interval | Theoretical read-only ceiling | Planning ceiling before writes |
| ---: | ---: | ---: |
| 5 seconds | 8 sources | 6 sources |
| 10 seconds | 16 sources | 13 sources |
| 15 seconds | 25 sources | 20 sources |
| 20 seconds | 33 sources | 26 sources |
| 30 seconds | 50 sources | 40 sources |
| 60 seconds | 100 sources | 80 sources |
| 5 minutes | 500 sources | 400 sources |
| 10 minutes | 1,000 sources | 800 sources |

The theoretical column spends all 100 QPM on reads. The planning column spends
80 QPM on reads, but still does not reserve calls for forwarding.

### Idealized 25-source external case

| Poll interval | Read QPM | Remaining below 100 QPM | Assessment |
| ---: | ---: | ---: | --- |
| 10 seconds | 150 | -50 | Exceeds the allowance |
| 15 seconds | 100 | 0 | No capacity for forwarding |
| 20 seconds | 75 | 25 | Little safe room |
| 30 seconds | 50 | 50 | Reasonable planning point |
| 60 seconds | 25 | 75 | Safest, with higher latency |

The 30-second row is an idealized synchronized model. The current Windows loop
spaces reads and then waits after each complete sweep, so its real 25-source
cycle is roughly 48.75 seconds plus API execution time.

Reddit does not publish a universal automated-posting allowance. Remaining
under 100 QPM does not guarantee that high-volume crossposting is safe.

## Why 2,000 sources are not near real time

~~~text
2,000 / 100 QPM = 20 minutes per read-only sweep
2,000 / 80 QPM  = 25 minutes per planned sweep
~~~

Polling 2,000 sources every 30 seconds would require about **4,000 listing reads
per minute before one post is forwarded**. Writes, pagination, retries, and
backoff make the interval longer.

A 2,000-source near-real-time product needs Reddit's agreement and a different,
likely sharded or approved event-based ingestion architecture. It cannot be
promised under the normal free external allowance.

## Other constraints

Reddit's supported /r/{subreddit}/new listing defaults to 25 posts and accepts
up to 100 per page. Falling behind the first page requires pagination, which
uses more requests and adds latency.

Reddit does not document a push or WebSocket feed for ordinary subreddit posts
through the external Data API. Multi-community JSON routes exist, but a Reddit
administrator described them as undocumented internal interfaces. Capacity
planning should assume one supported listing request per source.

Devvit is a separate capacity question. Its documented constraints include:

- up to 10 live recurring scheduler actions per installation;
- normal minute-level recurrence;
- experimental seconds-granularity that can be delayed;
- a 30-second Devvit Web request-handler limit; and
- triggers scoped to communities where the app is installed.

Ten scheduler actions do not mean ten sources: one action can process a batch.
The practical maximum depends on job runtime, API latency, scheduler delay,
internal throttling, source activity, retries, and destination posting volume.
Because RedSift is installed in the destination, triggers cannot replace polling
for arbitrary sources such as r/cats and r/dogs.

## Recommended next validation

1. Keep the 25-source code safety cap.
2. Keep the live installation at the proven cats-and-dogs scope until the
   general control path is authorized and activated.
3. Run staged 24-72 hour soak tests at 25, 50, and 100 sources.
4. Measure missed posts, duplicates, job duration, retries, errors, rate-limit
   responses, and end-to-end latency.
5. Queue and pace crosspost writes.
6. Obtain Reddit's production and commercial approval before selling the
   service.

## Official references

- [Reddit Data API Wiki](https://support.reddithelp.com/hc/en-us/articles/16160319875092-Reddit-Data-API-Wiki)
- [Responsible Builder Policy](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy)
- [Developer Platform and Accessing Reddit Data](https://support.reddithelp.com/hc/en-us/articles/14945211791892-Developer-Platform-Accessing-Reddit-Data)
- [Reddit Data API Terms](https://redditinc.com/policies/data-api-terms)
- [Reddit Developer Terms](https://redditinc.com/policies/developer-terms)
- [Reddit /new listing documentation](https://www.reddit.com/dev/api/#GET_new)
- [Devvit Reddit API](https://developers.reddit.com/docs/capabilities/server/reddit-api)
- [Devvit Scheduler](https://developers.reddit.com/docs/capabilities/server/scheduler)
- [Devvit Web limitations](https://developers.reddit.com/docs/capabilities/devvit-web/devvit_web_overview#limitations)
- [Devvit trigger API](https://developers.reddit.com/docs/api/public-api/classes/Devvit#addtrigger)
- [Reddit spam policy](https://support.reddithelp.com/hc/en-us/articles/360043504051-Spam)
- [Reddit administrator clarification on combined subreddit URLs](https://www.reddit.com/r/redditdev/comments/1d5ru27/comment/l72chxo/)
