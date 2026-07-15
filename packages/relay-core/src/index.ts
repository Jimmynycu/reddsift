import {
  BEHAVIOR_VERSION,
  CONFIG_SCHEMA_VERSION,
  type ApiFieldError,
  type BackendCapabilities,
  type PreviewCandidate,
  type RelayConfiguration,
  type RelayRules,
  type RuleDecision,
  type RulePreviewResult,
} from "../../relay-contract/src/index.ts";

const SUBREDDIT_PATTERN = /^[A-Za-z0-9_]{3,21}$/;

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: ApiFieldError[] };

export function parseSubredditInput(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;

  const looksLikeRedditUrl = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*reddit\.com\//i.test(value);
  if (looksLikeRedditUrl) {
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
      const hostname = url.hostname.toLowerCase();
      if (hostname !== "reddit.com" && !hostname.endsWith(".reddit.com")) return null;
      const parts = url.pathname.split("/").filter(Boolean);
      const rIndex = parts.findIndex((part) => part.toLowerCase() === "r");
      const candidate = rIndex >= 0 ? parts[rIndex + 1] : undefined;
      return candidate && SUBREDDIT_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  if (/^https?:\/\//i.test(value)) return null;
  const candidate = value.replace(/^\/?r\//i, "").replace(/\/+$/, "");
  return SUBREDDIT_PATTERN.test(candidate) ? candidate.toLowerCase() : null;
}

export function subredditSearchTerm(raw: string): string {
  return (
    parseSubredditInput(raw) ??
    raw
      .trim()
      .replace(/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*reddit\.com\/r\//i, "")
      .replace(/^\/?r\//i, "")
      .split(/[/?#]/, 1)[0]
      ?.toLowerCase() ?? ""
  );
}

export function normalizeWords(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim().toLowerCase()).filter(Boolean))];
}

export function normalizeConfiguration(configuration: RelayConfiguration): RelayConfiguration {
  const destination = configuration.destination ? parseSubredditInput(configuration.destination) : null;
  const sources = new Map<string, boolean>();
  for (const source of configuration.sources) {
    const subreddit = parseSubredditInput(source.subreddit);
    if (subreddit) sources.set(subreddit, source.enabled);
  }
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    destination,
    sources: [...sources].map(([subreddit, enabled]) => ({ subreddit, enabled })),
    rules: {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      postFormat: configuration.rules.postFormat,
      allowNsfw: configuration.rules.allowNsfw,
      skipPinned: configuration.rules.skipPinned,
      skipSpoilers: configuration.rules.skipSpoilers,
      maximumPostAgeHours: configuration.rules.maximumPostAgeHours,
      title: {
        requiredAny: normalizeWords(configuration.rules.title.requiredAny),
        blockedAny: normalizeWords(configuration.rules.title.blockedAny),
      },
      smartJudge: {
        mode: "off",
        description: configuration.rules.smartJudge.description.replace(/\r\n?/g, "\n").trim(),
      },
    },
    limits: { ...configuration.limits },
  };
}

export function validateConfiguration(
  input: RelayConfiguration,
  capabilities: BackendCapabilities,
): ValidationResult<RelayConfiguration> {
  const value = normalizeConfiguration(input);
  const errors: ApiFieldError[] = [];

  if (input.schemaVersion !== CONFIG_SCHEMA_VERSION || input.rules.schemaVersion !== CONFIG_SCHEMA_VERSION) {
    errors.push(field("schemaVersion", "VERSION_UNSUPPORTED", "Configuration schema version 1 is required."));
  }
  if (input.destination && !parseSubredditInput(input.destination)) {
    errors.push(field("destination", "INVALID_SUBREDDIT", "Enter a valid destination community."));
  }
  if (value.sources.length < 1 || value.sources.length > capabilities.limits.maxSources) {
    errors.push(field("sources", "SOURCE_COUNT", `Choose between 1 and ${capabilities.limits.maxSources} source communities.`));
  }
  if (input.sources.some((source) => !parseSubredditInput(source.subreddit))) {
    errors.push(field("sources", "INVALID_SUBREDDIT", "Every source must be a valid Reddit community name or URL."));
  }
  if (value.destination && value.sources.some((source) => source.subreddit === value.destination)) {
    errors.push(field("sources", "DESTINATION_IS_SOURCE", "The destination cannot also be a source."));
  }
  if (capabilities.sourceMode === "fixed") {
    const allowed = new Set(capabilities.allowedSources ?? []);
    if (value.sources.some((source) => !allowed.has(source.subreddit))) {
      errors.push(field("sources", "CAPABILITY_UNAVAILABLE", "This backend does not support one or more selected communities."));
    }
  }

  validateRules(value.rules, capabilities, errors);
  integerRange(value.limits.maxPerHour, 1, capabilities.limits.maxPerHour, "limits.maxPerHour", errors);
  integerRange(value.limits.maxPerDay, 1, capabilities.limits.maxPerDay, "limits.maxPerDay", errors);
  integerRange(
    value.limits.pollIntervalSeconds,
    capabilities.limits.minimumPollIntervalSeconds,
    capabilities.limits.maximumPollIntervalSeconds,
    "limits.pollIntervalSeconds",
    errors,
  );
  integerRange(value.limits.scanLimitPerSource, 1, capabilities.limits.maximumScanLimit, "limits.scanLimitPerSource", errors);
  if (value.limits.maxPerDay < value.limits.maxPerHour) {
    errors.push(field("limits.maxPerDay", "DAILY_BELOW_HOURLY", "The daily cap cannot be lower than the hourly cap."));
  }

  return errors.length ? { ok: false, errors } : { ok: true, value };
}

function validateRules(rules: RelayRules, capabilities: BackendCapabilities, errors: ApiFieldError[]): void {
  if (!(["any", "mediaOnly", "skipImageOnly"] as const).includes(rules.postFormat)) {
    errors.push(field("rules.postFormat", "INVALID_VALUE", "Choose a supported post format."));
  }
  if (rules.maximumPostAgeHours !== null) {
    integerRange(rules.maximumPostAgeHours, 1, 48, "rules.maximumPostAgeHours", errors);
  }
  const required = normalizeWords(rules.title.requiredAny);
  const blocked = normalizeWords(rules.title.blockedAny);
  const overlap = required.filter((word) => blocked.includes(word));
  if (overlap.length) {
    errors.push(field("rules.title", "WORD_CONFLICT", `Remove words present in both lists: ${overlap.join(", ")}.`));
  }
  if (rules.smartJudge.mode !== "off") {
    errors.push(field("rules.smartJudge.mode", "CAPABILITY_UNAVAILABLE", "Smart judging is not enabled in contract v1."));
  }
  if (rules.smartJudge.description.length > 2000) {
    errors.push(field("rules.smartJudge.description", "TOO_LONG", "The smart-filter description must be 2,000 characters or fewer."));
  }

  const needed = new Set<string>();
  if (rules.postFormat !== "any") needed.add("postFormat");
  if (rules.allowNsfw) needed.add("allowNsfw");
  if (!rules.skipPinned) needed.add("skipPinned");
  if (rules.skipSpoilers) needed.add("skipSpoilers");
  if (rules.maximumPostAgeHours !== null) needed.add("maximumPostAge");
  if (required.length || blocked.length) needed.add("titleWords");
  for (const capability of needed) {
    if (!capabilities.supportedRules.includes(capability as never)) {
      errors.push(field(`rules.${capability}`, "CAPABILITY_UNAVAILABLE", `The active backend does not support ${capability}.`));
    }
  }
}

export function evaluateCandidate(
  rules: RelayRules,
  candidate: PreviewCandidate,
  now = new Date(),
): RuleDecision {
  if (!candidate.id || !parseSubredditInput(candidate.source) || !candidate.title || !Number.isFinite(Date.parse(candidate.createdAt))) {
    return reject(candidate.id, "INVALID_CANDIDATE", "Candidate data is incomplete or invalid.", ["mandatory.validCandidate"]);
  }
  if (candidate.duplicate) return reject(candidate.id, "DUPLICATE", "Already seen or forwarded.", ["mandatory.duplicate"]);
  if (candidate.removedOrSpam) return reject(candidate.id, "REMOVED_OR_SPAM", "Removed, deleted, or spam posts cannot be forwarded.", ["mandatory.removedOrSpam"]);
  if (candidate.quarantined) return reject(candidate.id, "QUARANTINED", "Quarantined posts cannot be forwarded.", ["mandatory.quarantined"]);
  if (!candidate.crosspostable) return reject(candidate.id, "NATIVE_CROSSPOST_DISABLED", "Reddit does not allow a native crosspost.", ["mandatory.crosspostable"]);
  if (rules.skipPinned && candidate.pinned) return reject(candidate.id, "PINNED", "Pinned posts are skipped.", ["rules.skipPinned"]);
  if (!rules.allowNsfw && candidate.nsfw) return reject(candidate.id, "NSFW_DISABLED", "Adult posts are blocked.", ["rules.allowNsfw"]);
  if (rules.skipSpoilers && candidate.spoiler) return reject(candidate.id, "SPOILER", "Spoiler posts are skipped.", ["rules.skipSpoilers"]);
  if (rules.maximumPostAgeHours !== null) {
    const ageMs = now.getTime() - Date.parse(candidate.createdAt);
    if (ageMs > rules.maximumPostAgeHours * 60 * 60 * 1000) {
      return reject(candidate.id, "TOO_OLD", `Older than ${rules.maximumPostAgeHours} hours.`, ["rules.maximumPostAgeHours"]);
    }
  }

  const hasMedia = ["image", "gallery", "video", "mixed"].includes(candidate.postFormat);
  const imageOnly = candidate.postFormat === "image" || candidate.postFormat === "gallery";
  if (rules.postFormat === "mediaOnly" && !hasMedia) {
    return reject(candidate.id, "POST_FORMAT", "This post has no photo or video.", ["rules.postFormat.mediaOnly"]);
  }
  if (rules.postFormat === "skipImageOnly" && imageOnly) {
    return reject(candidate.id, "POST_FORMAT", "Photo-only posts are skipped.", ["rules.postFormat.skipImageOnly"]);
  }

  const title = candidate.title.toLowerCase();
  const required = normalizeWords(rules.title.requiredAny);
  const blocked = normalizeWords(rules.title.blockedAny);
  if (required.length && !required.some((word) => title.includes(word))) {
    return reject(candidate.id, "REQUIRED_TITLE_MISS", "Does not contain a required title word.", ["rules.title.requiredAny"]);
  }
  if (blocked.some((word) => title.includes(word))) {
    return reject(candidate.id, "BLOCKED_TITLE_MATCH", "Contains a blocked title word.", ["rules.title.blockedAny"]);
  }

  return {
    candidateId: candidate.id,
    outcome: "pass",
    reasonCode: "PASS",
    explanation: "Survives every active rule.",
    matchedRules: ["mandatory.safe", "rules.active"],
  };
}

export function isPreviewCandidate(value: unknown): value is PreviewCandidate {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const format = candidate.postFormat;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.source === "string" &&
    typeof candidate.title === "string" &&
    typeof candidate.createdAt === "string" &&
    (format === "text" ||
      format === "link" ||
      format === "image" ||
      format === "gallery" ||
      format === "video" ||
      format === "mixed") &&
    typeof candidate.nsfw === "boolean" &&
    typeof candidate.pinned === "boolean" &&
    typeof candidate.spoiler === "boolean" &&
    typeof candidate.removedOrSpam === "boolean" &&
    typeof candidate.quarantined === "boolean" &&
    typeof candidate.crosspostable === "boolean" &&
    typeof candidate.duplicate === "boolean"
  );
}

export function evaluateCandidates(
  rules: RelayRules,
  candidates: readonly PreviewCandidate[],
  now = new Date(),
): RulePreviewResult {
  return {
    behaviorVersion: BEHAVIOR_VERSION,
    decisions: candidates.map((candidate) => evaluateCandidate(rules, candidate, now)),
  };
}

function reject(
  candidateId: string,
  reasonCode: Exclude<RuleDecision["reasonCode"], "PASS">,
  explanation: string,
  matchedRules: string[],
): RuleDecision {
  return { candidateId, outcome: "reject", reasonCode, explanation, matchedRules };
}

function integerRange(value: number, minimum: number, maximum: number, path: string, errors: ApiFieldError[]): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    errors.push(field(path, "OUT_OF_RANGE", `Must be a whole number from ${minimum} to ${maximum}.`));
  }
}

function field(path: string, code: string, message: string): ApiFieldError {
  return { path, code, message };
}
