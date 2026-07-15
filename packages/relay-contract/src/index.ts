export const API_VERSION = "1.0" as const;
export const CONFIG_SCHEMA_VERSION = 1 as const;
export const BEHAVIOR_VERSION = "relay-rules-1" as const;
export const COMMAND_ID_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
export const MAX_PREVIEW_CANDIDATES = 50;

export type ApiVersion = typeof API_VERSION;
export type PostFormat = "any" | "mediaOnly" | "skipImageOnly";
export type CandidateFormat = "text" | "link" | "image" | "gallery" | "video" | "mixed";
export type BackendMode = "preview" | "devvit";
export type CommandKind = "start" | "stop" | "safeCheck" | "runOnce";

export type SourceConfiguration = {
  subreddit: string;
  enabled: boolean;
};

export type RelayRules = {
  schemaVersion: typeof CONFIG_SCHEMA_VERSION;
  postFormat: PostFormat;
  allowNsfw: boolean;
  skipPinned: boolean;
  skipSpoilers: boolean;
  maximumPostAgeHours: number | null;
  title: {
    requiredAny: string[];
    blockedAny: string[];
  };
  smartJudge: {
    mode: "off";
    description: string;
  };
};

export type RelayLimits = {
  maxPerHour: number;
  maxPerDay: number;
  pollIntervalSeconds: number;
  scanLimitPerSource: number;
};

export type RelayConfiguration = {
  schemaVersion: typeof CONFIG_SCHEMA_VERSION;
  destination: string | null;
  sources: SourceConfiguration[];
  rules: RelayRules;
  limits: RelayLimits;
};

export type VersionedConfiguration = {
  revision: string;
  value: RelayConfiguration;
};

export type CapabilityRule =
  | "postFormat"
  | "allowNsfw"
  | "skipPinned"
  | "skipSpoilers"
  | "maximumPostAge"
  | "titleWords";

export type BackendCapabilities = {
  backendMode: BackendMode;
  contractVersion: ApiVersion;
  behaviorVersion: typeof BEHAVIOR_VERSION;
  connectionKind: "none" | "devvitInstallation";
  liveWrites: boolean;
  sourceMode: "fixed" | "arbitrary";
  allowedSources?: string[];
  supportedRules: CapabilityRule[];
  supportedCommands: CommandKind[];
  limits: {
    maxSources: number;
    maxPerHour: number;
    maxPerDay: number;
    minimumPollIntervalSeconds: number;
    maximumPollIntervalSeconds: number;
    maximumScanLimit: number;
  };
};

export type HealthData = {
  status: "ok";
  backendMode: BackendMode;
  contractVersion: ApiVersion;
  behaviorVersion: typeof BEHAVIOR_VERSION;
};

export type ConnectionStatus = {
  state: "preview" | "notConnected" | "connected" | "attention";
  backendMode: BackendMode;
  authenticated: boolean;
  installationVerified: boolean;
  destination: string | null;
  message: string;
};

export type SourceHealth = {
  subreddit: string;
  state: "active" | "baselining" | "delayed" | "unavailable" | "disabled" | "unknown";
  lastCheckedAt?: string;
  message?: string;
};

export type RelayRunSummary = {
  runId: string;
  outcome: "completed" | "skipped" | "completedWithAttention" | "failed";
  reasonCode?: string;
  startedAt: string;
  completedAt: string;
  baselinedSources: string[];
  counts: {
    fetched: number;
    eligible: number;
    attempted: number;
    forwarded: number;
    rejected: number;
    duplicates: number;
    uncertain: number;
  };
  capped: boolean;
};

export type RelayStatus = {
  sequence: number;
  observedAt: string;
  desiredState: "stopped" | "running";
  effectiveState: "stopped" | "starting" | "running" | "stopping" | "degraded" | "blocked" | "unknown";
  reasonCode?: string;
  lastRun?: RelayRunSummary;
  sources: SourceHealth[];
};

export type ActivityOutcome = "forwarded" | "rejected" | "attention" | "system";

export type ActivityEvent = {
  id: string;
  occurredAt: string;
  outcome: ActivityOutcome;
  code: string;
  message: string;
  source?: string;
  sourcePostId?: string;
  destinationPostId?: string;
  simulated: boolean;
};

export type AttentionRecord = {
  id: string;
  state: "dispatching" | "uncertain" | "notDispatched" | "knownSuccessPersistenceError";
  source: string;
  sourcePostId: string;
  destination: string;
  updatedAt: string;
  detail?: string;
};

export type BootstrapData = {
  capabilities: BackendCapabilities;
  connection: ConnectionStatus;
  configuration: VersionedConfiguration;
  status: RelayStatus;
  activity: ActivityEvent[];
  attention: AttentionRecord[];
};

export type PreviewCandidate = {
  id: string;
  source: string;
  title: string;
  createdAt: string;
  postFormat: CandidateFormat;
  nsfw: boolean;
  pinned: boolean;
  spoiler: boolean;
  removedOrSpam: boolean;
  quarantined: boolean;
  crosspostable: boolean;
  duplicate: boolean;
};

export type RuleDecision = {
  candidateId: string;
  outcome: "pass" | "review" | "reject";
  reasonCode:
    | "PASS"
    | "DUPLICATE"
    | "REMOVED_OR_SPAM"
    | "QUARANTINED"
    | "NATIVE_CROSSPOST_DISABLED"
    | "PINNED"
    | "NSFW_DISABLED"
    | "SPOILER"
    | "TOO_OLD"
    | "POST_FORMAT"
    | "REQUIRED_TITLE_MISS"
    | "BLOCKED_TITLE_MATCH"
    | "INVALID_CANDIDATE";
  explanation: string;
  matchedRules: string[];
};

export type RulePreviewRequest = {
  rules: RelayRules;
  candidates: PreviewCandidate[];
  now?: string;
};

export type RulePreviewResult = {
  behaviorVersion: typeof BEHAVIOR_VERSION;
  decisions: RuleDecision[];
};

export type SaveConfigurationRequest = {
  expectedRevision: string;
  value: RelayConfiguration;
};

export type CommandRequest = {
  commandId: string;
  kind: CommandKind;
  expectedConfigurationRevision: string;
};

export type CommandRecord = {
  commandId: string;
  kind: CommandKind;
  state: "accepted" | "running" | "succeeded" | "succeededWithAttention" | "failed";
  submittedAt: string;
  completedAt?: string;
  result?: RelayRunSummary;
  error?: ApiError;
};

export type CommunitySuggestion = {
  subreddit: string;
  description: string;
  category: string;
  provider: "localCatalog" | "reddit";
  verified: boolean;
};

export type ResolveCommunityResult = {
  input: string;
  subreddit: string;
  canonical: `r/${string}`;
  verified: boolean;
};

export type ApiErrorCode =
  | "VALIDATION_FAILED"
  | "REVISION_CONFLICT"
  | "NOT_CONNECTED"
  | "FORBIDDEN"
  | "CAPABILITY_UNAVAILABLE"
  | "IDEMPOTENCY_CONFLICT"
  | "RELAY_BUSY"
  | "RATE_LIMITED"
  | "VERSION_UNSUPPORTED"
  | "BACKEND_UNAVAILABLE"
  | "NOT_FOUND"
  | "INTERNAL";

export type ApiFieldError = {
  path: string;
  code: string;
  message: string;
};

export type ApiError = {
  code: ApiErrorCode;
  message: string;
  retryable: boolean;
  fieldErrors?: ApiFieldError[];
  currentRevision?: string;
  retryAfterSeconds?: number;
};

export type ApiSuccess<T> = {
  apiVersion: ApiVersion;
  requestId: string;
  data: T;
};

export type ApiFailure = {
  apiVersion: ApiVersion;
  requestId: string;
  error: ApiError;
};

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export const DEFAULT_RULES: RelayRules = {
  schemaVersion: CONFIG_SCHEMA_VERSION,
  postFormat: "any",
  allowNsfw: false,
  skipPinned: true,
  skipSpoilers: false,
  maximumPostAgeHours: null,
  title: { requiredAny: [], blockedAny: [] },
  smartJudge: { mode: "off", description: "" },
};

export const DEFAULT_CONFIGURATION: RelayConfiguration = {
  schemaVersion: CONFIG_SCHEMA_VERSION,
  destination: null,
  sources: [
    { subreddit: "cats", enabled: true },
    { subreddit: "dogs", enabled: true },
  ],
  rules: structuredClone(DEFAULT_RULES),
  limits: {
    maxPerHour: 1,
    maxPerDay: 1,
    pollIntervalSeconds: 60,
    scanLimitPerSource: 25,
  },
};

export const PREVIEW_CAPABILITIES: BackendCapabilities = {
  backendMode: "preview",
  contractVersion: API_VERSION,
  behaviorVersion: BEHAVIOR_VERSION,
  connectionKind: "none",
  liveWrites: false,
  sourceMode: "arbitrary",
  supportedRules: ["postFormat", "allowNsfw", "skipPinned", "skipSpoilers", "maximumPostAge", "titleWords"],
  supportedCommands: ["start", "stop", "safeCheck"],
  limits: {
    maxSources: 25,
    maxPerHour: 12,
    maxPerDay: 48,
    minimumPollIntervalSeconds: 60,
    maximumPollIntervalSeconds: 3600,
    maximumScanLimit: 25,
  },
};

export function apiSuccess<T>(data: T, requestId = crypto.randomUUID()): ApiSuccess<T> {
  return { apiVersion: API_VERSION, requestId, data };
}

export function apiFailure(error: ApiError, requestId = crypto.randomUUID()): ApiFailure {
  return { apiVersion: API_VERSION, requestId, error };
}

export function hasApiError<T>(response: ApiResponse<T>): response is ApiFailure {
  return "error" in response;
}

export function cloneConfiguration(value: RelayConfiguration): RelayConfiguration {
  return structuredClone(value);
}
