import {
  API_VERSION,
  BEHAVIOR_VERSION,
  COMMAND_ID_PATTERN,
  DEFAULT_CONFIGURATION,
  MAX_PREVIEW_CANDIDATES,
  PREVIEW_CAPABILITIES,
  cloneConfiguration,
  type ActivityEvent,
  type AttentionRecord,
  type BackendCapabilities,
  type BootstrapData,
  type CommandRecord,
  type CommandRequest,
  type CommunitySuggestion,
  type ConnectionStatus,
  type HealthData,
  type RelayConfiguration,
  type RelayRunSummary,
  type RelayStatus,
  type ResolveCommunityResult,
  type RulePreviewRequest,
  type RulePreviewResult,
  type SaveConfigurationRequest,
  type VersionedConfiguration,
} from "../../packages/relay-contract/src/index.ts";
import {
  evaluateCandidates,
  isPreviewCandidate,
  parseSubredditInput,
  subredditSearchTerm,
  validateConfiguration,
} from "../../packages/relay-core/src/index.ts";
import {
  ControlPlaneError,
  type ControlPlaneService,
  validationError,
} from "./control-plane.ts";

type Clock = () => Date;
type IdFactory = () => string;

type StoredCommand = {
  fingerprint: string;
  record: CommandRecord;
};

const COMMUNITY_CATALOG: CommunitySuggestion[] = [
  { subreddit: "cats", description: "Cats, cat pictures, and cat life", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "Cooking", description: "Recipes, techniques, and cooking help", category: "Food", provider: "localCatalog", verified: false },
  { subreddit: "CasualConversation", description: "Friendly everyday conversation", category: "Conversation", provider: "localCatalog", verified: false },
  { subreddit: "cars", description: "Cars and automotive discussion", category: "Vehicles", provider: "localCatalog", verified: false },
  { subreddit: "comics", description: "Comics and illustration", category: "Art", provider: "localCatalog", verified: false },
  { subreddit: "CryptoCurrency", description: "Cryptocurrency news and discussion", category: "Finance", provider: "localCatalog", verified: false },
  { subreddit: "college", description: "College life and questions", category: "Education", provider: "localCatalog", verified: false },
  { subreddit: "CampingandHiking", description: "Camping, hiking, and the outdoors", category: "Outdoors", provider: "localCatalog", verified: false },
  { subreddit: "CatAdvice", description: "Questions about caring for cats", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "catpictures", description: "Photos of cats", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "Catswithjobs", description: "Cats taking their jobs seriously", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "catsareliquid", description: "Cats fitting into impossible places", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "crochet", description: "Crochet projects and help", category: "Crafts", provider: "localCatalog", verified: false },
  { subreddit: "CozyPlaces", description: "Warm and comfortable spaces", category: "Homes", provider: "localCatalog", verified: false },
  { subreddit: "Crafts", description: "Handmade projects and ideas", category: "Crafts", provider: "localCatalog", verified: false },
  { subreddit: "dogs", description: "Dogs, dog pictures, and dog life", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "DogAdvice", description: "Questions about caring for dogs", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "recipes", description: "Recipes from home cooks", category: "Food", provider: "localCatalog", verified: false },
  { subreddit: "FoodPorn", description: "Beautiful food photography", category: "Food", provider: "localCatalog", verified: false },
  { subreddit: "AnimalsBeingDerps", description: "Animals being wonderfully strange", category: "Animals", provider: "localCatalog", verified: false },
  { subreddit: "aww", description: "Cute and uplifting animals", category: "Animals", provider: "localCatalog", verified: false },
];

export class InMemoryControlPlane implements ControlPlaneService {
  private readonly clock: Clock;
  private readonly makeId: IdFactory;
  private readonly capabilities: BackendCapabilities;
  private configuration: RelayConfiguration;
  private revisionNumber = 1;
  private statusSequence = 1;
  private desiredState: RelayStatus["desiredState"] = "stopped";
  private effectiveState: RelayStatus["effectiveState"] = "stopped";
  private lastRun: RelayRunSummary | undefined;
  private readonly activities: ActivityEvent[] = [];
  private readonly attention: AttentionRecord[] = [];
  private readonly commands = new Map<string, StoredCommand>();

  constructor(options: { now?: Clock; id?: IdFactory; configuration?: RelayConfiguration } = {}) {
    this.clock = options.now ?? (() => new Date());
    this.makeId = options.id ?? (() => crypto.randomUUID());
    this.capabilities = structuredClone(PREVIEW_CAPABILITIES);
    this.configuration = cloneConfiguration(options.configuration ?? DEFAULT_CONFIGURATION);
    this.addActivity("system", "PREVIEW_READY", "Preview backend is ready. No Reddit requests or writes are enabled.");
  }

  async health(): Promise<HealthData> {
    return {
      status: "ok",
      backendMode: this.capabilities.backendMode,
      contractVersion: API_VERSION,
      behaviorVersion: BEHAVIOR_VERSION,
    };
  }

  async bootstrap(): Promise<BootstrapData> {
    return {
      capabilities: structuredClone(this.capabilities),
      connection: this.connection(),
      configuration: this.versionedConfiguration(),
      status: this.relayStatus(),
      activity: structuredClone(this.activities),
      attention: structuredClone(this.attention),
    };
  }

  async getConfiguration(): Promise<VersionedConfiguration> {
    return this.versionedConfiguration();
  }

  async saveConfiguration(request: SaveConfigurationRequest): Promise<VersionedConfiguration> {
    if (!isRecord(request) || typeof request.expectedRevision !== "string" || !isRecord(request.value)) {
      throw validationError("A configuration value and expected revision are required.");
    }
    this.assertRevision(request.expectedRevision);

    let validated: ReturnType<typeof validateConfiguration>;
    try {
      validated = validateConfiguration(request.value, this.capabilities);
    } catch {
      throw validationError("The configuration payload is malformed.");
    }
    if (!validated.ok) {
      throw validationError("The configuration could not be saved.", validated.errors);
    }

    this.configuration = cloneConfiguration(validated.value);
    this.revisionNumber += 1;
    this.statusSequence += 1;
    this.addActivity("system", "CONFIGURATION_SAVED", "Relay configuration was saved in preview mode.");
    return this.versionedConfiguration();
  }

  async previewRules(request: RulePreviewRequest): Promise<RulePreviewResult> {
    if (!isRecord(request) || !isRecord(request.rules) || !Array.isArray(request.candidates)) {
      throw validationError("Rules and a candidate list are required.");
    }
    if (request.candidates.length > MAX_PREVIEW_CANDIDATES) {
      throw validationError(`Rules preview accepts at most ${MAX_PREVIEW_CANDIDATES} candidates.`, [
        { path: "candidates", code: "OUT_OF_RANGE", message: `Use at most ${MAX_PREVIEW_CANDIDATES} candidates.` },
      ]);
    }
    const invalidCandidateIndex = request.candidates.findIndex((candidate) => !isPreviewCandidate(candidate));
    if (invalidCandidateIndex >= 0) {
      throw validationError("Every preview candidate must match the API contract.", [
        {
          path: `candidates.${invalidCandidateIndex}`,
          code: "INVALID_CANDIDATE",
          message: "Candidate fields are missing or have invalid types.",
        },
      ]);
    }

    let validated: ReturnType<typeof validateConfiguration>;
    try {
      validated = validateConfiguration(
        { ...cloneConfiguration(this.configuration), rules: request.rules },
        this.capabilities,
      );
    } catch {
      throw validationError("The rule payload is malformed.");
    }
    if (!validated.ok) {
      throw validationError("The rules could not be evaluated.", validated.errors);
    }

    const now = request.now === undefined ? this.clock() : new Date(request.now);
    if (!Number.isFinite(now.getTime())) {
      throw validationError("The preview time must be an ISO date.", [
        { path: "now", code: "INVALID_DATE", message: "Enter a valid ISO date." },
      ]);
    }

    return evaluateCandidates(validated.value.rules, request.candidates, now);
  }

  async submitCommand(request: CommandRequest): Promise<CommandRecord> {
    if (
      !isRecord(request) ||
      typeof request.commandId !== "string" ||
      !COMMAND_ID_PATTERN.test(request.commandId) ||
      typeof request.kind !== "string" ||
      typeof request.expectedConfigurationRevision !== "string"
    ) {
      throw validationError("A command ID, command kind, and expected configuration revision are required.");
    }

    const fingerprint = request.kind;
    const existing = this.commands.get(request.commandId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new ControlPlaneError({
          code: "IDEMPOTENCY_CONFLICT",
          message: "This command ID was already used for a different command.",
          retryable: false,
        });
      }
      return structuredClone(existing.record);
    }

    this.assertRevision(request.expectedConfigurationRevision);
    if (!this.capabilities.supportedCommands.includes(request.kind)) {
      throw new ControlPlaneError({
        code: "CAPABILITY_UNAVAILABLE",
        message: `The ${request.kind} command is not supported by the preview backend.`,
        retryable: false,
      });
    }
    if (request.kind === "start" && !this.configuration.destination) {
      throw new ControlPlaneError({
        code: "NOT_CONNECTED",
        message: "Choose and save a destination before starting the relay.",
        retryable: false,
      }, 409);
    }
    if (request.kind === "start" && !this.configuration.sources.some((source) => source.enabled)) {
      throw validationError("Enable at least one source community before starting the relay.");
    }

    const submittedAt = this.isoNow();
    let record: CommandRecord;
    if (request.kind === "safeCheck") {
      const result = this.safeCheck(submittedAt);
      record = {
        commandId: request.commandId,
        kind: request.kind,
        state: "succeeded",
        submittedAt,
        completedAt: result.completedAt,
        result,
      };
      this.addActivity("system", "SAFE_CHECK_COMPLETE", "Safe check completed without contacting Reddit.");
    } else {
      const running = request.kind === "start";
      this.desiredState = running ? "running" : "stopped";
      this.effectiveState = running ? "running" : "stopped";
      this.statusSequence += 1;
      const completedAt = this.isoNow();
      record = {
        commandId: request.commandId,
        kind: request.kind,
        state: "succeeded",
        submittedAt,
        completedAt,
      };
      this.addActivity(
        "system",
        running ? "PREVIEW_STARTED" : "PREVIEW_STOPPED",
        running
          ? "Preview relay started. Live Reddit writes remain disabled."
          : "Preview relay stopped.",
      );
    }

    this.commands.set(request.commandId, { fingerprint, record: structuredClone(record) });
    return structuredClone(record);
  }

  async getActivity(limit = 25): Promise<ActivityEvent[]> {
    return structuredClone(this.activities.slice(0, normalizeLimit(limit, 25)));
  }

  async getAttention(): Promise<AttentionRecord[]> {
    return structuredClone(this.attention);
  }

  async suggestCommunities(query: string, limit = 8): Promise<CommunitySuggestion[]> {
    const term = subredditSearchTerm(typeof query === "string" ? query : "");
    if (!term) return [];
    return structuredClone(
      COMMUNITY_CATALOG.filter((community) =>
        community.subreddit.toLowerCase().startsWith(term.toLowerCase()),
      ).slice(0, normalizeLimit(limit, 8)),
    );
  }

  async resolveCommunity(input: string): Promise<ResolveCommunityResult> {
    if (typeof input !== "string") {
      throw validationError("A Reddit community name or URL is required.");
    }
    const subreddit = parseSubredditInput(input);
    if (!subreddit) {
      throw validationError("Enter a valid Reddit community name or URL.", [
        { path: "input", code: "INVALID_SUBREDDIT", message: "Use a name, r/name, or a reddit.com/r/name URL." },
      ]);
    }
    return { input, subreddit, canonical: `r/${subreddit}`, verified: false };
  }

  async getConnection(): Promise<ConnectionStatus> {
    return this.connection();
  }

  private versionedConfiguration(): VersionedConfiguration {
    return { revision: this.revision(), value: cloneConfiguration(this.configuration) };
  }

  private revision(): string {
    return `preview-${this.revisionNumber}`;
  }

  private assertRevision(expected: string): void {
    if (expected !== this.revision()) {
      throw new ControlPlaneError({
        code: "REVISION_CONFLICT",
        message: "The configuration changed after this screen was loaded.",
        retryable: false,
        currentRevision: this.revision(),
      });
    }
  }

  private connection(): ConnectionStatus {
    return {
      state: "preview",
      backendMode: "preview",
      authenticated: false,
      installationVerified: false,
      destination: this.configuration.destination,
      message: "Preview mode is local and cannot create Reddit posts.",
    };
  }

  private relayStatus(): RelayStatus {
    return {
      sequence: this.statusSequence,
      observedAt: this.isoNow(),
      desiredState: this.desiredState,
      effectiveState: this.effectiveState,
      ...(this.lastRun ? { lastRun: structuredClone(this.lastRun) } : {}),
      sources: this.configuration.sources.map((source) => ({
        subreddit: source.subreddit,
        state: source.enabled ? "active" : "disabled",
        message: source.enabled ? "Ready for simulated checks." : "Disabled in configuration.",
      })),
    };
  }

  private safeCheck(startedAt: string): RelayRunSummary {
    const completedAt = this.isoNow();
    const result: RelayRunSummary = {
      runId: this.makeId(),
      outcome: "completed",
      reasonCode: "SAFE_CHECK_NO_REDDIT",
      startedAt,
      completedAt,
      baselinedSources: [],
      counts: {
        fetched: 0,
        eligible: 0,
        attempted: 0,
        forwarded: 0,
        rejected: 0,
        duplicates: 0,
        uncertain: 0,
      },
      capped: false,
    };
    this.lastRun = structuredClone(result);
    this.statusSequence += 1;
    return result;
  }

  private addActivity(
    outcome: ActivityEvent["outcome"],
    code: string,
    message: string,
  ): void {
    this.activities.unshift({
      id: this.makeId(),
      occurredAt: this.isoNow(),
      outcome,
      code,
      message,
      simulated: true,
    });
    if (this.activities.length > 100) this.activities.length = 100;
  }

  private isoNow(): string {
    return this.clock().toISOString();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLimit(value: number, fallback: number): number {
  return Number.isInteger(value) && value > 0 ? Math.min(value, 100) : fallback;
}

export const inMemoryControlPlane = new InMemoryControlPlane();
