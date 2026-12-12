import { describe, it, expect, beforeEach } from 'vitest';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth/jwt.js';
import { metrics } from '../src/services/metrics.js';

describe('Observability & Metrics Endpoint Tests', () => {
  const app = buildApp();

  beforeEach(() => {
    metrics.reset();
  });

  it('GET /metrics rejects unauthenticated requests with 401 and non-admin requests with 403', async () => {
    const unauthRes = await app.inject({
      method: 'GET',
      url: '/metrics',
    });
    expect(unauthRes.statusCode).toBe(401);

    const engToken = await signToken({
      tenant_id: '11111111-1111-1111-1111-111111111111',
      user_id: 'eng_user',
      roles: ['engineering'],
      clearance: 1,
    });

    const forbiddenRes = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${engToken}` },
    });
    expect(forbiddenRes.statusCode).toBe(403);
  });

  it('GET /metrics returns initial operational snapshot for admin', async () => {
    const adminToken = await signToken({
      tenant_id: '11111111-1111-1111-1111-111111111111',
      user_id: 'metrics_admin',
      roles: ['admin'],
      clearance: 3,
    });

    const res = await app.inject({
      method: 'GET',
      url: '/metrics',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.uptime_seconds).toBeGreaterThanOrEqual(0);
    expect(body.total_requests).toBe(0);
    expect(body.total_queries).toBe(0);
    expect(body.successful_generations).toBe(0);
    expect(body.denied_or_empty_queries).toBe(0);
    expect(body.llm_retry_count).toBe(0);
    expect(body.avg_query_latency_ms).toBe(0);
    expect(body.timestamp).toBeDefined();
  });

  it('records metrics accurately when queries are processed', async () => {
    metrics.recordRequest();
    metrics.recordQuery(120, false, true);
    metrics.recordQuery(80, true, false);
    metrics.recordLlmRetry();

    const snapshot = metrics.getSnapshot();
    expect(snapshot.total_requests).toBe(1);
    expect(snapshot.total_queries).toBe(2);
    expect(snapshot.successful_generations).toBe(1);
    expect(snapshot.denied_or_empty_queries).toBe(1);
    expect(snapshot.llm_retry_count).toBe(1);
    expect(snapshot.avg_query_latency_ms).toBe(100);
  });
});
