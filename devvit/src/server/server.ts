import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  context,
  reddit,
  redis,
  settings,
} from '@devvit/web/server';
import type { TaskResponse } from '@devvit/web/server';
import type {
  SettingsValidationRequest,
  SettingsValidationResponse,
  UiResponse,
} from '@devvit/web/shared';
import {
  apiFailure,
  apiSuccess,
  MAX_PREVIEW_CANDIDATES,
  type ActivityEvent,
  type ApiError,
  type CommandKind,
  type CommandRecord,
  type CommandRequest,
  type RulePreviewRequest,
  type SaveConfigurationRequest,
  type VersionedConfiguration,
} from '../../../packages/relay-contract/src/index.ts';
import {
  evaluateCandidates,
  isPreviewCandidate,
  validateConfiguration,
} from '../../../packages/relay-core/src/index.ts';
import {
  ATTENTION_INDEX_KEY,
  LAST_RESULT_KEY,
  isIntegerInRange,
  normalizeSubredditName,
  relaySettingsFromConfiguration,
  runRelayOnce,
  type RelayRunResult,
  type RelaySettings,
} from './relay.ts';
import { inferCandidateFormat } from './post-adapter.ts';
import {
  CONTROL_LAST_SCHEDULED_AT_KEY,
  ControlPlaneError,
  appendActivity,
  assertStartable,
  buildBootstrap,
  buildStatus,
  ensureExpectedRevision,
  incrementSequence,
  mapAttentionRecords,
  readActivity,
  readCommand,
  readDesiredState,
  readSequence,
  readVersionedConfiguration,
  reserveCommand,
  saveVersionedConfiguration,
  toRunSummary,
  writeCommand,
  writeDesiredState,
  DEVVIT_CAPABILITIES,
} from './control.ts';

const LAST_RESULT_TTL_SECONDS = 7 * 24 * 60 * 60;
type ControlRuntime = {
  installationSettings: Readonly<Record<string, unknown>>;
  configuration: VersionedConfiguration;
  desiredState: 'running' | 'stopped';
  relaySettings: RelaySettings;
};

type RelayLog = {
  message: string;
  fields: Readonly<Record<string, unknown>>;
};

export async function onRequest(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const path = new URL(request.url ?? '/', 'http://devvit.local').pathname;
  const requestId = safeRequestId(request.headers['x-request-id']);
  try {
    await route(request, response, path, requestId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('request-error', { path, error: message });
    if (path.startsWith('/external/')) {
      const mapped = error instanceof ControlPlaneError
        ? error
        : new ControlPlaneError({
          code: 'INTERNAL',
          message: 'The Devvit control adapter could not complete the request.',
          retryable: false,
        }, 500);
      writeJson(response, mapped.httpStatus, apiFailure(mapped.apiError, requestId));
      return;
    }
    writeJson(response, 500, { error: message });
  }
}

async function route(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  requestId: ReturnType<typeof crypto.randomUUID>,
): Promise<void> {
  if (path.startsWith('/external/')) {
    // Reddit validates the configured global managed token before invoking an
    // external endpoint. Never accept or compare a second frontend-owned token.
    await routeExternal(request, response, path, requestId);
    return;
  }

  if (request.method !== 'POST') {
    writeJson(response, 404, { error: 'not found' });
    return;
  }

  switch (path) {
    case '/internal/scheduler/poll-sources': {
      await executeScheduledRelay();
      writeJson<TaskResponse>(response, 200, {});
      return;
    }
    case '/internal/menu/run-now': {
      const result = await executeRelay();
      writeJson<UiResponse>(response, 200, {
        showToast: {
          appearance: result.errors.length === 0 ? 'success' : 'neutral',
          text: formatResult(result),
        },
      });
      return;
    }
    case '/internal/menu/status': {
      const runtime = await loadControlRuntime();
      const [previous, attention] = await Promise.all([
        getLastResult(),
        redis.hGetAll(ATTENTION_INDEX_KEY),
      ]);
      const state = runtime.desiredState === 'running' ? 'enabled' : 'disabled';
      const attentionIds = Object.keys(attention);
      const attentionText = attentionIds.length
        ? ` Moderator inspection required for ${attentionIds.length} attempt(s): ${attentionIds.slice(0, 3).join(', ')}.`
        : '';
      const text = previous
        ? `${state}. Last run: ${formatResult(previous)}`
        : `${state}. No relay run has been recorded yet.`;
      writeJson<UiResponse>(response, 200, {
        showToast: { appearance: 'neutral', text: `${text}${attentionText}` },
      });
      return;
    }
    case '/internal/settings/validate-destination': {
      const body = await readJson<SettingsValidationRequest<string>>(request);
      const entered = normalizeSubredditName(body.value ?? '');
      const installed = normalizeSubredditName(context.subredditName);
      const valid = entered.length === 0 || entered === installed;
      writeJson<SettingsValidationResponse>(response, 200, {
        success: valid,
        ...(valid
          ? {}
          : { error: `Enter ${context.subredditName}; this app only writes to its installed community.` }),
      });
      return;
    }
    case '/internal/settings/validate-hourly-cap': {
      await validateNumberSetting(request, response, 1, 12, 'Hourly cap');
      return;
    }
    case '/internal/settings/validate-daily-cap': {
      await validateNumberSetting(request, response, 1, 48, 'Daily cap');
      return;
    }
    default:
      writeJson(response, 404, { error: 'not found' });
  }
}

async function routeExternal(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  requestId: ReturnType<typeof crypto.randomUUID>,
): Promise<void> {
  switch (path) {
    case '/external/control/v1/snapshot': {
      requireReadMethod(request);
      writeJson(response, 200, apiSuccess(await getBootstrap(), requestId));
      return;
    }
    case '/external/control/v1/configuration': {
      if (request.method === 'GET') {
        const runtime = await loadControlRuntime();
        writeJson(response, 200, apiSuccess(runtime.configuration, requestId));
        return;
      }
      requireMethod(request, ['POST', 'PUT']);
      const body = await readJson<SaveConfigurationRequest>(request);
      const installationSettings = await settings.getAll<Record<string, unknown>>();
      const saved = await saveVersionedConfiguration(
        redis,
        installationSettings,
        body,
        context.subredditName,
      );
      await incrementSequence(redis);
      await appendActivity(redis, systemActivity(
        'CONFIGURATION_SAVED',
        'Relay configuration saved.',
        false,
      ));
      writeJson(response, 200, apiSuccess(saved, requestId));
      return;
    }
    case '/external/control/v1/rules-preview': {
      requireMethod(request, ['POST']);
      const body = await readJson<RulePreviewRequest>(request);
      if (!body || !Array.isArray(body.candidates) || body.candidates.length > MAX_PREVIEW_CANDIDATES) {
        throw apiError(
          'VALIDATION_FAILED',
          `Rules preview accepts at most ${MAX_PREVIEW_CANDIDATES} candidates.`,
          false,
          400,
        );
      }
      if (body.now !== undefined && !Number.isFinite(Date.parse(body.now))) {
        throw apiError('VALIDATION_FAILED', 'Preview time must be an ISO timestamp.', false, 400);
      }
      const invalidCandidateIndex = body.candidates.findIndex(
        (candidate) => !isPreviewCandidate(candidate),
      );
      if (invalidCandidateIndex >= 0) {
        throw new ControlPlaneError({
          code: 'VALIDATION_FAILED',
          message: 'Every preview candidate must match the API contract.',
          retryable: false,
          fieldErrors: [{
            path: `candidates.${invalidCandidateIndex}`,
            code: 'INVALID_CANDIDATE',
            message: 'Candidate fields are missing or have invalid types.',
          }],
        }, 400);
      }
      const runtime = await loadControlRuntime();
      let validation: ReturnType<typeof validateConfiguration>;
      try {
        validation = validateConfiguration({
          ...runtime.configuration.value,
          rules: body.rules,
        }, DEVVIT_CAPABILITIES);
      } catch {
        throw apiError('VALIDATION_FAILED', 'The rule payload is malformed.', false, 400);
      }
      if (!validation.ok) {
        throw new ControlPlaneError({
          code: 'VALIDATION_FAILED',
          message: 'One or more rule fields are invalid.',
          retryable: false,
          fieldErrors: validation.errors.filter((error) => error.path.startsWith('rules')),
        }, 400);
      }
      const result = evaluateCandidates(
        validation.value.rules,
        body.candidates,
        body.now ? new Date(body.now) : new Date(),
      );
      writeJson(response, 200, apiSuccess(result, requestId));
      return;
    }
    case '/external/control/v1/commands': {
      requireMethod(request, ['POST']);
      const body = await readJson<CommandRequest>(request);
      const record = await executeCommand(body);
      writeJson(response, 200, apiSuccess(record, requestId));
      return;
    }
    case '/external/control/v1/activity': {
      requireReadMethod(request);
      writeJson(response, 200, apiSuccess(await readActivity(redis), requestId));
      return;
    }
    case '/external/control/v1/attention': {
      requireReadMethod(request);
      const attention = mapAttentionRecords(await redis.hGetAll(ATTENTION_INDEX_KEY));
      writeJson(response, 200, apiSuccess(attention, requestId));
      return;
    }
    default:
      throw apiError('NOT_FOUND', 'The control endpoint was not found.', false, 404);
  }
}

async function getBootstrap() {
  const runtime = await loadControlRuntime();
  const [lastRun, attentionRaw, activity, sequence] = await Promise.all([
    getLastResult(),
    redis.hGetAll(ATTENTION_INDEX_KEY),
    readActivity(redis),
    readSequence(redis),
  ]);
  const attention = mapAttentionRecords(attentionRaw);
  const status = buildStatus(
    runtime.configuration,
    runtime.desiredState,
    lastRun,
    attention,
    sequence,
  );
  return buildBootstrap(
    context.subredditName,
    runtime.configuration,
    status,
    activity,
    attention,
  );
}

async function loadControlRuntime(): Promise<ControlRuntime> {
  const installationSettings = await settings.getAll<Record<string, unknown>>();
  const configuration = await readVersionedConfiguration(redis, installationSettings);
  const desiredState = await readDesiredState(
    redis,
    installationSettings.relayEnabled === true,
  );
  return {
    installationSettings,
    configuration,
    desiredState,
    relaySettings: relaySettingsFromConfiguration(
      configuration.value,
      desiredState === 'running',
    ),
  };
}

async function executeScheduledRelay(): Promise<void> {
  const runtime = await loadControlRuntime();
  if (runtime.desiredState === 'stopped') return;

  const now = new Date();
  const last = Date.parse((await redis.get(CONTROL_LAST_SCHEDULED_AT_KEY)) ?? '');
  if (Number.isFinite(last) &&
      now.getTime() - last < runtime.relaySettings.pollIntervalSeconds * 1000) {
    return;
  }

  await redis.set(CONTROL_LAST_SCHEDULED_AT_KEY, now.toISOString());
  const result = await executeRelay(runtime);
  console.log('scheduled-relay-complete', summarize(result));
}

async function executeRelay(runtime?: ControlRuntime): Promise<RelayRunResult> {
  runtime ??= await loadControlRuntime();
  const logs: RelayLog[] = [];
  const result = await runRelayOnce({
    destination: context.subredditName,
    settings: runtime.relaySettings,
    store: redis,
    fetchNewPosts: async (source, limit) => {
      const posts = await reddit
        .getNewPosts({ subredditName: source, limit, pageSize: limit })
        .get(limit);
      return posts.map((post) => ({
        id: post.id,
        title: post.title,
        subredditName: post.subredditName,
        createdAt: post.createdAt,
        nsfw: post.nsfw,
        stickied: post.stickied,
        removed: post.removed,
        spam: post.spam,
        quarantined: post.quarantined,
        spoiler: post.spoiler,
        // Devvit Post does not expose a crosspostability flag. The native call
        // remains the authority and any ambiguous rejection stays terminal.
        crosspostable: true,
        postFormat: inferCandidateFormat({
          body: post.body,
          url: post.url,
          gallery: post.gallery,
          secureMedia: post.secureMedia,
        }),
        crosspost: (options) => post.crosspost(options),
      }));
    },
    log: (message, fields) => {
      console.log(message, fields ?? {});
      logs.push({ message, fields: fields ?? {} });
    },
  });
  await redis.set(LAST_RESULT_KEY, JSON.stringify(result), {
    expiration: new Date(Date.now() + LAST_RESULT_TTL_SECONDS * 1000),
  });
  await incrementSequence(redis);
  const activities = logs.length
    ? logs.map((log) => activityFromRelayLog(log, result.completedAt))
    : [systemActivity('RELAY_RUN', formatResult(result), false, result.completedAt)];
  for (const event of activities) await appendActivity(redis, event);
  return result;
}

async function executeCommand(request: CommandRequest): Promise<CommandRecord> {
  if (!request || !isCommandKind(request.kind) ||
      typeof request.commandId !== 'string' ||
      typeof request.expectedConfigurationRevision !== 'string') {
    throw apiError('VALIDATION_FAILED', 'The command request is malformed.', false, 400);
  }

  const existing = await readCommand(redis, request.commandId);
  if (existing) {
    const reserved = await reserveCommand(redis, request.commandId, request.kind);
    return reserved.record;
  }

  const runtime = await loadControlRuntime();
  ensureExpectedRevision(request.expectedConfigurationRevision, runtime.configuration);
  if (request.kind === 'start') {
    assertStartable(runtime.configuration.value, context.subredditName);
  }

  const reservation = await reserveCommand(redis, request.commandId, request.kind);
  if (!reservation.created) return reservation.record;

  const running: CommandRecord = { ...reservation.record, state: 'running' };
  await writeCommand(redis, running);
  try {
    let result;
    switch (request.kind) {
      case 'start':
        await writeDesiredState(redis, 'running');
        await appendActivity(redis, systemActivity('RELAY_STARTED', 'Relay start requested.', false));
        break;
      case 'stop':
        await writeDesiredState(redis, 'stopped');
        await appendActivity(redis, systemActivity('RELAY_STOPPED', 'Relay stopped.', false));
        break;
      case 'safeCheck': {
        const now = new Date().toISOString();
        result = {
          runId: `safe-${request.commandId}`,
          outcome: 'completed' as const,
          reasonCode: 'SAFE_CHECK_NO_REDDIT',
          startedAt: now,
          completedAt: now,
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
        await appendActivity(redis, systemActivity(
          'SAFE_CHECK_COMPLETE',
          'Safe check completed without contacting Reddit.',
          true,
        ));
        break;
      }
      case 'runOnce':
        result = toRunSummary(await executeRelay(runtime));
        break;
    }

    const completed: CommandRecord = {
      ...running,
      state: result?.outcome === 'completedWithAttention'
        ? 'succeededWithAttention'
        : 'succeeded',
      completedAt: new Date().toISOString(),
      ...(result ? { result } : {}),
    };
    await writeCommand(redis, completed);
    return completed;
  } catch (error) {
    const mapped = error instanceof ControlPlaneError
      ? error.apiError
      : ({
        code: 'INTERNAL',
        message: 'The command failed inside the Devvit adapter.',
        retryable: false,
      } satisfies ApiError);
    const failed: CommandRecord = {
      ...running,
      state: 'failed',
      completedAt: new Date().toISOString(),
      error: mapped,
    };
    await writeCommand(redis, failed);
    return failed;
  }
}

async function getLastResult(): Promise<RelayRunResult | undefined> {
  const value = await redis.get(LAST_RESULT_KEY);
  if (!value) return undefined;
  try {
    return JSON.parse(value) as RelayRunResult;
  } catch {
    return undefined;
  }
}

async function validateNumberSetting(
  request: IncomingMessage,
  response: ServerResponse,
  minimum: number,
  maximum: number,
  label: string,
): Promise<void> {
  const body = await readJson<SettingsValidationRequest<number>>(request);
  const valid = isIntegerInRange(body.value, minimum, maximum);
  writeJson<SettingsValidationResponse>(response, 200, {
    success: valid,
    ...(valid
      ? {}
      : { error: `${label} must be a whole number from ${minimum} to ${maximum}.` }),
  });
}

function formatResult(result: RelayRunResult): string {
  const baseline = result.baselinedSources.length
    ? ` Baseline created for r/${result.baselinedSources.join(', r/')}; no old posts were forwarded.`
    : '';
  const capped = result.capped ? ' Cap reached.' : '';
  const errors = result.errors.length ? ` ${result.errors.length} error(s).` : '';
  const uncertain = result.uncertain
    ? ` ${result.uncertain} write(s) uncertain; no automatic retry.`
    : '';
  return `${result.status}: ${result.crossposted}/${result.attempted} attempts crossposted; ${result.fetched} fetched.${baseline}${capped}${uncertain}${errors}`;
}

function summarize(result: RelayRunResult): Record<string, unknown> {
  return {
    status: result.status,
    destination: result.destination,
    sources: result.sources,
    baselinedSources: result.baselinedSources,
    fetched: result.fetched,
    attempted: result.attempted,
    crossposted: result.crossposted,
    uncertain: result.uncertain,
    attentionRequired: result.attentionRequired,
    skippedUnsafe: result.skippedUnsafe,
    skippedDuplicate: result.skippedDuplicate,
    capped: result.capped,
    errorCount: result.errors.length,
  };
}

function activityFromRelayLog(log: RelayLog, occurredAt: string): ActivityEvent {
  const source = stringField(log.fields, 'source');
  const sourcePostId = stringField(log.fields, 'sourcePostId');
  const destinationPostId = stringField(log.fields, 'destinationPostId');
  const reasonCode = stringField(log.fields, 'reasonCode');
  const outcome = log.message === 'crosspost-created'
    ? 'forwarded'
    : log.message === 'crosspost-uncertain'
      ? 'attention'
      : log.message === 'post-rejected'
        ? 'rejected'
        : 'system';
  const message = log.message === 'crosspost-created'
    ? 'Native crosspost created.'
    : log.message === 'crosspost-uncertain'
      ? 'Crosspost outcome is uncertain; moderator inspection is required.'
      : log.message === 'post-rejected'
        ? `Post rejected by ${reasonCode ?? 'a survival rule'}.`
        : log.message.replaceAll('-', ' ');
  return {
    id: crypto.randomUUID(),
    occurredAt,
    outcome,
    code: reasonCode ?? log.message.toUpperCase().replaceAll('-', '_'),
    message,
    ...(source ? { source } : {}),
    ...(sourcePostId ? { sourcePostId } : {}),
    ...(destinationPostId ? { destinationPostId } : {}),
    simulated: false,
  };
}

function systemActivity(
  code: string,
  message: string,
  simulated: boolean,
  occurredAt = new Date().toISOString(),
): ActivityEvent {
  return {
    id: crypto.randomUUID(),
    occurredAt,
    outcome: 'system',
    code,
    message,
    simulated,
  };
}

function stringField(
  fields: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  return typeof fields[name] === 'string' ? fields[name] : undefined;
}

function isCommandKind(value: unknown): value is CommandKind {
  return value === 'start' || value === 'stop' || value === 'safeCheck' || value === 'runOnce';
}

function requireReadMethod(request: IncomingMessage): void {
  requireMethod(request, ['GET', 'POST']);
}

function requireMethod(request: IncomingMessage, allowed: readonly string[]): void {
  if (!request.method || !allowed.includes(request.method)) {
    throw apiError('NOT_FOUND', 'This method is not available for the endpoint.', false, 405);
  }
}

function apiError(
  code: ApiError['code'],
  message: string,
  retryable: boolean,
  status: number,
): ControlPlaneError {
  return new ControlPlaneError({ code, message, retryable }, status);
}

function safeRequestId(
  value: string | string[] | undefined,
): ReturnType<typeof crypto.randomUUID> {
  const candidate = Array.isArray(value) ? value[0] : value;
  return candidate &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(candidate)
    ? candidate as ReturnType<typeof crypto.randomUUID>
    : crypto.randomUUID();
}

async function readJson<T>(request: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  request.on('data', (chunk: Uint8Array) => {
    length += chunk.byteLength;
    if (length > 1024 * 1024) request.destroy(new Error('request body too large'));
    else chunks.push(chunk);
  });
  await once(request, 'end');
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) throw apiError('VALIDATION_FAILED', 'A JSON request body is required.', false, 400);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw apiError('VALIDATION_FAILED', 'The request body must be valid JSON.', false, 400);
  }
}

function writeJson<T>(
  response: ServerResponse,
  status: number,
  value: T,
): void {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  response.end(body);
}
