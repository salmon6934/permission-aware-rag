import type { FastifyInstance } from 'fastify';
import { authenticate } from '../auth/authHook.js';
import { requireRole } from '../auth/guards.js';
import { metrics } from '../services/metrics.js';

export async function metricsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/metrics',
    {
      preHandler: [authenticate, requireRole(['admin'])],
    },
    async (_request, reply) => {
      return reply.status(200).send(metrics.getSnapshot());
    }
  );
}
