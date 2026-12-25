import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const DEV_DEFAULT_JWT_SECRET = 'super-secret-dev-jwt-key-must-be-at-least-32-chars-long';
const DEV_DEFAULT_DATABASE_URL = 'postgresql://migrator:migrator_secret@localhost:5432/rag_db';
const DEV_DEFAULT_DATABASE_APP_URL = 'postgresql://app_user:app_secret@localhost:5432/rag_db';

const envSchema = z
  .object({
    PORT: z.coerce.number().default(3000),
    DATABASE_URL: z.string().default(DEV_DEFAULT_DATABASE_URL),
    DATABASE_APP_URL: z.string().default(DEV_DEFAULT_DATABASE_APP_URL),
    JWT_SECRET: z.string().min(32).default(DEV_DEFAULT_JWT_SECRET),
    LLM_PROVIDER: z.string().default('gemini'),
    LLM_API_KEY: z.string().optional().default(''),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
    EMBEDDING_MODEL: z.string().default('all-MiniLM-L6-v2'),
    MIN_SIMILARITY: z.coerce.number().min(0).max(1).default(0.25),
    CORS_ORIGINS: z.string().optional(),
    RATE_LIMIT_MAX: z.coerce.number().int().min(1).optional(),
    DEMO_MODE: z.preprocess((v) => v === true || v === 'true', z.boolean()).default(false),
    DEMO_ADMIN_PASSCODE: z.string().optional().default(''),
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'production') {
      if (data.JWT_SECRET === DEV_DEFAULT_JWT_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_SECRET'],
          message: 'JWT_SECRET must be explicitly set to a non-default secret in production',
        });
      }
      if (data.DATABASE_APP_URL === DEV_DEFAULT_DATABASE_APP_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_APP_URL'],
          message: 'DATABASE_APP_URL must be explicitly set in production',
        });
      }
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined> = process.env): EnvConfig {
  return envSchema.parse(rawEnv);
}

/**
 * Enforces that privileged migrator DATABASE_URL is explicitly configured
 * when running migrations or seed scripts in production.
 */
export function assertMigratorDatabaseUrl(config: EnvConfig = env): void {
  if (config.NODE_ENV === 'production' && config.DATABASE_URL === DEV_DEFAULT_DATABASE_URL) {
    throw new Error('DATABASE_URL must be explicitly set when running migrations or seeds in production');
  }
}

export const env = parseEnv();
