import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEFAULT_CONFIGURATION,
  DEFAULT_RULES,
  PREVIEW_CAPABILITIES,
  type PreviewCandidate,
} from "../../relay-contract/src/index.ts";
import {
  evaluateCandidate,
  isPreviewCandidate,
  parseSubredditInput,
  subredditSearchTerm,
  validateConfiguration,
} from "../src/index.ts";

const now = new Date("2026-07-14T12:00:00.000Z");
const base: PreviewCandidate = {
  id: "t3_example",
  source: "cats",
  title: "A rescued cat finds a home",
  createdAt: "2026-07-14T11:00:00.000Z",
  postFormat: "text",
  nsfw: false,
  pinned: false,
  spoiler: false,
  removedOrSpam: false,
  quarantined: false,
  crosspostable: true,
  duplicate: false,
};

test("normalizes names, r/name values, and Reddit URLs", () => {
  assert.equal(parseSubredditInput("cats"), "cats");
  assert.equal(parseSubredditInput("r/Cats"), "cats");
  assert.equal(parseSubredditInput("https://www.reddit.com/r/Cats/comments/abc?x=1"), "cats");
  assert.equal(parseSubredditInput("https://example.com/r/cats"), null);
  assert.equal(subredditSearchTerm("https://www.reddit.com/r/c"), "c");
});

test("validates preview candidate transport fields before evaluation", () => {
  assert.equal(isPreviewCandidate(base), true);
  assert.equal(isPreviewCandidate(null), false);
  assert.equal(isPreviewCandidate({ ...base, postFormat: "audio" }), false);
  assert.equal(isPreviewCandidate({ ...base, duplicate: "no" }), false);
});

test("configuration validation is revision-independent and capability-aware", () => {
  const valid = validateConfiguration(structuredClone(DEFAULT_CONFIGURATION), PREVIEW_CAPABILITIES);
  assert.equal(valid.ok, true);

  const invalid = structuredClone(DEFAULT_CONFIGURATION);
  invalid.destination = "cats";
  invalid.limits.maxPerDay = 0;
  const result = validateConfiguration(invalid, PREVIEW_CAPABILITIES);
  assert.equal(result.ok, false);
  if (!result.ok) assert.deepEqual(result.errors.map((error) => error.code), ["DESTINATION_IS_SOURCE", "OUT_OF_RANGE", "DAILY_BELOW_HOURLY"]);
});

test("mandatory safety rules fail closed before configurable rules", () => {
  assert.equal(evaluateCandidate(DEFAULT_RULES, { ...base, duplicate: true }, now).reasonCode, "DUPLICATE");
  assert.equal(evaluateCandidate(DEFAULT_RULES, { ...base, removedOrSpam: true }, now).reasonCode, "REMOVED_OR_SPAM");
  assert.equal(evaluateCandidate(DEFAULT_RULES, { ...base, quarantined: true }, now).reasonCode, "QUARANTINED");
  assert.equal(evaluateCandidate(DEFAULT_RULES, { ...base, crosspostable: false }, now).reasonCode, "NATIVE_CROSSPOST_DISABLED");
});

test("post formats are mutually exclusive and use the canonical evaluator", () => {
  const mediaRules = { ...structuredClone(DEFAULT_RULES), postFormat: "mediaOnly" as const };
  const skipImageRules = { ...structuredClone(DEFAULT_RULES), postFormat: "skipImageOnly" as const };
  assert.equal(evaluateCandidate(mediaRules, base, now).reasonCode, "POST_FORMAT");
  assert.equal(evaluateCandidate(mediaRules, { ...base, postFormat: "video" }, now).reasonCode, "PASS");
  assert.equal(evaluateCandidate(skipImageRules, { ...base, postFormat: "gallery" }, now).reasonCode, "POST_FORMAT");
  assert.equal(evaluateCandidate(skipImageRules, { ...base, postFormat: "mixed" }, now).reasonCode, "PASS");
});

test("age and title rules return deterministic explanations", () => {
  const rules = structuredClone(DEFAULT_RULES);
  rules.maximumPostAgeHours = 2;
  rules.title.requiredAny = ["rescue"];
  rules.title.blockedAny = ["sale"];
  assert.equal(evaluateCandidate(rules, { ...base, createdAt: "2026-07-14T08:00:00.000Z" }, now).reasonCode, "TOO_OLD");
  assert.equal(evaluateCandidate(rules, { ...base, title: "A cat finds a home" }, now).reasonCode, "REQUIRED_TITLE_MISS");
  assert.equal(evaluateCandidate(rules, { ...base, title: "Rescue cat sale" }, now).reasonCode, "BLOCKED_TITLE_MATCH");
  assert.equal(evaluateCandidate(rules, base, now).reasonCode, "PASS");
});

test("canonical evaluator satisfies every shared golden fixture", () => {
  const fixture = JSON.parse(readFileSync(new URL("../../../contracts/fixtures/rule-decisions.v1.json", import.meta.url), "utf8")) as {
    now: string;
    baseRules: typeof DEFAULT_RULES;
    baseCandidate: PreviewCandidate;
    cases: Array<{
      name: string;
      rulesPatch: Partial<typeof DEFAULT_RULES>;
      candidatePatch: Partial<PreviewCandidate>;
      expected: { outcome: string; reasonCode: string };
    }>;
  };
  for (const entry of fixture.cases) {
    const rules = {
      ...structuredClone(fixture.baseRules),
      ...entry.rulesPatch,
      title: entry.rulesPatch.title ?? structuredClone(fixture.baseRules.title),
    };
    const decision = evaluateCandidate(
      rules,
      { ...fixture.baseCandidate, ...entry.candidatePatch },
      new Date(fixture.now),
    );
    assert.equal(decision.outcome, entry.expected.outcome, entry.name);
    assert.equal(decision.reasonCode, entry.expected.reasonCode, entry.name);
  }
});
