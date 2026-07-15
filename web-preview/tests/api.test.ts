import assert from "node:assert/strict";
import test from "node:test";
import {
  API_VERSION,
  DEFAULT_RULES,
  type ApiResponse,
  type BootstrapData,
  type CommandRecord,
  type RelayConfiguration,
  type RulePreviewResult,
  type VersionedConfiguration,
} from "../../packages/relay-contract/src/index.ts";
import { DevvitControlPlane, createControlPlaneService } from "../backend/devvit-control-plane.ts";
import { InMemoryControlPlane, inMemoryControlPlane } from "../backend/in-memory-control-plane.ts";
import { routeApiRequest } from "../backend/router.ts";

const fixedNow = new Date("2026-07-14T10:00:00.000Z");

function createService(): InMemoryControlPlane {
  let sequence = 0;
  return new InMemoryControlPlane({
    now: () => new Date(fixedNow),
    id: () => `test-${++sequence}`,
  });
}

async function request(
  service: InMemoryControlPlane,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  return routeApiRequest(
    new Request(`http://localhost${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers,
      },
    }),
    service,
  );
}

async function body<T>(response: Response): Promise<ApiResponse<T>> {
  return (await response.json()) as ApiResponse<T>;
}

function data<T>(response: ApiResponse<T>): T {
  assert.ok("data" in response, "expected a successful API envelope");
  return response.data;
}

test("health and bootstrap use versioned envelopes and conservative preview capabilities", async () => {
  const service = createService();
  const healthResponse = await request(service, "/api/v1/health", {
    headers: { "x-request-id": "health-request" },
  });
  assert.equal(healthResponse.status, 200);
  assert.equal(healthResponse.headers.get("cache-control"), "no-store");
  const health = await body<{ status: string; backendMode: string }>(healthResponse);
  assert.equal(health.apiVersion, API_VERSION);
  assert.equal(health.requestId, "health-request");
  assert.deepEqual(data(health), { status: "ok", backendMode: "preview", contractVersion: "1.0", behaviorVersion: "relay-rules-1" });

  const bootstrapResponse = await request(service, "/api/v1/bootstrap");
  const bootstrap = data(await body<BootstrapData>(bootstrapResponse));
  assert.equal(bootstrap.capabilities.liveWrites, false);
  assert.equal(bootstrap.capabilities.backendMode, "preview");
  assert.equal(bootstrap.configuration.revision, "preview-1");
  assert.equal(bootstrap.connection.authenticated, false);
  assert.equal(bootstrap.status.effectiveState, "stopped");
  assert.equal(bootstrap.activity[0]?.code, "PREVIEW_READY");
});

test("configuration writes normalize input and reject stale revisions", async () => {
  const service = createService();
  const current = data(await body<VersionedConfiguration>(await request(service, "/api/v1/configuration")));
  const value: RelayConfiguration = structuredClone(current.value);
  value.destination = "r/Testing_POC";
  value.sources = [
    { subreddit: "https://www.reddit.com/r/Cats/", enabled: true },
    { subreddit: "r/dogs", enabled: false },
  ];

  const savedResponse = await request(service, "/api/v1/configuration", {
    method: "PUT",
    body: JSON.stringify({ expectedRevision: current.revision, value }),
  });
  assert.equal(savedResponse.status, 200);
  const saved = data(await body<VersionedConfiguration>(savedResponse));
  assert.equal(saved.revision, "preview-2");
  assert.equal(saved.value.destination, "testing_poc");
  assert.deepEqual(saved.value.sources, [
    { subreddit: "cats", enabled: true },
    { subreddit: "dogs", enabled: false },
  ]);

  const staleResponse = await request(service, "/api/v1/configuration", {
    method: "PUT",
    body: JSON.stringify({ expectedRevision: current.revision, value }),
  });
  assert.equal(staleResponse.status, 409);
  const stale = await body<never>(staleResponse);
  assert.ok("error" in stale);
  assert.equal(stale.error.code, "REVISION_CONFLICT");
  assert.equal(stale.error.currentRevision, "preview-2");
});

test("rule preview delegates decisions to the canonical core evaluator", async () => {
  const service = createService();
  const rules = structuredClone(DEFAULT_RULES);
  rules.postFormat = "mediaOnly";
  const previewResponse = await request(service, "/api/v1/rules/preview", {
    method: "POST",
    body: JSON.stringify({
      rules,
      now: fixedNow.toISOString(),
      candidates: [
        {
          id: "text-post",
          source: "cats",
          title: "A useful guide",
          createdAt: fixedNow.toISOString(),
          postFormat: "text",
          nsfw: false,
          pinned: false,
          spoiler: false,
          removedOrSpam: false,
          quarantined: false,
          crosspostable: true,
          duplicate: false,
        },
        {
          id: "adult-image",
          source: "dogs",
          title: "Recovery photo",
          createdAt: fixedNow.toISOString(),
          postFormat: "image",
          nsfw: true,
          pinned: false,
          spoiler: false,
          removedOrSpam: false,
          quarantined: false,
          crosspostable: true,
          duplicate: false,
        },
      ],
    }),
  });
  assert.equal(previewResponse.status, 200);
  const preview = data(await body<RulePreviewResult>(previewResponse));
  assert.equal(preview.behaviorVersion, "relay-rules-1");
  assert.deepEqual(preview.decisions.map((decision) => decision.reasonCode), ["POST_FORMAT", "NSFW_DISABLED"]);

  const malformedResponse = await request(service, "/api/v1/rules/preview", {
    method: "POST",
    body: JSON.stringify({ rules, candidates: [null] }),
  });
  assert.equal(malformedResponse.status, 400);
  const malformed = await body<never>(malformedResponse);
  assert.ok("error" in malformed);
  assert.equal(malformed.error.fieldErrors?.[0]?.code, "INVALID_CANDIDATE");
});

test("saved filter choices survive bootstrap and produce matching API preview decisions", async () => {
  const service = createService();
  const current = data(await body<VersionedConfiguration>(await request(service, "/api/v1/configuration")));
  const value = structuredClone(current.value);
  value.rules = {
    ...structuredClone(DEFAULT_RULES),
    postFormat: "skipImageOnly",
    skipSpoilers: true,
    maximumPostAgeHours: 24,
    title: { requiredAny: ["rescue"], blockedAny: ["sale"] },
    smartJudge: { mode: "off", description: "Keep genuine rescue stories." },
  };
  value.limits = {
    ...value.limits,
    maxPerHour: 2,
    maxPerDay: 4,
  };

  const savedResponse = await request(service, "/api/v1/configuration", {
    method: "PUT",
    body: JSON.stringify({ expectedRevision: current.revision, value }),
  });
  assert.equal(savedResponse.status, 200);
  const saved = data(await body<VersionedConfiguration>(savedResponse));

  const bootstrap = data(await body<BootstrapData>(await request(service, "/api/v1/bootstrap")));
  assert.equal(bootstrap.configuration.revision, saved.revision);
  assert.deepEqual(bootstrap.configuration.value.rules, value.rules);
  assert.deepEqual(bootstrap.configuration.value.limits, value.limits);

  const previewResponse = await request(service, "/api/v1/rules/preview", {
    method: "POST",
    body: JSON.stringify({
      rules: bootstrap.configuration.value.rules,
      now: fixedNow.toISOString(),
      candidates: [
        {
          id: "image-only",
          source: "cats",
          title: "Rescue photo",
          createdAt: fixedNow.toISOString(),
          postFormat: "image",
          nsfw: false,
          pinned: false,
          spoiler: false,
          removedOrSpam: false,
          quarantined: false,
          crosspostable: true,
          duplicate: false,
        },
        {
          id: "mixed-rescue",
          source: "dogs",
          title: "Rescue diary",
          createdAt: fixedNow.toISOString(),
          postFormat: "mixed",
          nsfw: false,
          pinned: false,
          spoiler: false,
          removedOrSpam: false,
          quarantined: false,
          crosspostable: true,
          duplicate: false,
        },
        {
          id: "blocked-sale",
          source: "dogs",
          title: "Rescue sale",
          createdAt: fixedNow.toISOString(),
          postFormat: "video",
          nsfw: false,
          pinned: false,
          spoiler: false,
          removedOrSpam: false,
          quarantined: false,
          crosspostable: true,
          duplicate: false,
        },
      ],
    }),
  });
  assert.equal(previewResponse.status, 200);
  const preview = data(await body<RulePreviewResult>(previewResponse));
  assert.deepEqual(preview.decisions.map((decision) => decision.reasonCode), [
    "POST_FORMAT",
    "PASS",
    "BLOCKED_TITLE_MATCH",
  ]);
});

test("commands enforce revisions and command IDs are idempotent", async () => {
  const service = createService();
  const configuration = data(await body<VersionedConfiguration>(await request(service, "/api/v1/configuration")));
  const missingDestinationResponse = await request(service, "/api/v1/commands", {
    method: "POST",
    body: JSON.stringify({
      commandId: "start-none",
      kind: "start",
      expectedConfigurationRevision: configuration.revision,
    }),
  });
  assert.equal(missingDestinationResponse.status, 409);

  const configuredValue = structuredClone(configuration.value);
  configuredValue.destination = "testing_poc";
  const configured = data(await body<VersionedConfiguration>(await request(service, "/api/v1/configuration", {
    method: "PUT",
    body: JSON.stringify({ expectedRevision: configuration.revision, value: configuredValue }),
  })));
  const command = {
    commandId: "start-001",
    kind: "start" as const,
    expectedConfigurationRevision: configured.revision,
  };

  const firstResponse = await request(service, "/api/v1/commands", {
    method: "POST",
    body: JSON.stringify(command),
  });
  assert.equal(firstResponse.status, 202);
  const first = data(await body<CommandRecord>(firstResponse));
  assert.equal(first.state, "succeeded");

  const repeatedResponse = await request(service, "/api/v1/commands", {
    method: "POST",
    body: JSON.stringify(command),
  });
  assert.deepEqual(data(await body<CommandRecord>(repeatedResponse)), first);

  const conflictResponse = await request(service, "/api/v1/commands", {
    method: "POST",
    body: JSON.stringify({ ...command, kind: "stop" }),
  });
  assert.equal(conflictResponse.status, 409);
  const conflict = await body<never>(conflictResponse);
  assert.ok("error" in conflict);
  assert.equal(conflict.error.code, "IDEMPOTENCY_CONFLICT");

  const bootstrap = data(await body<BootstrapData>(await request(service, "/api/v1/bootstrap")));
  assert.equal(bootstrap.status.effectiveState, "running");
  assert.equal(bootstrap.activity[0]?.code, "PREVIEW_STARTED");
});

test("safe check reports zero Reddit work and stop returns the preview relay to stopped", async () => {
  const service = createService();
  const current = data(await body<VersionedConfiguration>(await request(service, "/api/v1/configuration")));
  const value = structuredClone(current.value);
  value.destination = "testing_poc";
  const configured = data(await body<VersionedConfiguration>(await request(service, "/api/v1/configuration", {
    method: "PUT",
    body: JSON.stringify({ expectedRevision: current.revision, value }),
  })));

  const safeCheckResponse = await request(service, "/api/v1/commands", {
    method: "POST",
    body: JSON.stringify({
      commandId: "safe-check-001",
      kind: "safeCheck",
      expectedConfigurationRevision: configured.revision,
    }),
  });
  assert.equal(safeCheckResponse.status, 202);
  const safeCheck = data(await body<CommandRecord>(safeCheckResponse));
  assert.equal(safeCheck.state, "succeeded");
  assert.equal(safeCheck.result?.reasonCode, "SAFE_CHECK_NO_REDDIT");
  assert.deepEqual(safeCheck.result?.counts, {
    fetched: 0,
    eligible: 0,
    attempted: 0,
    forwarded: 0,
    rejected: 0,
    duplicates: 0,
    uncertain: 0,
  });

  await request(service, "/api/v1/commands", {
    method: "POST",
    body: JSON.stringify({
      commandId: "start-002",
      kind: "start",
      expectedConfigurationRevision: configured.revision,
    }),
  });
  const stopResponse = await request(service, "/api/v1/commands", {
    method: "POST",
    body: JSON.stringify({
      commandId: "stop-001",
      kind: "stop",
      expectedConfigurationRevision: configured.revision,
    }),
  });
  assert.equal(stopResponse.status, 202);
  assert.equal(data(await body<CommandRecord>(stopResponse)).state, "succeeded");

  const bootstrap = data(await body<BootstrapData>(await request(service, "/api/v1/bootstrap")));
  assert.equal(bootstrap.status.desiredState, "stopped");
  assert.equal(bootstrap.status.effectiveState, "stopped");
  assert.equal(bootstrap.status.lastRun?.reasonCode, "SAFE_CHECK_NO_REDDIT");
  assert.deepEqual(bootstrap.activity.slice(0, 3).map((event) => event.code), [
    "PREVIEW_STOPPED",
    "PREVIEW_STARTED",
    "SAFE_CHECK_COMPLETE",
  ]);
  assert.ok(bootstrap.activity.slice(0, 3).every((event) => event.simulated));
});

test("community, connection, activity, and attention endpoints stay local", async () => {
  const service = createService();
  const emptySuggestionResponse = await request(service, "/api/v1/communities/suggest?q=");
  assert.equal(emptySuggestionResponse.status, 400);
  const excessiveSuggestionResponse = await request(service, "/api/v1/communities/suggest?q=c&limit=26");
  assert.equal(excessiveSuggestionResponse.status, 400);
  const suggestions = data(await body<Array<{ subreddit: string; provider: string }>>(
    await request(service, "/api/v1/communities/suggest?q=c&limit=3"),
  ));
  assert.ok(suggestions.length > 1 && suggestions.length <= 3);
  assert.equal(suggestions[0]?.subreddit, "cats");
  assert.ok(suggestions.every((suggestion) => suggestion.provider === "localCatalog"));

  const resolvedResponse = await request(service, "/api/v1/communities/resolve", {
    method: "POST",
    body: JSON.stringify({ input: "https://old.reddit.com/r/Cats/comments/example" }),
  });
  const resolved = data(await body<{ subreddit: string; canonical: string; verified: boolean }>(resolvedResponse));
  assert.deepEqual(resolved, { input: "https://old.reddit.com/r/Cats/comments/example", subreddit: "cats", canonical: "r/cats", verified: false });

  const invalidResponse = await request(service, "/api/v1/communities/resolve", {
    method: "POST",
    body: JSON.stringify({ input: "https://example.com/r/cats" }),
  });
  assert.equal(invalidResponse.status, 400);

  const connection = data(await body<{ state: string; authenticated: boolean }>(await request(service, "/api/v1/connection")));
  assert.deepEqual(connection.state, "preview");
  assert.equal(connection.authenticated, false);
  assert.ok(data(await body<unknown[]>(await request(service, "/api/v1/activity"))).length >= 1);
  assert.deepEqual(data(await body<unknown[]>(await request(service, "/api/v1/attention"))), []);
});

test("router returns structured failures for malformed, unsupported, and unknown requests", async () => {
  const service = createService();
  const malformed = await request(service, "/api/v1/configuration", { method: "PUT", body: "{" });
  assert.equal(malformed.status, 400);
  const malformedBody = await body<never>(malformed);
  assert.ok("error" in malformedBody);
  assert.equal(malformedBody.error.code, "VALIDATION_FAILED");

  const wrongMethod = await request(service, "/api/v1/rules/preview");
  assert.equal(wrongMethod.status, 405);
  const wrongVersion = await request(service, "/api/v1/health", {
    headers: { "x-community-relay-api-version": "2.0" },
  });
  assert.equal(wrongVersion.status, 400);
  const notFound = await request(service, "/api/v1/missing");
  assert.equal(notFound.status, 404);
});

test("Devvit HTTP mode activates only when both server-only bindings exist", () => {
  let networkCalls = 0;
  const networkTrap = async (): Promise<Response> => {
    networkCalls += 1;
    throw new Error("network is forbidden in API unit tests");
  };

  assert.equal(createControlPlaneService({}, networkTrap), inMemoryControlPlane);
  assert.equal(
    createControlPlaneService({ DEVVIT_CONTROL_BASE_URL: "https://control.example/external/control/v1" }, networkTrap),
    inMemoryControlPlane,
  );
  assert.equal(
    createControlPlaneService({ DEVVIT_CONTROL_TOKEN: "server-secret" }, networkTrap),
    inMemoryControlPlane,
  );
  assert.ok(
    createControlPlaneService(
      { DEVVIT_CONTROL_BASE_URL: "https://control.example/external/control/v1", DEVVIT_CONTROL_TOKEN: "server-secret" },
      networkTrap,
    ) instanceof DevvitControlPlane,
  );
  assert.throws(
    () => new DevvitControlPlane("https://control.example/api/v1", "server-secret", networkTrap),
    /external\/control\/v1/,
  );
  assert.equal(networkCalls, 0);
});

test("Devvit adapter maps the local API to the declared external endpoint prefix", async () => {
  const requests: Array<{ url: string; authorization: string | null }> = [];
  const networkStub = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    requests.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization"),
    });
    return new Response(JSON.stringify({
      apiVersion: API_VERSION,
      requestId: "devvit-adapter-test",
      data: {},
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const service = new DevvitControlPlane(
    "https://relay-example-external.devvit.net/external/control/v1",
    "devvit_at_server_only",
    networkStub,
  );

  const health = await service.health();
  assert.equal(health.backendMode, "devvit");
  assert.equal(requests.length, 0, "health metadata does not need a Reddit request");

  await service.bootstrap();
  await service.previewRules({ rules: DEFAULT_RULES, candidates: [] });
  assert.deepEqual(requests.map((entry) => entry.url), [
    "https://relay-example-external.devvit.net/external/control/v1/snapshot",
    "https://relay-example-external.devvit.net/external/control/v1/rules-preview",
  ]);
  assert.ok(requests.every((entry) => entry.authorization === "Bearer devvit_at_server_only"));
});
