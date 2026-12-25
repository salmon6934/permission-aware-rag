import { describe, it, expect } from 'vitest';
import { buildApp } from '../src/app.js';
import { verifyToken } from '../src/auth/jwt.js';

const APEX_TENANT = '11111111-1111-1111-1111-111111111111';
const RANDOM_TENANT = '99999999-1111-1111-1111-999999999999';

describe('DEMO_MODE Token & Audit Viewer Security Tests', () => {
  it('returns 404 on POST /demo/token in production when demoMode is false', async () => {
    const app = buildApp({ isProduction: true, demoMode: false });
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'visitor',
        roles: ['engineering'],
        clearance: 1,
      },
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('issues read-only persona tokens without passcode and restricts /audit to admin', async () => {
    const app = buildApp({
      isProduction: true,
      demoMode: true,
      demoAdminPasscode: 'secret-interview-pass',
    });
    await app.ready();

    const queryRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'alice_vance',
        roles: ['engineering'],
        clearance: 1,
      },
    });
    expect(queryRes.statusCode).toBe(200);
    expect(queryRes.json().expiresIn).toBe('15m');
    const engToken = queryRes.json().token as string;
    const claims = await verifyToken(engToken);
    expect(claims.roles).toEqual(['engineering']);

    // Newly supported sample_docs domain roles are issued without passcode
    const domainRoleRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'public_reader',
        roles: ['public', 'legal'],
        clearance: 2,
      },
    });
    expect(domainRoleRes.statusCode).toBe(200);

    // Read-only user cannot access /audit or /audit/verify
    const engAuditRes = await app.inject({
      method: 'GET',
      url: '/audit?limit=5',
      headers: { authorization: `Bearer ${engToken}` },
    });
    expect(engAuditRes.statusCode).toBe(403);

    // audit_viewer without passcode is rejected
    const auditNoPassRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'audit_visitor',
        roles: ['audit_viewer'],
        clearance: 3,
      },
    });
    expect(auditNoPassRes.statusCode).toBe(403);

    // Admin with passcode can access /audit and /audit/verify
    const adminTokenRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'admin_user',
        roles: ['admin'],
        clearance: 3,
        adminPasscode: 'secret-interview-pass',
      },
    });
    expect(adminTokenRes.statusCode).toBe(200);
    const adminToken = adminTokenRes.json().token as string;

    const auditListRes = await app.inject({
      method: 'GET',
      url: '/audit?limit=5',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(auditListRes.statusCode).toBe(200);

    const auditVerifyRes = await app.inject({
      method: 'GET',
      url: '/audit/verify',
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(auditVerifyRes.statusCode).toBe(200);

    await app.close();
  });

  it('rejects non-demo tenants and gates admin/editor roles behind DEMO_ADMIN_PASSCODE', async () => {
    const app = buildApp({
      isProduction: true,
      demoMode: true,
      demoAdminPasscode: 'secret-interview-pass',
    });
    await app.ready();

    // Non-demo tenant rejected
    const badTenantRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: RANDOM_TENANT,
        user_id: 'attacker',
        roles: ['engineering'],
        clearance: 1,
      },
    });
    expect(badTenantRes.statusCode).toBe(403);

    // Admin without passcode rejected
    const noPassRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'attacker',
        roles: ['admin', 'editor'],
        clearance: 3,
      },
    });
    expect(noPassRes.statusCode).toBe(403);

    // Admin with wrong passcode rejected
    const wrongPassRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'attacker',
        roles: ['admin', 'editor'],
        clearance: 3,
        adminPasscode: 'wrong-pass',
      },
    });
    expect(wrongPassRes.statusCode).toBe(403);

    // Admin with valid passcode succeeds
    const validPassRes = await app.inject({
      method: 'POST',
      url: '/demo/token',
      payload: {
        tenant_id: APEX_TENANT,
        user_id: 'admin',
        roles: ['admin', 'editor'],
        clearance: 3,
        adminPasscode: 'secret-interview-pass',
      },
    });
    expect(validPassRes.statusCode).toBe(200);

    await app.close();
  });
});
