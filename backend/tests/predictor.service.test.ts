import { beforeEach, describe, expect, it, vi } from 'vitest';

const { estimateRankFromPercentileMock, getEligibleCollegesMock } = vi.hoisted(
  () => ({
    estimateRankFromPercentileMock: vi.fn(),
    getEligibleCollegesMock: vi.fn(),
  }),
);

vi.mock('../src/modules/predictor/predictor.repository', () => {
  return {
    PredictorRepository: class {
      estimateRankFromPercentile = estimateRankFromPercentileMock;
      getEligibleColleges = getEligibleCollegesMock;
    },
  };
});

import { PredictorService } from '../src/modules/predictor/predictor.service';

type Tier = 'dream' | 'target' | 'safe';

// `tier` is assigned by the repository's SQL now, so a mocked repository row
// has to carry it — the service only groups by it.
const makeCollege = (id: string, cutoff_rank: number, tier: Tier) => ({
  id,
  college_code: `C${id}`,
  college_name: `College ${id}`,
  branch: 'CE',
  category: 'OPEN',
  gender: null,
  college_status: null,
  level: 'State Level',
  stage: 'I',
  cutoff_rank,
  cutoff_percentile: 90,
  year: 2025,
  tier,
});

describe('predictor.service predictColleges', () => {
  const service = new PredictorService();

  beforeEach(() => {
    vi.clearAllMocks();
    service.clearMemoryCache();
  });

  it('throws when both rank and percentile are missing', async () => {
    await expect(service.predictColleges({})).rejects.toThrow(
      'Either rank or percentile is required',
    );
  });

  it('estimates rank from percentile and returns classified results', async () => {
    estimateRankFromPercentileMock.mockResolvedValueOnce(10000);
    getEligibleCollegesMock.mockResolvedValueOnce([
      {
        id: '1',
        college_code: 'C1',
        college_name: 'College A',
        branch: 'CE',
        category: 'OPEN',
        gender: null,
        college_status: null,
        level: 'State Level',
        stage: 'I',
        cutoff_rank: 13000,
        cutoff_percentile: 93.1,
        year: 2025,
        tier: 'safe',
      },
      {
        id: '2',
        college_code: 'C2',
        college_name: 'College B',
        branch: 'IT',
        category: 'OPEN',
        gender: null,
        college_status: null,
        level: 'State Level',
        stage: 'I',
        cutoff_rank: 10000,
        cutoff_percentile: 94.2,
        year: 2025,
        tier: 'target',
      },
      {
        id: '3',
        college_code: 'C3',
        college_name: 'College C',
        branch: 'AI',
        category: 'OPEN',
        gender: null,
        college_status: null,
        level: 'State Level',
        stage: 'I',
        cutoff_rank: 7000,
        cutoff_percentile: 96.5,
        year: 2025,
        tier: 'dream',
      },
    ]);

    const result = await service.predictColleges({
      percentile: 92.5,
      category: 'OPEN',
    });

    expect(result.meta.inputMode).toBe('percentile');
    // Last year's rank, scaled by the default merit-list growth (1.14).
    expect(result.meta.effectiveRank).toBe(11400);
    expect(result.meta.rankGrowth).toBe(1.14);
    expect(result.safe.length).toBeGreaterThan(0);
    expect(result.target.length).toBeGreaterThan(0);
    expect(result.dream.length).toBeGreaterThan(0);
  });

  it('throws when percentile rank estimation fails', async () => {
    estimateRankFromPercentileMock.mockResolvedValueOnce(null);

    await expect(service.predictColleges({ percentile: 88.2 })).rejects.toThrow(
      'Unable to estimate rank from percentile for the selected year',
    );
  });

  it('rank=1 classifies most colleges as safe', async () => {
    const rank = 1;
    getEligibleCollegesMock.mockResolvedValueOnce([
      makeCollege('1', 40, 'safe'),
      makeCollege('2', 1, 'target'),
    ]);

    const result = await service.predictColleges({ rank });
    expect(result.meta.effectiveRank).toBe(1);
    expect(result.meta.inputMode).toBe('rank');
    expect(result.safe.length).toBeGreaterThan(0);
    expect(result.dream).toHaveLength(0);
  });

  it('rank=200000 classifies most colleges as dream', async () => {
    const rank = 200000;
    getEligibleCollegesMock.mockResolvedValueOnce([
      makeCollege('1', 185000, 'dream'),
      makeCollege('2', rank, 'target'),
    ]);

    const result = await service.predictColleges({ rank });
    expect(result.meta.effectiveRank).toBe(rank);
    expect(result.dream.length).toBeGreaterThan(0);
  });

  it('returns empty results when no colleges match', async () => {
    getEligibleCollegesMock.mockResolvedValueOnce([]);

    const result = await service.predictColleges({ rank: 5000 });
    expect(result.safe).toHaveLength(0);
    expect(result.target).toHaveLength(0);
    expect(result.dream).toHaveLength(0);
  });

  // Classification happens in SQL, so the contract this service owns is the
  // thresholds it derives from the rank and hands to the repository.
  it('derives the tier thresholds from the rank and reports them in meta', async () => {
    getEligibleCollegesMock.mockResolvedValueOnce([]);

    const result = await service.predictColleges({ rank: 10000 });

    expect(getEligibleCollegesMock).toHaveBeenCalledWith(
      expect.objectContaining({
        effective_rank: 10000,
        safe_from: 13500,
        target_from: 9500,
        dream_from: 4000,
      }),
    );
    expect(result.meta).toMatchObject({ safeFrom: 13500, targetFrom: 9500, dreamFrom: 4000 });
  });

  it.each([
    // 6000 * 1.35 = 8100.000000000001 in floating point; a plain ceil gives 8101.
    [6000, 8100, 5700, 2400],
    // Fractional thresholds round up: a closing rank of 1 is below 1.35.
    [1, 2, 1, 1],
    [1001, 1352, 951, 401],
  ])('thresholds for rank %i are exact integers', async (rank, safe, target, dream) => {
    getEligibleCollegesMock.mockResolvedValueOnce([]);

    await service.predictColleges({ rank });

    expect(getEligibleCollegesMock).toHaveBeenCalledWith(
      expect.objectContaining({ safe_from: safe, target_from: target, dream_from: dream }),
    );
  });

  it('keeps every row of each tier and orders them for display', async () => {
    const rows = (tier: Tier, base: number, n: number) =>
      Array.from({ length: n }, (_, i) => makeCollege(`${tier}-${i}`, base + i, tier));
    getEligibleCollegesMock.mockResolvedValueOnce([
      ...rows('dream', 60000, 700),
      ...rows('target', 110000, 500),
      ...rows('safe', 162000, 100),
    ]);

    const result = await service.predictColleges({ rank: 120000 });

    expect([result.safe.length, result.target.length, result.dream.length]).toEqual([100, 500, 700]);
    // Safe: closest to the student first. Dream: most attainable first.
    expect(result.safe[0].cutoff_rank).toBe(162000);
    expect(result.dream[0].cutoff_rank).toBe(60699);
  });

  it('include_tfws=true path passes the flag through to repository', async () => {
    getEligibleCollegesMock.mockResolvedValueOnce([makeCollege('1', 5000, 'target')]);

    await service.predictColleges({ rank: 5000, include_tfws: true });

    expect(getEligibleCollegesMock).toHaveBeenCalledWith(
      expect.objectContaining({ include_tfws: true }),
    );
  });

  it('throws on invalid rank < 1', async () => {
    await expect(service.predictColleges({ rank: 0 })).rejects.toThrow(
      'Rank must be a positive number',
    );
  });

  it('throws on percentile > 100', async () => {
    await expect(service.predictColleges({ percentile: 101 })).rejects.toThrow(
      'Percentile must be between 0 and 100',
    );
  });

  describe('rank-keyed tier cache (lossless, no percentile rounding)', () => {
    const rows = [makeCollege('1', 12000, 'safe'), makeCollege('2', 9000, 'dream')];

    it('a percentile and a rank that land on the same effective rank share one DB query', async () => {
      estimateRankFromPercentileMock.mockResolvedValue(10000);
      getEligibleCollegesMock.mockResolvedValue(rows);

      // 10000 on last year's list x 1.14 growth = rank 11400 this year.
      const byPercentile = await service.predictColleges({ percentile: 92.1234567, category: 'OPEN' });
      const byRank = await service.predictColleges({ rank: 11400, category: 'OPEN' });

      expect(getEligibleCollegesMock).toHaveBeenCalledTimes(1);
      expect(byRank.safe).toEqual(byPercentile.safe);
      expect(byRank.dream).toEqual(byPercentile.dream);
      // Per-request meta is rebuilt, never shared.
      expect(byPercentile.meta.inputMode).toBe('percentile');
      expect(byPercentile.meta.inputPercentile).toBe(92.1234567);
      expect(byRank.meta.inputMode).toBe('rank');
      expect(byRank.meta.inputPercentile).toBeUndefined();
      expect(byRank.meta.rankGrowth).toBeUndefined();
    });

    it('does not round: two percentiles that estimate different ranks query separately', async () => {
      estimateRankFromPercentileMock.mockResolvedValueOnce(10000).mockResolvedValueOnce(10001);
      getEligibleCollegesMock.mockResolvedValue(rows);

      await service.predictColleges({ percentile: 92.12, category: 'OPEN' });
      await service.predictColleges({ percentile: 92.1201, category: 'OPEN' });

      expect(getEligibleCollegesMock).toHaveBeenCalledTimes(2);
    });

    it('fields the query ignores do not split the key, filters that matter do', async () => {
      getEligibleCollegesMock.mockResolvedValue(rows);

      await service.predictColleges({ rank: 5000, category: 'OPEN' });
      await service.predictColleges({ rank: 5000, category: 'OPEN', homeUniversity: 'Pune', stage: 'I' });
      expect(getEligibleCollegesMock).toHaveBeenCalledTimes(1);

      await service.predictColleges({ rank: 5000, category: 'SC' });
      expect(getEligibleCollegesMock).toHaveBeenCalledTimes(2);
    });

    it('JSON output equals JSON.stringify of the response object, meta last', async () => {
      estimateRankFromPercentileMock.mockResolvedValue(10000);
      getEligibleCollegesMock.mockResolvedValue(rows);

      for (const req of [
        { percentile: 92.1234567, category: 'OPEN' },
        { rank: 10000, category: 'OPEN' },
      ]) {
        const json = await service.predictCollegesJson(req);
        const obj = JSON.parse(json);
        expect(Object.keys(obj)).toEqual(['safe', 'target', 'dream', 'meta']);
        expect(JSON.stringify(obj)).toBe(json);
      }
    });

    it('a cache hit returns the same bytes as the miss that filled it', async () => {
      getEligibleCollegesMock.mockResolvedValue(rows);
      const miss = await service.predictCollegesJson({ rank: 4242, category: 'OPEN' });
      const hit = await service.predictCollegesJson({ rank: 4242, category: 'OPEN' });
      expect(hit).toBe(miss);
      expect(getEligibleCollegesMock).toHaveBeenCalledTimes(1);
    });

    it('coalesces concurrent identical cold requests into one DB query', async () => {
      let release!: (v: unknown) => void;
      getEligibleCollegesMock.mockImplementation(() => new Promise((r) => (release = r)));

      const pending = Array.from({ length: 8 }, () =>
        service.predictColleges({ rank: 7777, category: 'OPEN' }),
      );
      await vi.waitFor(() => expect(getEligibleCollegesMock).toHaveBeenCalledTimes(1));
      release(rows);
      const results = await Promise.all(pending);

      expect(getEligibleCollegesMock).toHaveBeenCalledTimes(1);
      expect(new Set(results.map((r) => JSON.stringify(r))).size).toBe(1);
    });
  });
});
