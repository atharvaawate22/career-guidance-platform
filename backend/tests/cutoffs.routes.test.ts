import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';

const { getCutoffsMock, getCollegeCutoffsMock } = vi.hoisted(() => ({
  getCutoffsMock: vi.fn(),
  getCollegeCutoffsMock: vi.fn(),
}));

vi.mock('../src/modules/cutoffs/cutoffs.repository', () => ({
  CutoffsRepository: class {
    getCutoffs = getCutoffsMock;
    getCollegeCutoffs = getCollegeCutoffsMock;
  },
}));

const row = {
  id: '101',
  year: 2026,
  college_code: '6006',
  college_name: 'College of Engineering, Pune',
  college_status: 'Government',
  branch: 'Computer Engineering',
  cap_round: 1,
  allotment_pool: 'STATE',
  category_code: 'GOPENS',
  category: 'OPEN',
  cutoff_rank: 123,
  percentile: '99.9876543',
};

let app: typeof import('../src/server').app;

beforeAll(async () => {
  const server = await import('../src/server');
  app = server.app;
});

describe('GET /api/v1/cutoffs (serialized response cache)', () => {
  it('sends the same JSON res.json would, then serves repeats from memory', async () => {
    getCutoffsMock.mockResolvedValue({ rows: [row], total: 1 });
    const path = '/api/v1/cutoffs?category=OPEN&branch=Computer%20Engineering';

    const first = await request(app).get(path);
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(first.headers['x-cache']).toBe('MISS');
    expect(first.headers['x-cache-source']).toBe('origin');
    expect(first.text).toBe(JSON.stringify({ success: true, data: [row], total: 1 }));

    const second = await request(app).get(path);
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.headers['x-cache-source']).toBe('memory');
    expect(second.text).toBe(first.text);
    expect(getCutoffsMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the shared-cache Cache-Control header and a working ETag / 304', async () => {
    getCutoffsMock.mockResolvedValue({ rows: [row], total: 1 });
    const path = '/api/v1/cutoffs?category=SC';
    const res = await request(app).get(path);
    expect(res.headers['cache-control']).toBe(
      'public, max-age=300, s-maxage=21600, stale-while-revalidate=86400',
    );
    expect(res.headers.etag).toMatch(/^W\/"/);

    const conditional = await request(app).get(path).set('If-None-Match', res.headers.etag);
    expect(conditional.status).toBe(304);
  });

  it('produces the same ETag Express would have generated for that body', async () => {
    getCutoffsMock.mockResolvedValue({ rows: [row], total: 1 });
    const res = await request(app).get('/api/v1/cutoffs?category=EWS');
    const expected = (app.get('etag fn') as (b: string) => string)(res.text);
    expect(res.headers.etag).toBe(expected);
  });
});

describe('GET /api/v1/cutoffs/college/:code', () => {
  it('returns the page payload and caches it', async () => {
    const college = { college_code: '6006', name: 'COEP', status: 'Government', city: 'Pune' };
    getCollegeCutoffsMock.mockResolvedValue({ college, rows: [row] });

    const first = await request(app).get('/api/v1/cutoffs/college/6006');
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ success: true, data: { college, cutoffs: [row], year: 2026 } });
    const second = await request(app).get('/api/v1/cutoffs/college/6006');
    expect(second.headers['x-cache-source']).toBe('memory');
    expect(getCollegeCutoffsMock).toHaveBeenCalledTimes(1);
  });

  it('404s an unknown code without caching it or setting X-Cache', async () => {
    getCollegeCutoffsMock.mockResolvedValue({ college: null, rows: [] });

    const res = await request(app).get('/api/v1/cutoffs/college/9999');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: { code: 'COLLEGE_NOT_FOUND', message: 'College not found.' },
    });
    expect(res.headers['x-cache']).toBeUndefined();
    expect(res.headers['cache-control']).toBeUndefined();

    await request(app).get('/api/v1/cutoffs/college/9999');
    expect(getCollegeCutoffsMock).toHaveBeenCalledTimes(2);
  });
});

describe('GET /api/v1/cutoffs pagination', () => {
  it('defaults to the first page of 100 and shares the cache entry with an explicit default', async () => {
    getCutoffsMock.mockClear();
    getCutoffsMock.mockResolvedValue({ rows: [row], total: 1 });

    await request(app).get('/api/v1/cutoffs?category=VJ');
    expect(getCutoffsMock).toHaveBeenCalledTimes(1);
    expect(getCutoffsMock.mock.calls[0][0]).toMatchObject({ limit: 100, offset: 0 });

    const explicit = await request(app).get('/api/v1/cutoffs?category=VJ&limit=100&offset=0');
    expect(explicit.headers['x-cache-source']).toBe('memory');
    expect(getCutoffsMock).toHaveBeenCalledTimes(1);
  });

  it('passes limit and offset through for the next page', async () => {
    getCutoffsMock.mockClear();
    getCutoffsMock.mockResolvedValue({ rows: [row], total: 250 });

    await request(app).get('/api/v1/cutoffs?category=NT1&limit=100&offset=100');
    expect(getCutoffsMock.mock.calls[0][0]).toMatchObject({ limit: 100, offset: 100 });
  });

  it('400s an out-of-range limit', async () => {
    const res = await request(app).get('/api/v1/cutoffs?limit=1000');
    expect(res.status).toBe(400);
  });
});
