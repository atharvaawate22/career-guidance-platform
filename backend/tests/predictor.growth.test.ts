import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * PERCENTILE_RANK_GROWTH is read once at import, so each case re-imports the
 * constants module with a different environment.
 */
async function growthWith(value: string | undefined): Promise<number> {
  vi.resetModules();
  if (value === undefined) delete process.env.PERCENTILE_RANK_GROWTH;
  else process.env.PERCENTILE_RANK_GROWTH = value;
  const { PERCENTILE_RANK_GROWTH } = await import('../src/config/constants');
  return PERCENTILE_RANK_GROWTH;
}

describe('PERCENTILE_RANK_GROWTH', () => {
  afterEach(() => {
    delete process.env.PERCENTILE_RANK_GROWTH;
  });

  it('defaults to the median growth of the last three years', async () => {
    expect(await growthWith(undefined)).toBe(1.14);
  });

  it('takes the real growth once it is set', async () => {
    expect(await growthWith('1.087')).toBe(1.087);
  });

  it.each(['', 'abc', '0', '-1.2'])('falls back to the default for %j', async (v) => {
    expect(await growthWith(v)).toBe(1.14);
  });
});
