import { vi } from 'vitest';

import { jsonStringify } from './encoding.js';
import KeyedResourceRegistry from './keyedResourceRegistry.js';

type Key = { orgId: string; queueId: string };

/** Stand-in for a BullMQ Queue/Worker: something with a close() that matters. */
function makeFakeResource() {
  return { close: vi.fn(async () => {}) };
}

function makeRegistry(create = vi.fn(async (_key: Key) => makeFakeResource())) {
  const registry = new KeyedResourceRegistry({
    create,
    keyToString: (key: Key) => jsonStringify(key),
  });
  return { registry, create };
}

describe('KeyedResourceRegistry', () => {
  it('creates a resource once per key and returns the same instance', async () => {
    const { registry, create } = makeRegistry();
    const key = { orgId: 'org', queueId: 'q1' };

    const first = await registry.get(key);
    const second = await registry.get(key);

    expect(first).toBe(second);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('collapses concurrent requests for the same key into one creation', async () => {
    // Without storing the in-flight promise, two simultaneous callers would
    // each build a Worker against the same queue, giving it two consumers.
    const { registry, create } = makeRegistry();
    const key = { orgId: 'org', queueId: 'q1' };

    const [a, b] = await Promise.all([registry.get(key), registry.get(key)]);

    expect(a).toBe(b);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('never evicts, however many keys are registered', async () => {
    // Evicting a Worker closes it and stops its queue's stalled-job checker,
    // so the registry must hold every key it is given, however many there are.
    const { registry } = makeRegistry();

    const resources = await Promise.all(
      Array.from({ length: 200 }, async (_, i) =>
        registry.get({ orgId: 'org', queueId: `q${i}` }),
      ),
    );

    expect(registry.size).toBe(200);
    for (const resource of resources) {
      expect(resource.close).not.toHaveBeenCalled();
    }
  });

  it('keeps a resource indefinitely rather than expiring it', async () => {
    // A Worker must outlive any idle period, or its stalled-job checker stops
    // until the queue is next requested.
    const { registry, create } = makeRegistry();
    const key = { orgId: 'org', queueId: 'q1' };

    vi.useFakeTimers();
    try {
      const first = await registry.get(key);
      vi.advanceTimersByTime(60 * 60 * 1000);
      const second = await registry.get(key);

      expect(second).toBe(first);
      expect(first.close).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('remove() closes the resource and forgets it', async () => {
    const { registry, create } = makeRegistry();
    const key = { orgId: 'org', queueId: 'q1' };

    const resource = await registry.get(key);
    await registry.remove(key);

    expect(resource.close).toHaveBeenCalledTimes(1);
    expect(registry.size).toBe(0);

    // A later request builds a fresh one rather than handing back the closed instance.
    const rebuilt = await registry.get(key);
    expect(rebuilt).not.toBe(resource);
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('remove() is a no-op for an unknown key', async () => {
    const { registry } = makeRegistry();
    await expect(
      registry.remove({ orgId: 'org', queueId: 'never-created' }),
    ).resolves.toBeUndefined();
  });

  it('close() closes every live resource', async () => {
    const { registry } = makeRegistry();
    const a = await registry.get({ orgId: 'org', queueId: 'q1' });
    const b = await registry.get({ orgId: 'org', queueId: 'q2' });

    await registry.close();

    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
    expect(registry.size).toBe(0);
  });

  it('close() attempts every resource even when one fails, then reports', async () => {
    const bad = {
      close: vi.fn(async () => Promise.reject(new Error('nope'))),
    };
    const good = makeFakeResource();
    const create = vi.fn(async (key: Key) =>
      key.queueId === 'bad' ? bad : good,
    );
    const { registry } = makeRegistry(create);

    await registry.get({ orgId: 'org', queueId: 'bad' });
    await registry.get({ orgId: 'org', queueId: 'good' });

    await expect(registry.close()).rejects.toThrow(AggregateError);
    expect(good.close).toHaveBeenCalledTimes(1);
  });

  it('get() rejects after close()', async () => {
    const { registry } = makeRegistry();
    await registry.close();

    await expect(registry.get({ orgId: 'org', queueId: 'q1' })).rejects.toThrow(
      'used after close()',
    );
  });

  it('does not cache a failed creation', async () => {
    let attempt = 0;
    const resource = makeFakeResource();
    const create = vi.fn(async (_key: Key) => {
      attempt += 1;
      if (attempt === 1) throw new Error('transient');
      return resource;
    });
    const { registry } = makeRegistry(create);
    const key = { orgId: 'org', queueId: 'q1' };

    await expect(registry.get(key)).rejects.toThrow('transient');
    await expect(registry.get(key)).resolves.toBe(resource);
    expect(create).toHaveBeenCalledTimes(2);
  });

  describe('snapshot()', () => {
    it('returns [] when empty', () => {
      const { registry } = makeRegistry();
      expect(registry.snapshot()).toEqual([]);
    });

    it('returns original K objects for all registered entries', async () => {
      const { registry } = makeRegistry();
      const k1 = { orgId: 'org-1', queueId: 'q1' };
      const k2 = { orgId: 'org-2', queueId: 'q2' };

      await registry.get(k1);
      await registry.get(k2);

      const keys = registry.snapshot().map(({ key }) => key);
      expect(keys).toEqual([k1, k2]);
      expect(keys[0]).toBe(k1);
      expect(keys[1]).toBe(k2);
    });

    it('includes a key whose creation promise is still in-flight', async () => {
      let resolveCreate:
        ((value: ReturnType<typeof makeFakeResource>) => void) | undefined;
      const create = vi.fn(
        async (_key: Key) =>
          new Promise<ReturnType<typeof makeFakeResource>>((resolve) => {
            resolveCreate = resolve;
          }),
      );
      const { registry } = makeRegistry(create);
      const key = { orgId: 'org-1', queueId: 'q-inflight' };

      const pending = registry.get(key);
      expect(registry.snapshot().map((entry) => entry.key)).toEqual([key]);

      resolveCreate?.(makeFakeResource());
      await pending;
    });

    it('excludes a key after remove(key)', async () => {
      const { registry } = makeRegistry();
      const k1 = { orgId: 'org-1', queueId: 'q1' };
      const k2 = { orgId: 'org-1', queueId: 'q2' };

      await registry.get(k1);
      await registry.get(k2);
      await registry.remove(k1);

      expect(registry.snapshot().map(({ key }) => key)).toEqual([k2]);
    });

    it('returns [] after close()', async () => {
      const { registry } = makeRegistry();
      await registry.get({ orgId: 'org-1', queueId: 'q1' });
      await registry.close();

      expect(registry.snapshot()).toEqual([]);
    });
  });
});
