import { Pool, QueryResult, types } from 'pg';
import logger from '../utils/logger';

// node-pg's default DATE (OID 1082) parser builds `new Date(year, month, day)`
// from the local process timezone, then JSON serialization renders it as a
// UTC instant — so a stored '2026-09-15' round-trips as
// "2026-09-14T18:30:00.000Z" on an IST host but stays "2026-09-15T00:00:00.000Z"
// on a UTC host. Every DATE column in this schema (today: cap_schedule, which
// the chatbot renders straight into a reply) is already treated as a plain
// 'YYYY-MM-DD' string throughout the app (types, zod schemas, JSON responses),
// so disable the Date conversion and return the raw string Postgres sends.
types.setTypeParser(types.builtins.DATE, (value: string) => value);

interface QueryOptions {
  /**
   * A human-readable label used ONLY in slow-query and error log output.
   * Do NOT pass this to pg's named prepared-statement feature — dynamic
   * WHERE clauses cannot share a statement plan safely across filter combinations.
   */
  name?: string;
}

const SLOW_QUERY_THRESHOLD_MS = Number(process.env.DB_SLOW_QUERY_MS || '250');

const resolveSslRejectUnauthorized = (): boolean => {
  const configured =
    process.env.DB_SSL_REJECT_UNAUTHORIZED?.trim().toLowerCase();
  if (configured === 'false' || configured === '0' || configured === 'no') {
    return false;
  }

  if (configured === 'true' || configured === '1' || configured === 'yes') {
    return true;
  }

  return true;
};

/**
 * SSL settings for a DATABASE_URL connection.
 *
 * `sslmode=disable` in the URL turns TLS off. That is what a local Postgres
 * needs (e.g. the docker-compose one, which has no certificates): without it
 * the pool asks for TLS and fails with "The server does not support SSL
 * connections". Note that pg lets parameters parsed from the URL override the
 * `ssl` option passed next to it, so the URL's sslmode has always won; this
 * makes that an explicit, documented choice instead of a driver quirk.
 *
 * Production is the exception: a production database must never be reached
 * in plaintext, so there `sslmode=disable` is stripped from the URL (it would
 * otherwise override `ssl` below) and TLS stays on, with the usual
 * rejectUnauthorized setting. Other sslmode values pass through unchanged.
 */
export function resolveDatabaseSsl(
  connectionString: string,
  nodeEnv: string | undefined,
  rejectUnauthorized: boolean,
): {
  connectionString: string;
  ssl: false | { rejectUnauthorized: boolean };
  downgradeBlocked: boolean;
} {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    // Not WHATWG-parseable (e.g. an unencoded '@' in the password); leave it
    // to pg exactly as before rather than guess.
    return { connectionString, ssl: { rejectUnauthorized }, downgradeBlocked: false };
  }

  if (url.searchParams.get('sslmode')?.toLowerCase() !== 'disable') {
    return { connectionString, ssl: { rejectUnauthorized }, downgradeBlocked: false };
  }

  if (nodeEnv !== 'production') {
    return { connectionString, ssl: false, downgradeBlocked: false };
  }

  url.searchParams.delete('sslmode');
  return {
    connectionString: url.toString(),
    ssl: { rejectUnauthorized },
    downgradeBlocked: true,
  };
}

const compactSql = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, 240);

/**
 * Is this connection string a transaction-mode pooler (Supabase Supavisor or
 * PgBouncer in transaction mode)? Supabase serves transaction mode on port
 * 6543 and session mode on 5432 of the same pooler host; `pgbouncer=true` is
 * the conventional explicit marker other tools (Prisma etc.) use.
 *
 * Behind a transaction pooler each statement outside an explicit transaction
 * can run on a different server connection, so nothing session-scoped can be
 * relied on: startup parameters such as statement_timeout, SET, LISTEN/NOTIFY,
 * session advisory locks, named prepared statements.
 */
export function isTransactionPooler(connectionString: string | undefined): boolean {
  if (!connectionString) return false;
  try {
    const url = new URL(connectionString);
    if (url.searchParams.get('pgbouncer')?.toLowerCase() === 'true') return true;
    return url.port === '6543';
  } catch {
    // Not WHATWG-parseable (e.g. an unencoded '@' in the password). Fall back
    // to a plain port match so the safe settings still apply.
    return /:6543(\/|\?|$)/.test(connectionString);
  }
}

/**
 * How the per-statement time limit is enforced.
 *
 * Direct connection / session pooler: send `statement_timeout` as a startup
 * parameter, exactly as before, so Postgres itself cancels a runaway query.
 *
 * Transaction pooler: a startup parameter belongs to one client session, but
 * the pooler hands each transaction to whichever server connection is free,
 * so it cannot be relied on to reach the backend that runs the query (and
 * some poolers refuse unknown startup parameters outright). Instead:
 *   - `query_timeout` makes the driver give up on the query client-side, so a
 *     request never waits much longer than the limit, and
 *   - the server-side limit belongs on the database role
 *     (`ALTER ROLE ... SET statement_timeout`), which applies on every pooled
 *     server connection. See docs/FREE_TIER_PERFORMANCE.md.
 */
export function resolveStatementTimeout(
  connectionString: string | undefined,
  timeoutMs: number,
): { statement_timeout?: number; query_timeout?: number } {
  if (isTransactionPooler(connectionString)) {
    // A little headroom over the role-level server timeout, so when both are
    // configured the server cancels first and returns its own clear error.
    return { query_timeout: timeoutMs + 1000 };
  }
  return { statement_timeout: timeoutMs };
}

// Default sized for one small instance (e.g. Render free, 0.1 CPU) talking to
// a managed Postgres through its pooler. The baseline load test
// (loadtest/results/baseline.md) hit pool connect timeouts at 5 while Postgres
// itself sat mostly idle, so 10 gives queued requests headroom without
// approaching Supabase's pooler limits. Override with DB_POOL_MAX.
export const DEFAULT_POOL_MAX = 10;
const POOL_MAX = Number(process.env.DB_POOL_MAX || String(DEFAULT_POOL_MAX));
const POOL_IDLE_TIMEOUT_MS = Number(process.env.DB_POOL_IDLE_TIMEOUT_MS || '30000');
const POOL_CONNECTION_TIMEOUT_MS = Number(process.env.DB_POOL_CONNECTION_TIMEOUT_MS || '5000');
const STATEMENT_TIMEOUT_MS = Number(process.env.DB_STATEMENT_TIMEOUT_MS || '10000');

const urlSsl = process.env.DATABASE_URL
  ? resolveDatabaseSsl(
      process.env.DATABASE_URL,
      process.env.NODE_ENV,
      resolveSslRejectUnauthorized(),
    )
  : null;

if (urlSsl?.downgradeBlocked) {
  logger.error(
    'DATABASE_URL has sslmode=disable in production; ignoring it and keeping TLS on. ' +
      'Remove sslmode=disable from the production DATABASE_URL.',
  );
}

const pool = urlSsl
  ? new Pool({
      connectionString: urlSsl.connectionString,
      ssl: urlSsl.ssl,
      max: POOL_MAX,
      idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
      ...resolveStatementTimeout(process.env.DATABASE_URL, STATEMENT_TIMEOUT_MS),
    })
  : new Pool({
      user: 'postgres',
      host: 'localhost',
      database: 'career_guidance',
      password: String(process.env.DB_PASSWORD || ''),
      port: 5432,
      max: POOL_MAX,
      idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
      statement_timeout: STATEMENT_TIMEOUT_MS,
    });

/**
 * Connection string for schema migrations, which need ONE session for their
 * advisory lock (see config/migrations.ts) and so cannot run through a
 * transaction pooler. Resolution order:
 *   1. MIGRATION_DATABASE_URL, if set (a direct or session-mode URL);
 *   2. for a Supabase transaction-pooler URL (`*.pooler.supabase.com:6543`),
 *      the same URL on port 5432, which is that pooler's session mode;
 *   3. otherwise null, meaning "use the main pool" (already session-safe, or
 *      nothing better is known).
 */
export function resolveMigrationConnectionString(
  databaseUrl: string | undefined,
  migrationUrl: string | undefined,
): string | null {
  if (migrationUrl?.trim()) return migrationUrl.trim();
  if (!databaseUrl || !isTransactionPooler(databaseUrl)) return null;
  try {
    const url = new URL(databaseUrl);
    if (url.port === '6543' && url.hostname.endsWith('.pooler.supabase.com')) {
      url.port = '5432';
      url.searchParams.delete('pgbouncer');
      return url.toString();
    }
  } catch {
    // Unparseable: nothing safe to derive.
  }
  return null;
}

/**
 * A short-lived single-connection pool for migrations when the main pool goes
 * through a transaction pooler, or null to use the main pool. The caller ends
 * the returned pool when done.
 */
export function createMigrationPool(): Pool | null {
  const connectionString = resolveMigrationConnectionString(
    process.env.DATABASE_URL,
    process.env.MIGRATION_DATABASE_URL,
  );
  if (!connectionString) {
    if (isTransactionPooler(process.env.DATABASE_URL)) {
      logger.warn(
        'DATABASE_URL is a transaction pooler and no session URL could be derived; ' +
          'set MIGRATION_DATABASE_URL to a direct or session-mode URL so the migration lock holds.',
      );
    }
    return null;
  }
  const ssl = resolveDatabaseSsl(
    connectionString,
    process.env.NODE_ENV,
    resolveSslRejectUnauthorized(),
  );
  return new Pool({
    connectionString: ssl.connectionString,
    ssl: ssl.ssl,
    max: 1,
    connectionTimeoutMillis: POOL_CONNECTION_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
  });
}

export const query = async (
  text: string,
  params?: unknown[],
  options?: QueryOptions,
): Promise<QueryResult> => {
  const start = process.hrtime.bigint();
  try {
    const result = await pool.query(text, params);

    const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    if (durationMs >= SLOW_QUERY_THRESHOLD_MS) {
      logger.warn('Slow database query detected', {
        queryName: options?.name || 'unnamed',
        durationMs: Number(durationMs.toFixed(2)),
        rowCount: result.rowCount,
        sql: compactSql(text),
      });
    }

    return result;
  } catch (error) {
    const durationMs = Number(process.hrtime.bigint() - start) / 1_000_000;
    logger.error('Database query error', {
      queryName: options?.name || 'unnamed',
      durationMs: Number(durationMs.toFixed(2)),
      sql: compactSql(text),
      error,
    });
    throw error;
  }
};

export const testConnection = async (): Promise<void> => {
  try {
    await pool.query('SELECT NOW()');
    logger.info('Database connection established successfully');
  } catch (error) {
    logger.error('Failed to connect to database', error);
    throw error;
  }
};

export default pool;
