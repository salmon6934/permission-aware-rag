import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../../src/app.js';
import { migratorPool } from '../../src/db/pool.js';
import { signToken } from '../../src/auth/jwt.js';
import { TransformersEmbedder } from '../../src/services/embedding/transformersEmbedder.js';
import { ingestDocument } from '../../src/services/ingestionService.js';
import { setEmbedder } from '../../src/services/embedding/index.js';
import { FakeLLM } from '../../src/services/llm/fakeLlm.js';
import { setLLMProvider } from '../../src/services/llm/index.js';

describe('E2E: Real TransformersEmbedder (worker_threads) Pipeline', () => {
  const tenantId = 'e2e00000-0000-0000-0000-000000000001';
  const embedder = new TransformersEmbedder();
  const app = buildApp();

  beforeAll(async () => {
    setEmbedder(embedder);
    setLLMProvider(new FakeLLM());
    await app.ready();

    const client = await migratorPool.connect();
    try {
      await client.query(
        `INSERT INTO tenants (id, name, config) VALUES ($1, 'E2E Real Embedder Tenant', '{}') ON CONFLICT (id) DO NOTHING;`,
        [tenantId]
      );
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    const client = await migratorPool.connect();
    try {
      await client.query('BEGIN;');
      await client.query('ALTER TABLE audit_events DISABLE TRIGGER trg_audit_events_immutable;');
      await client.query(`DELETE FROM audit_events WHERE tenant_id = $1;`, [tenantId]);
      await client.query('ALTER TABLE audit_events ENABLE TRIGGER trg_audit_events_immutable;');
      await client.query(`DELETE FROM chunks WHERE tenant_id = $1;`, [tenantId]);
      await client.query(`DELETE FROM documents WHERE tenant_id = $1;`, [tenantId]);
      await client.query(`DELETE FROM tenants WHERE id = $1;`, [tenantId]);
      await client.query('COMMIT;');
    } finally {
      client.release();
    }
    await embedder.terminate();
    await app.close();
  });

  it('ingests, retrieves semantically via worker_threads ONNX, and verifies audit chain', async () => {
    const doc = await ingestDocument({
      tenantId,
      filename: 'quantum_telemetry.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(
        'Project Horizon utilizes cryo-cooled quantum photonics telemetry with 99.4% propulsion efficiency.'
      ),
      allowedRoles: ['engineering'],
      sensitivity: 1,
      embedder,
    });

    expect(doc.chunk_count).toBe(1);

    const engToken = await signToken({
      tenant_id: tenantId,
      user_id: 'e2e_eng',
      roles: ['engineering'],
      clearance: 1,
    });

    const queryRes = await app.inject({
      method: 'POST',
      url: '/query',
      headers: { authorization: `Bearer ${engToken}` },
      payload: { query: 'What is the propulsion efficiency of quantum photonics telemetry?' },
    });

    expect(queryRes.statusCode).toBe(200);
    const body = queryRes.json();
    expect(body.citations.length).toBe(1);
    expect(body.citations[0].doc_id).toBe(doc.id);

    const adminToken = await signToken({
      tenant_id: tenantId,
      user_id: 'e2e_admin',
      roles: ['admin'],
      clearance: 3,
    });

    const auditRes = await app.inject({
      method: 'GET',
      url: '/audit/verify',
      headers: { authorization: `Bearer ${adminToken}` },
    });

    expect(auditRes.statusCode).toBe(200);
    expect(auditRes.json().valid).toBe(true);
    expect(auditRes.json().total_events).toBe(1);
  });
});
