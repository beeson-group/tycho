import { afterEach, describe, expect, it, vi } from 'vitest';

const LOCAL_WORKERS = 4;

async function configWith(ci: string | undefined) {
  vi.resetModules();
  if (ci === undefined) vi.stubEnv('CI', undefined);
  else vi.stubEnv('CI', ci);
  return (await import('../vitest.config')).default;
}

describe('vitest workers', () => {
  afterEach(() => vi.unstubAllEnvs());

  it(`are at most ${LOCAL_WORKERS} on a machine where CI is not set, which keeps a laptop usable while the headless Chromes run`, async () => {
    const workers = (await configWith(undefined)).test?.maxWorkers;
    expect(typeof workers).toBe('number');
    expect(workers).toBeLessThanOrEqual(LOCAL_WORKERS);
  });

  it('are left to vitest when CI is set', async () => {
    expect((await configWith('true')).test?.maxWorkers).toBeUndefined();
  });
});
