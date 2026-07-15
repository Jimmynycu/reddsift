import {
  API_VERSION,
  BEHAVIOR_VERSION,
  COMMAND_ID_PATTERN,
  CONFIG_SCHEMA_VERSION,
  type ActivityEvent,
  type ApiError,
  type AttentionRecord,
  type BackendCapabilities,
  type BootstrapData,
  type CommandKind,
  type CommandRecord,
  type ConnectionStatus,
  type RelayConfiguration,
  type RelayRunSummary,
  type RelayStatus,
  type SaveConfigurationRequest,
  type VersionedConfiguration,
} from '../../../packages/relay-contract/src/index.ts';
import {
  normalizeConfiguration,
  parseSubredditInput,
  validateConfiguration,
} from '../../../packages/relay-core/src/index.ts';
import {
  loadRelaySettings,
  type RelayRunResult,
} from './relay.ts';

export const CONTROL_CONFIGURATION_KEY = 'relay:control:v1:configuration';
export const CONTROL_DESIRED_STATE_KEY = 'relay:control:v1:desired-state';
export const CONTROL_SEQUENCE_KEY = 'relay:control:v1:sequence';
export const CONTROL_ACTIVITY_KEY = 'relay:control:v1:activity';
export const CONTROL_LAST_SCHEDULED_AT_KEY = 'relay:control:v1:last-scheduled-at';

const CONFIGURATION_LOCK_KEY = 'relay:control:v1:configuration-lock';
const COMMAND_PREFIX = 'relay:control:v1:command:';
const COMMAND_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ACTIVITY_TTL_SECONDS = 7 * 24 * 60 * 60;
const MAX_ACTIVITY = 100;

export const DEVVIT_CAPABILITIES: BackendCapabilities = {
  backendMode: 'devvit',
  contractVersion: API_VERSION,
  behaviorVersion: BEHAVIOR_VERSION,
  connectionKind: 'devvitInstallation',
  liveWrites: true,
  sourceMode: 'arbitrary',
  supportedRules: [
    'postFormat',
    'allowNsfw',
    'skipPinned',
    'skipSpoilers',
    'maximumPostAge',
    'titleWords',
  ],
  supportedCommands: ['start', 'stop', 'safeCheck', 'runOnce'],
  limits: {
    maxSources: 25,
    maxPerHour: 12,
    maxPerDay: 48,
    minimumPollIntervalSeconds: 60,
    maximumPollIntervalSeconds: 3600,
    maximumScanLimit: 25,
  },
};

export type ControlStore = {
  get(key: string): Promise<string | undefined>;
  set(
    key: string,
    value: string,
    options?: { nx?: boolean; xx?: boolean; expiration?: Date },
  ): Promise<string>;
  del(...keys: string[]): Promise<void>;
  incrBy(key: string, value: number): Promise<number>;
  hGetAll(key: string): Promise<Record<string, string>>;
  zAdd(key: string, ...members: { member: string; score: number }[]): Promise<number>;
  zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options?: { reverse?: boolean; by: 'score' | 'lex' | 'rank'; limit?: { offset: number; count: number } },
  ): Promise<{ member: string; score: number }[]>;
  zCard(key: string): Promise<number>;
  zRemRangeByRank(key: string, start: number, stop: number): Promise<number>;
  expire(key: string, seconds: number): Promise<void>;
};

export class ControlPlaneError extends Error {
  readonly apiError: ApiError;
  readonly httpStatus: number;

  constructor(
    apiError: ApiError,
    httpStatus: number,
  ) {
    super(apiError.message);
    this.apiError = apiError;
    this.httpStatus = httpStatus;
  }
}

export function configurationFromInstallationSettings(
  raw: Readonly<Record<string, unknown>>,
): RelayConfiguration {
  const legacy = loadRelaySettings(raw);
  const destination = parseSubredditInput(legacy.destinationConfirmation);
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    destination,
    sources: legacy.sources.map((subreddit) => ({ subreddit, enabled: true })),
    rules: structuredClone(legacy.rules),
    limits: {
      maxPerHour: legacy.maxPerHour,
      maxPerDay: legacy.maxPerDay,
      pollIntervalSeconds: legacy.pollIntervalSeconds,
      scanLimitPerSource: legacy.scanLimitPerSource,
    },
  };
}

export async function readVersionedConfiguration(
  store: ControlStore,
  installationSettings: Readonly<Record<string, unknown>>,
): Promise<VersionedConfiguration> {
  const stored = await store.get(CONTROL_CONFIGURATION_KEY);
  if (!stored) {
    const value = configurationFromInstallationSettings(installationSettings);
    return { revision: fallbackRevision(value), value };
  }

  try {
    const parsed = JSON.parse(stored) as VersionedConfiguration;
    if (typeof parsed.revision !== 'string' || !looksLikeConfiguration(parsed.value)) {
      throw new Error('invalid configuration envelope');
    }
    const validation = validateConfiguration(parsed.value, DEVVIT_CAPABILITIES);
    if (!validation.ok) throw new Error('stored configuration is no longer valid');
    return { revision: parsed.revision, value: validation.value };
  } catch (error) {
    throw controlError(
      'BACKEND_UNAVAILABLE',
      `Stored control configuration is invalid: ${safeError(error)}.`,
      false,
      503,
    );
  }
}

export async function saveVersionedConfiguration(
  store: ControlStore,
  installationSettings: Readonly<Record<string, unknown>>,
  request: SaveConfigurationRequest,
  installedDestination: string,
  randomId: () => string = () => crypto.randomUUID(),
): Promise<VersionedConfiguration> {
  if (typeof request?.expectedRevision !== 'string' || !looksLikeConfiguration(request?.value)) {
    throw controlError('VALIDATION_FAILED', 'The configuration request is malformed.', false, 400);
  }

  const lockToken = randomId();
  const acquired = await store.set(CONFIGURATION_LOCK_KEY, lockToken, {
    nx: true,
    expiration: new Date(Date.now() + 5_000),
  });
  if (!acquired) {
    throw controlError('RELAY_BUSY', 'Another configuration save is in progress.', true, 409);
  }

  try {
    const current = await readVersionedConfiguration(store, installationSettings);
    if (request.expectedRevision !== current.revision) {
      throw new ControlPlaneError({
        code: 'REVISION_CONFLICT',
        message: 'The configuration changed after it was loaded. Refresh and try again.',
        retryable: true,
        currentRevision: current.revision,
      }, 409);
    }

    const validation = validateConfiguration(request.value, DEVVIT_CAPABILITIES);
    if (!validation.ok) {
      throw new ControlPlaneError({
        code: 'VALIDATION_FAILED',
        message: 'One or more configuration fields are invalid.',
        retryable: false,
        fieldErrors: validation.errors,
      }, 400);
    }

    const installed = parseSubredditInput(installedDestination);
    if (!installed || (validation.value.destination !== null && validation.value.destination !== installed)) {
      throw new ControlPlaneError({
        code: 'VALIDATION_FAILED',
        message: 'The destination must be the community where this Devvit app is installed.',
        retryable: false,
        fieldErrors: [{
          path: 'destination',
          code: 'DESTINATION_MISMATCH',
          message: `Enter r/${installed ?? installedDestination}.`,
        }],
      }, 400);
    }

    const next: VersionedConfiguration = {
      revision: `config-${randomId()}`,
      value: normalizeConfiguration(validation.value),
    };
    await store.set(CONTROL_CONFIGURATION_KEY, JSON.stringify(next));
    return next;
  } finally {
    if (await store.get(CONFIGURATION_LOCK_KEY) === lockToken) {
      await store.del(CONFIGURATION_LOCK_KEY);
    }
  }
}

export async function readDesiredState(
  store: ControlStore,
  legacyEnabled: boolean,
): Promise<'running' | 'stopped'> {
  const stored = await store.get(CONTROL_DESIRED_STATE_KEY);
  if (stored === 'running' || stored === 'stopped') return stored;
  return legacyEnabled ? 'running' : 'stopped';
}

export async function writeDesiredState(
  store: ControlStore,
  state: 'running' | 'stopped',
): Promise<void> {
  await store.set(CONTROL_DESIRED_STATE_KEY, state);
  await store.incrBy(CONTROL_SEQUENCE_KEY, 1);
}

export async function readSequence(store: ControlStore): Promise<number> {
  const parsed = Number.parseInt((await store.get(CONTROL_SEQUENCE_KEY)) ?? '0', 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export async function incrementSequence(store: ControlStore): Promise<number> {
  return store.incrBy(CONTROL_SEQUENCE_KEY, 1);
}

export function ensureExpectedRevision(
  expected: string,
  current: VersionedConfiguration,
): void {
  if (expected !== current.revision) {
    throw new ControlPlaneError({
      code: 'REVISION_CONFLICT',
      message: 'The configuration changed after this command was prepared.',
      retryable: true,
      currentRevision: current.revision,
    }, 409);
  }
}

export function assertStartable(
  configuration: RelayConfiguration,
  installedDestination: string,
): void {
  const installed = parseSubredditInput(installedDestination);
  if (!installed || configuration.destination !== installed) {
    throw controlError(
      'NOT_CONNECTED',
      'Choose and save the installed destination before starting the relay.',
      false,
      409,
    );
  }
  if (!configuration.sources.some((source) => source.enabled)) {
    throw controlError('VALIDATION_FAILED', 'Enable at least one source community.', false, 400);
  }
}

export async function reserveCommand(
  store: ControlStore,
  commandId: string,
  kind: CommandKind,
  now = new Date(),
): Promise<{ created: boolean; record: CommandRecord }> {
  if (!COMMAND_ID_PATTERN.test(commandId)) {
    throw controlError('VALIDATION_FAILED', 'Command ID must be 8-128 safe characters.', false, 400);
  }

  const existing = await readCommand(store, commandId);
  if (existing) return resolveExistingCommand(existing, kind);

  const record: CommandRecord = {
    commandId,
    kind,
    state: 'accepted',
    submittedAt: now.toISOString(),
  };
  const acquired = await store.set(commandKey(commandId), JSON.stringify(record), {
    nx: true,
    expiration: new Date(now.getTime() + COMMAND_TTL_MS),
  });
  if (acquired) return { created: true, record };

  const raced = await readCommand(store, commandId);
  if (!raced) throw controlError('RELAY_BUSY', 'The command could not be reserved.', true, 409);
  return resolveExistingCommand(raced, kind);
}

export async function readCommand(
  store: ControlStore,
  commandId: string,
): Promise<CommandRecord | undefined> {
  const value = await store.get(commandKey(commandId));
  if (!value) return undefined;
  try {
    return JSON.parse(value) as CommandRecord;
  } catch {
    throw controlError('BACKEND_UNAVAILABLE', 'A stored command record is invalid.', false, 503);
  }
}

export async function writeCommand(
  store: ControlStore,
  record: CommandRecord,
): Promise<void> {
  await store.set(commandKey(record.commandId), JSON.stringify(record), {
    xx: true,
    expiration: new Date(Date.now() + COMMAND_TTL_MS),
  });
}

export async function appendActivity(
  store: ControlStore,
  event: ActivityEvent,
): Promise<void> {
  const score = Number.isFinite(Date.parse(event.occurredAt))
    ? Date.parse(event.occurredAt)
    : Date.now();
  await store.zAdd(CONTROL_ACTIVITY_KEY, { member: JSON.stringify(event), score });
  await store.expire(CONTROL_ACTIVITY_KEY, ACTIVITY_TTL_SECONDS);
  const count = await store.zCard(CONTROL_ACTIVITY_KEY);
  if (count > MAX_ACTIVITY) {
    await store.zRemRangeByRank(CONTROL_ACTIVITY_KEY, 0, count - MAX_ACTIVITY - 1);
  }
}

export async function readActivity(
  store: ControlStore,
  limit = 50,
): Promise<ActivityEvent[]> {
  const safeLimit = Math.max(1, Math.min(MAX_ACTIVITY, Math.trunc(limit)));
  const rows = await store.zRange(CONTROL_ACTIVITY_KEY, 0, safeLimit - 1, {
    by: 'rank',
    reverse: true,
  });
  return rows.flatMap((row) => {
    try {
      return [JSON.parse(row.member) as ActivityEvent];
    } catch {
      return [];
    }
  });
}

export function mapAttentionRecords(
  values: Readonly<Record<string, string>>,
): AttentionRecord[] {
  const records: AttentionRecord[] = [];
  for (const [id, raw] of Object.entries(values)) {
    try {
      const value = JSON.parse(raw) as Record<string, unknown>;
      const state = mapAttentionState(value.state);
      if (!state || typeof value.source !== 'string' ||
          typeof value.sourcePostId !== 'string' ||
          typeof value.destination !== 'string' ||
          typeof value.updatedAt !== 'string') continue;
      records.push({
        id,
        state,
        source: value.source,
        sourcePostId: value.sourcePostId,
        destination: value.destination,
        updatedAt: value.updatedAt,
        ...(typeof value.detail === 'string' ? { detail: value.detail } : {}),
      });
    } catch {
      // A malformed legacy record is omitted, not exposed as trusted API data.
    }
  }
  return records.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function toRunSummary(result: RelayRunResult): RelayRunSummary {
  const skipped = result.status !== 'ok';
  const attention = result.attentionRequired > 0 || result.errors.length > 0;
  return {
    runId: `relay-${result.completedAt}`,
    outcome: skipped ? 'skipped' : attention ? 'completedWithAttention' : 'completed',
    ...(skipped ? { reasonCode: result.status } : {}),
    startedAt: result.startedAt,
    completedAt: result.completedAt,
    baselinedSources: [...result.baselinedSources],
    counts: {
      fetched: result.fetched,
      eligible: result.eligible,
      attempted: result.attempted,
      forwarded: result.crossposted,
      rejected: result.skippedUnsafe,
      duplicates: result.skippedDuplicate,
      uncertain: result.uncertain,
    },
    capped: result.capped,
  };
}

export function buildStatus(
  configuration: VersionedConfiguration,
  desiredState: 'running' | 'stopped',
  lastRun: RelayRunResult | undefined,
  attention: readonly AttentionRecord[],
  sequence: number,
  now = new Date(),
): RelayStatus {
  const effectiveState = desiredState === 'stopped'
    ? 'stopped'
    : attention.length > 0 || lastRun?.errors.length
      ? 'degraded'
      : lastRun?.status === 'destination-mismatch' || lastRun?.status === 'no-sources'
        ? 'blocked'
        : 'running';
  const enabledSources = new Set(
    configuration.value.sources.filter((source) => source.enabled).map((source) => source.subreddit),
  );
  return {
    sequence,
    observedAt: now.toISOString(),
    desiredState,
    effectiveState,
    ...(lastRun && lastRun.status !== 'ok' ? { reasonCode: lastRun.status } : {}),
    ...(lastRun ? { lastRun: toRunSummary(lastRun) } : {}),
    sources: configuration.value.sources.map((source) => ({
      subreddit: source.subreddit,
      state: !source.enabled
        ? 'disabled'
        : lastRun?.baselinedSources.includes(source.subreddit)
          ? 'baselining'
          : enabledSources.has(source.subreddit) && lastRun
            ? 'active'
            : 'unknown',
      ...(lastRun ? { lastCheckedAt: lastRun.completedAt } : {}),
    })),
  };
}

export function buildBootstrap(
  installedDestination: string,
  configuration: VersionedConfiguration,
  status: RelayStatus,
  activity: ActivityEvent[],
  attention: AttentionRecord[],
): BootstrapData {
  const destination = parseSubredditInput(installedDestination);
  const connection: ConnectionStatus = {
    state: attention.length ? 'attention' : 'connected',
    backendMode: 'devvit',
    authenticated: true,
    installationVerified: destination !== null,
    destination,
    message: attention.length
      ? 'Connected. One or more writes require moderator inspection.'
      : 'Connected through a Reddit-managed Devvit installation token.',
  };
  return {
    capabilities: DEVVIT_CAPABILITIES,
    connection,
    configuration,
    status,
    activity,
    attention,
  };
}

function resolveExistingCommand(
  existing: CommandRecord,
  kind: CommandKind,
): { created: false; record: CommandRecord } {
  if (existing.kind !== kind) {
    throw controlError(
      'IDEMPOTENCY_CONFLICT',
      'This command ID was already used for a different command.',
      false,
      409,
    );
  }
  return { created: false, record: existing };
}

function commandKey(commandId: string): string {
  return `${COMMAND_PREFIX}${commandId}`;
}

function mapAttentionState(value: unknown): AttentionRecord['state'] | undefined {
  switch (value) {
    case 'reserved':
    case 'dispatching':
      return 'dispatching';
    case 'uncertain':
      return 'uncertain';
    case 'not-dispatched':
      return 'notDispatched';
    case 'known-success-persistence-error':
      return 'knownSuccessPersistenceError';
    default:
      return undefined;
  }
}

function fallbackRevision(configuration: RelayConfiguration): string {
  const text = JSON.stringify(configuration);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `settings-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function looksLikeConfiguration(value: unknown): value is RelayConfiguration {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<RelayConfiguration>;
  return candidate.schemaVersion === CONFIG_SCHEMA_VERSION &&
    Array.isArray(candidate.sources) &&
    Boolean(candidate.rules && typeof candidate.rules === 'object') &&
    Boolean(candidate.limits && typeof candidate.limits === 'object');
}

function controlError(
  code: ApiError['code'],
  message: string,
  retryable: boolean,
  httpStatus: number,
): ControlPlaneError {
  return new ControlPlaneError({ code, message, retryable }, httpStatus);
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? 'unknown error');
}
