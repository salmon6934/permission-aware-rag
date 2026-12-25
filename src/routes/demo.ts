import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { signToken } from '../auth/jwt.js';
import { ClearanceLevelSchema } from '../auth/types.js';
import { env } from '../config/env.js';

export const DEMO_TENANT_IDS = [
  '11111111-1111-1111-1111-111111111111', // Apex Global Inc
  '22222222-2222-2222-2222-222222222222', // Nexus Dynamics LLC
] as const;

const READ_ONLY_DEMO_ROLES = new Set([
  'engineering',
  'finance',
  'executive',
  'member',
  'public',
  'sales',
  'marketing',
  'legal',
  'product',
  'hr',
  'security',
  'operations',
]);
const PRIVILEGED_DEMO_ROLES = new Set(['admin', 'editor', 'audit_viewer']);

const DemoTokenBodySchema = z.object({
  tenant_id: z.string().uuid(),
  user_id: z.string().min(1),
  roles: z.array(z.string().min(1)).min(1),
  clearance: ClearanceLevelSchema,
  adminPasscode: z.string().optional(),
});

function timingSafeMatch(provided: string, expected: string): boolean {
  if (!expected) return false;
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

export interface DemoRoutesOptions {
  adminPasscode?: string;
}

export async function demoRoutes(app: FastifyInstance, options: DemoRoutesOptions = {}): Promise<void> {
  const configuredPasscode = options.adminPasscode ?? env.DEMO_ADMIN_PASSCODE;

  app.post('/demo/token', async (request, reply) => {
    const parsed = DemoTokenBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        statusCode: 400,
        error: 'Bad Request',
        message: parsed.error.errors[0]?.message || 'Invalid demo token request',
      });
    }

    const { tenant_id, user_id, roles, clearance, adminPasscode } = parsed.data;

    // 1. Restrict strictly to the 2 demo tenants
    if (!DEMO_TENANT_IDS.includes(tenant_id as (typeof DEMO_TENANT_IDS)[number])) {
      return reply.status(403).send({
        statusCode: 403,
        error: 'Forbidden',
        message: 'Demo tokens can only be issued for designated demo tenants.',
      });
    }

    // 2. Validate requested roles
    let requiresAdminPasscode = false;
    for (const role of roles) {
      if (PRIVILEGED_DEMO_ROLES.has(role)) {
        requiresAdminPasscode = true;
      } else if (!READ_ONLY_DEMO_ROLES.has(role)) {
        return reply.status(400).send({
          statusCode: 400,
          error: 'Bad Request',
          message: `Role '${role}' is not permitted in demo mode.`,
        });
      }
    }

    // 3. Gate admin/editor roles behind DEMO_ADMIN_PASSCODE
    if (requiresAdminPasscode) {
      const headerPasscode =
        typeof request.headers['x-demo-passcode'] === 'string'
          ? request.headers['x-demo-passcode']
          : '';
      const candidate = adminPasscode ?? headerPasscode;

      if (!candidate || !timingSafeMatch(candidate, configuredPasscode)) {
        return reply.status(403).send({
          statusCode: 403,
          error: 'Forbidden',
          message: 'Valid demo admin passcode is required for editor/admin roles.',
        });
      }
    }

    const principal = { tenant_id, user_id, roles, clearance };
    const token = await signToken(principal, { expiresIn: '15m' });

    return reply.status(200).send({
      token,
      principal,
      expiresIn: '15m',
    });
  });
}
