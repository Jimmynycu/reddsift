import assert from "node:assert/strict";
import test from "node:test";
import type { PreviewCandidate } from "../../packages/relay-contract/src/index.ts";
import { InMemoryControlPlane } from "../backend/in-memory-control-plane.ts";
import { routeApiRequest } from "../backend/router.ts";
import { createControlPlaneClient } from "../frontend/control-plane-client.ts";

function createIntegratedClient() {
  const service = new InMemoryControlPlane({
    now: () => new Date("2026-07-14T10:00:00.000Z"),
    id: (() => {
      let sequence = 0;
      return () => `client-test-${++sequence}`;
    })(),
  });
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), "http://localhost");
    return routeApiRequest(new Request(url, init), service);
  };
  return createControlPlaneClient(fetcher);
}

function candidate(change: Partial<PreviewCandidate>): PreviewCandidate {
  return {
    id: "sample",
    source: "cats",
    title: "A useful community guide",
    createdAt: "2026-07-14T09:00:00.000Z",
    postFormat: "text",
    nsfw: false,
    pinned: false,
    spoiler: false,
    removedOrSpam: false,
    quarantined: false,
    crosspostable: true,
    duplicate: false,
    ...change,
  };
}

test("typed frontend client saves, reloads, and previews filter rules through /api/v1", async () => {
  const client = createIntegratedClient();
  const initial = await client.bootstrap();
  const value = structuredClone(initial.configuration.value);
  value.rules.postFormat = "mediaOnly";
  value.rules.skipSpoilers = true;
  value.rules.title.blockedAny = ["advertisement"];

  const saved = await client.saveConfiguration({
    expectedRevision: initial.configuration.revision,
    value,
  });
  assert.notEqual(saved.revision, initial.configuration.revision);

  const reloaded = await client.bootstrap();
  assert.equal(reloaded.configuration.revision, saved.revision);
  assert.deepEqual(reloaded.configuration.value.rules, value.rules);

  const preview = await client.previewRules({
    rules: reloaded.configuration.value.rules,
    now: "2026-07-14T10:00:00.000Z",
    candidates: [
      candidate({ id: "text" }),
      candidate({ id: "image", postFormat: "image" }),
      candidate({ id: "spoiler", postFormat: "video", spoiler: true }),
      candidate({ id: "blocked", postFormat: "mixed", title: "Advertisement with photos" }),
    ],
  });
  assert.deepEqual(preview.decisions.map((decision) => decision.reasonCode), [
    "POST_FORMAT",
    "PASS",
    "SPOILER",
    "BLOCKED_TITLE_MATCH",
  ]);
});

test("typed frontend client accepts names, r/name, and Reddit URLs", async () => {
  const client = createIntegratedClient();
  assert.equal((await client.resolveCommunity("cats")).canonical, "r/cats");
  assert.equal((await client.resolveCommunity("r/Dogs")).canonical, "r/dogs");
  assert.equal(
    (await client.resolveCommunity("https://www.reddit.com/r/Cooking/comments/example")).canonical,
    "r/cooking",
  );
  const suggestions = await client.suggestCommunities("c", 5);
  assert.ok(suggestions.length > 0);
  assert.ok(suggestions.every((suggestion) => suggestion.subreddit.toLowerCase().startsWith("c")));
});
