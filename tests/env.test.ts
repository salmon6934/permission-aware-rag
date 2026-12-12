import { describe, it, expect } from 'vitest';
import { parseEnv } from '../src/config/env.js';

describe('Environment Configuration Security Validation', () => {
  it('allows dev defaults in development and test modes', () => {
    const devEnv = parseEnv({ NODE_ENV: 'development' });
    expect(devEnv.NODE_ENV).toBe('development');
    expect(devEnv.JWT_SECRET.length).toBeGreaterThanOrEqual(32);

    const testEnv = parseEnv({ NODE_ENV: 'test' });
    expect(testEnv.NODE_ENV).toBe('test');
  });

  it('fails closed in production when JWT_SECRET or DB URLs are missing or default', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
      })
    ).toThrow();

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'super-secret-dev-jwt-key-must-be-at-least-32-chars-long',
        DATABASE_URL: 'postgresql://real:pass@db.example.com:5432/prod',
        DATABASE_APP_URL: 'postgresql://app:pass@db.example.com:5432/prod',
      })
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        JWT_SECRET: 'a-real-production-secret-key-that-is-over-32-chars',
      })
    ).toThrow(/DATABASE_URL/);
  });

  it('accepts valid non-default configuration in production', () => {
    const prodEnv = parseEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-real-production-secret-key-that-is-over-32-chars',
      DATABASE_URL: 'postgresql://migrator:real_secret@db.example.com:5432/prod',
      DATABASE_APP_URL: 'postgresql://app_user:real_secret@db.example.com:5432/prod',
      CORS_ORIGINS: 'https://app.example.com',
    });

    expect(prodEnv.NODE_ENV).toBe('production');
    expect(prodEnv.CORS_ORIGINS).toBe('https://app.example.com');
  });
});
