-- Local Docker PostgreSQL bootstrap (extensions and roles only).
-- Schema tables, indexes, RLS policies, and triggers are managed exclusively
-- by versioned migrations in src/db/migrations/ via `npm run migrate`.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'migrator') THEN
        CREATE ROLE migrator WITH LOGIN PASSWORD 'migrator_secret' SUPERUSER CREATEDB CREATEROLE BYPASSRLS;
    END IF;

    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_user') THEN
        CREATE ROLE app_user WITH LOGIN PASSWORD 'app_secret' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END
$$;

GRANT CONNECT ON DATABASE rag_db TO migrator;
GRANT CONNECT ON DATABASE rag_db TO app_user;
