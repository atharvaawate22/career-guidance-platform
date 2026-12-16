import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const { estimateRankFromPercentileMock, getEligibleCollegesMock } = vi.hoisted(() => ({
  estimateRankFromPercentileMock: vi.fn(),
  getEligibleCollegesMock: vi.fn(),
}));

vi.mock('../src/modules/predictor/predictor.repository', () => ({
  PredictorRepository: class {
    estimateRankFromPercentile = estimateRankFromPercentileMock;
    getEligibleColleges = getEligibleCollegesMock;
  },
}));

let app: typeof import('../src/server').app;

beforeAll(async () => {
  app = (await import('../src/server')).app;
});

describe('POST /api/v1/predict (pre-serialized response)', () => {
  it('sends the same envelope res.json would: JSON content type, success + data', async () => {
    estimateRankFromPercentileMock.mockResolvedValue(10000);
    getEligibleCollegesMock.mockResolvedValue([
      { id: '1', college_code: 'C1', college_name: 'A', branch: 'CE', category: 'OPEN', gender: null,
        college_status: null, cap_round: 1, stage: 'I', cutoff_rank: 12000, cutoff_percentile: 91, year: 2026, tier: 'safe' },
    ]);

    const res = await request(app)
      .post('/api/v1/predict')
      .send({ percentile: 92.1234567, category: 'OPEN', gender: 'Male' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(res.headers.etag).toBeDefined();
    expect(Object.keys(res.body)).toEqual(['success', 'data']);
    expect(res.body.success).toBe(true);
    expect(res.body.data.safe).toHaveLength(1);
    // 10000 on last year's merit list x 1.14 growth.
    expect(res.body.data.meta).toMatchObject({ inputMode: 'percentile', effectiveRank: 11400, inputPercentile: 92.1234567, rankGrowth: 1.14 });
    expect(JSON.stringify(res.body)).toBe(res.text);
  });
});
