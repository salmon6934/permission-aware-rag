import fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from './config/env.js';
import { appPool } from './db/pool.js';
import { terminateDefaultEmbedder } from './services/embedding/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { devRoutes } from './routes/dev.js';
import { demoRoutes } from './routes/demo.js';
import { documentRoutes } from './routes/documents.js';
import { queryRoutes } from './routes/query.js';
import { auditRoutes } from './routes/audit.js';
import { metricsRoutes } from './routes/metrics.js';
import { MAX_FILE_SIZE_BYTES } from './ingestion/constants.js';

export interface BuildAppOptions {
  isProduction?: boolean;
  demoMode?: boolean;
  demoAdminPasscode?: string;
  corsOrigins?: string[];
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const isProduction = options.isProduction ?? env.NODE_ENV === 'production';
  const demoMode = options.demoMode ?? env.DEMO_MODE;
  const configuredOrigins =
    options.corsOrigins ??
    (env.CORS_ORIGINS
      ? env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
      : isProduction
        ? []
        : [`http://localhost:${env.PORT}`, `http://127.0.0.1:${env.PORT}`]);

  const app = fastify({
    logger: {
      level: env.NODE_ENV === 'test' ? 'silent' : 'info',
      redact: {
        paths: ['req.headers.authorization', 'req.headers["x-goog-api-key"]', '*.query', '*.text'],
        censor: '[Redacted]',
      },
    },
  });

  app.register(cors, {
    origin: (origin, cb) => {
      // Allow non-browser / same-origin requests without an Origin header
      if (!origin) {
        cb(null, true);
        return;
      }
      if (configuredOrigins.includes(origin)) {
        cb(null, true);
        return;
      }
      cb(null, false);
    },
  });

  // Protect against DoS with gateway rate limiting
  app.register(rateLimit, {
    max: env.RATE_LIMIT_MAX ?? (process.env.NODE_ENV === 'test' ? 10000 : 120),
    timeWindow: '1 minute',
  });

  // Register multipart streaming for file uploads with 10MB limit
  app.register(multipart, {
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: 1,
    },
  });

  if (!isProduction) {
    // Find public directory across dev and compiled dist environments
    const candidatePublicDirs = [
      path.join(process.cwd(), 'public'),
      path.join(__dirname, '../../public'),
      path.join(__dirname, '../public'),
      path.join(__dirname, 'public'),
    ];
    const publicDir = candidatePublicDirs.find((dir) => fs.existsSync(dir)) || path.join(process.cwd(), 'public');

    // Serve static assets for the interactive dev/demo dashboard (non-production only)
    app.register(fastifyStatic, {
      root: publicDir,
      prefix: '/',
    });
  }

  // Health check endpoint
  app.get('/health', async (request, reply) => {
    try {
      // Check database connectivity via app_user pool
      await appPool.query('SELECT 1;');
      return reply.status(200).send({
        status: 'ok',
        db: 'connected',
      });
    } catch (err) {
      request.log.error(err, 'Database connection healthcheck failed');
      return reply.status(503).send({
        status: 'error',
        db: 'disconnected',
      });
    }
  });

  // Register dev routes (arbitrary JWT signing) only outside production
  if (!isProduction) {
    app.register(devRoutes);
  }

  // Register restricted demo token route in non-production or when DEMO_MODE=true
  if (!isProduction || demoMode) {
    app.register(demoRoutes, { adminPasscode: options.demoAdminPasscode });
  }

  // Register document routes (upload, deletion, and ACL updates)
  app.register(documentRoutes);

  // Register query route (RAG answer generation with citations)
  app.register(queryRoutes);

  // Register audit routes (hash chain inspection and cryptographic verification)
  app.register(auditRoutes);

  // Register observability metrics endpoint
  app.register(metricsRoutes);

  // Centralized Error Sanitization Handler
  app.setErrorHandler((error, request, reply) => {
    request.log.error(error);

    const err = error as { statusCode?: number; name?: string; message?: string };
    const statusCode =
      err.statusCode && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;

    if (statusCode >= 500) {
      return reply.status(statusCode).send({
        statusCode,
        error: 'Internal Server Error',
        message: 'An unexpected internal error occurred. Please contact system support.',
      });
    }

    return reply.status(statusCode).send({
      statusCode,
      error: err.name || 'Bad Request',
      message: err.message || 'The request could not be processed.',
    });
  });

  // Centralized Not-Found Handler
  app.setNotFoundHandler((_request, reply) => {
    return reply.status(404).send({
      statusCode: 404,
      error: 'Not Found',
      message: 'The requested resource was not found.',
    });
  });

  // Gracefully terminate in-process embedding worker thread on server shutdown
  app.addHook('onClose', async () => {
    await terminateDefaultEmbedder();
  });

  return app;
}
