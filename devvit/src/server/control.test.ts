import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CONTROL_CONFIGURATION_KEY,
  ControlPlaneError,
  appendActivity,
  mapAttentionRecords,
  readActivity,
  readVersionedConfiguration,
  reserveCommand,
  saveVersionedConfiguration,
  type ControlStore,
} from './control.ts';
import { inferCandidateFormat } from './post-adapter.ts';

type Entry = { value: string; expiration?: Date };

class FakeControlStore implements ControlStore {
  readonly entries = new Map<string, Entry>();
  readonly hashes = new Map<string, Record<string, string>>();
  readonly sorted = new Map<string, Map<string, number>>();

  async get(key: string): Promise<string | undefined> {
    return this.entries.get(key)?.value;
  }

  async set(
    key: string,
    value: string,
    options?: { nx?: boolean; xx?: boolean; expiration?: Date },
  ): Promise<string> {
    const exists = this.entries.has(key);
    if (options?.nx && exists) return '';
    if (options?.xx && !exists) return '';
    this.entries.set(key, { value, expiration: options?.expiration });
    return 'OK';
  }

  async del(...keys: string[]): Promise<void> {
    keys.forEach((key) => this.entries.delete(key));
  }

  async incrBy(key: string, value: number): Promise<number> {
    const next = Number.parseInt(this.entries.get(key)?.value ?? '0', 10) + value;
    this.entries.set(key, { value: String(next) });
    return next;
  }

  async hGetAll(key: string): Promise<Record<string, string>> {
    return { ...(this.hashes.get(key) ?? {}) };
  }

  async zAdd(key: string, ...members: { member: string; score: number }[]): Promise<number> {
    const values = this.sorted.get(key) ?? new Map<string, number>();
    let added = 0;
    for (const value of members) {
      if (!values.has(value.member)) added += 1;
      values.set(value.member, value.score);
    }
    this.sorted.set(key, values);
    return added;
  }

  async zRange(
    key: string,
    start: number | string,
    stop: number | string,
    options?: { reverse?: boolean; by: 'score' | 'lex' | 'rank' },
  ): Promise<{ member: string; score: number }[]> {
    const values = [...(this.sorted.get(key) ?? [])]
      .map(([member, score]) => ({ member, score }))
      .sort((left, right) => left.score - right.score || left.member.localeCompare(right.member));
    if (options?.reverse) values.reverse();
    return values.slice(Number(start), Number(stop) + 1);
  }

  async zCard(key: string): Promise<number> {
    return this.sorted.get(key)?.size ?? 0;
  }

  async zRemRangeByRank(key: string, start: number, stop: number): Promise<number> {
    const values = this.sorted.get(key);
    if (!values) return 0;
    const ordered = [...values].sort((left, right) => left[1] - right[1]);
    const removed = ordered.slice(start, stop + 1);
    removed.forEach(([member]) => values.delete(member));
    return removed.length;
  }

  async expire(): Promise<void> {}
}

const installationSettings = {
  relayEnabled: false,
  destinationConfirmation: 'r/Testing_POC',
  sourceSubreddits: ['r/Cats', 'DOGS', 'invalid-name'],
  maxCrosspostsPerHour: 2,
  maxCrosspostsPerDay: 4,
};

test('versioned configuration falls back to installation settings then saves by revision', async () => {
  const store = new FakeControlStore();
  const fallback = await readVersionedConfiguration(store, installationSettings);
  assert.match(fallback.revision, /^settings-/);
  assert.equal(fallback.value.destination, 'testing_poc');
  assert.deepEqual(fallback.value.sources.map((source) => source.subreddit), ['cats', 'dogs']);

  const ids = ['lock-token', 'revision-token'];
  const saved = await saveVersionedConfiguration(
    store,
    installationSettings,
    {
      expectedRevision: fallback.revision,
      value: {
        ...fallback.value,
        sources: [
          { subreddit: 'Cats', enabled: true },
          { subreddit: 'r/recipes', enabled: false },
        ],
      },
    },
    'Testing_POC',
    () => ids.shift() ?? 'unexpected',
  );

  assert.equal(saved.revision, 'config-revision-token');
  assert.deepEqual(saved.value.sources, [
    { subreddit: 'cats', enabled: true },
    { subreddit: 'recipes', enabled: false },
  ]);
  assert.equal((await readVersionedConfiguration(store, installationSettings)).revision, saved.revision);
  assert.ok(await store.get(CONTROL_CONFIGURATION_KEY));

  await assert.rejects(
    saveVersionedConfiguration(
      store,
      installationSettings,
      { expectedRevision: fallback.revision, value: saved.value },
      'Testing_POC',
    ),
    (error: unknown) => error instanceof ControlPlaneError &&
      error.apiError.code === 'REVISION_CONFLICT' &&
      error.apiError.currentRevision === saved.revision,
  );
});

test('configuration save rejects a destination outside the installation', async () => {
  const store = new FakeControlStore();
  const fallback = await readVersionedConfiguration(store, installationSettings);
  await assert.rejects(
    saveVersionedConfiguration(
      store,
      installationSettings,
      {
        expectedRevision: fallback.revision,
        value: { ...fallback.value, destination: 'another_place' },
      },
      'Testing_POC',
    ),
    (error: unknown) => error instanceof ControlPlaneError &&
      error.apiError.code === 'VALIDATION_FAILED',
  );
});

test('command IDs are idempotent and cannot be reused for another behavior', async () => {
  const store = new FakeControlStore();
  const first = await reserveCommand(
    store,
    'command-0001',
    'safeCheck',
    new Date('2026-07-14T10:00:00.000Z'),
  );
  const replay = await reserveCommand(store, 'command-0001', 'safeCheck');
  assert.equal(first.created, true);
  assert.equal(replay.created, false);
  assert.deepEqual(replay.record, first.record);

  await assert.rejects(
    reserveCommand(store, 'command-0001', 'start'),
    (error: unknown) => error instanceof ControlPlaneError &&
      error.apiError.code === 'IDEMPOTENCY_CONFLICT',
  );
});

test('activity remains ordered and attention records map to the public contract', async () => {
  const store = new FakeControlStore();
  await appendActivity(store, {
    id: 'one', occurredAt: '2026-07-14T10:00:00.000Z', outcome: 'system',
    code: 'ONE', message: 'one', simulated: false,
  });
  await appendActivity(store, {
    id: 'two', occurredAt: '2026-07-14T10:01:00.000Z', outcome: 'system',
    code: 'TWO', message: 'two', simulated: true,
  });
  assert.deepEqual((await readActivity(store)).map((event) => event.id), ['two', 'one']);

  assert.deepEqual(mapAttentionRecords({
    t3_source: JSON.stringify({
      state: 'not-dispatched',
      source: 'cats',
      sourcePostId: 't3_source',
      destination: 'testing_poc',
      updatedAt: '2026-07-14T10:02:00.000Z',
    }),
    malformed: 'not-json',
  }), [{
    id: 't3_source',
    state: 'notDispatched',
    source: 'cats',
    sourcePostId: 't3_source',
    destination: 'testing_poc',
    updatedAt: '2026-07-14T10:02:00.000Z',
  }]);
});

test('post format inference is conservative for ordinary links and exact for known media', () => {
  assert.equal(inferCandidateFormat({ url: 'https://example.com/article' }), 'link');
  assert.equal(inferCandidateFormat({ body: 'self text', url: 'https://reddit.com/r/cats' }), 'text');
  assert.equal(inferCandidateFormat({ url: 'https://i.redd.it/cat.png' }), 'image');
  assert.equal(inferCandidateFormat({ url: 'https://v.redd.it/clip' }), 'video');
  assert.equal(inferCandidateFormat({ gallery: [{ url: 'one' }], body: 'caption' }), 'mixed');
});
