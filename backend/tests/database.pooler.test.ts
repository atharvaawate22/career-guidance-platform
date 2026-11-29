import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POOL_MAX,
  isTransactionPooler,
  resolveMigrationConnectionString,
  resolveStatementTimeout,
} from '../src/config/database';

const SUPABASE_TX =
  'postgresql://postgres.abc:secret@aws-1-ap-southeast-1.pooler.supabase.com:6543/postgres';
const SUPABASE_SESSION =
  'postgresql://postgres.abc:secret@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres';
const DIRECT = 'postgresql://postgres:secret@db.abc.supabase.co:5432/postgres';

describe('DB pool defaults', () => {
  it('defaults DB_POOL_MAX to 10', () => {
    expect(DEFAULT_POOL_MAX).toBe(10);
  });
});

describe('isTransactionPooler', () => {
  it('detects Supabase transaction mode by port 6543', () => {
    expect(isTransactionPooler(SUPABASE_TX)).toBe(true);
  });

  it('treats session mode, direct connections and no URL as session-safe', () => {
    expect(isTransactionPooler(SUPABASE_SESSION)).toBe(false);
    expect(isTransactionPooler(DIRECT)).toBe(false);
    expect(isTransactionPooler(undefined)).toBe(false);
  });

  it('honours an explicit pgbouncer=true marker on any port', () => {
    expect(isTransactionPooler(`${DIRECT}?pgbouncer=true`)).toBe(true);
  });

  it('still matches the port when the URL is not WHATWG-parseable', () => {
    expect(isTransactionPooler('postgresql://u:p@ss@host:6543/db')).toBe(true);
  });
});

describe('resolveStatementTimeout', () => {
  it('keeps the server-side startup parameter for session connections', () => {
    expect(resolveStatementTimeout(SUPABASE_SESSION, 10_000)).toEqual({
      statement_timeout: 10_000,
    });
  });

  it('uses a client-side query timeout behind a transaction pooler', () => {
    expect(resolveStatementTimeout(SUPABASE_TX, 10_000)).toEqual({
      query_timeout: 11_000,
    });
  });
});

describe('resolveMigrationConnectionString', () => {
  it('prefers MIGRATION_DATABASE_URL when set', () => {
    expect(resolveMigrationConnectionString(SUPABASE_TX, DIRECT)).toBe(DIRECT);
  });

  it('derives Supabase session mode (port 5432) from a transaction-pooler URL', () => {
    expect(resolveMigrationConnectionString(SUPABASE_TX, undefined)).toBe(SUPABASE_SESSION);
  });

  it('uses the main pool (null) when the main URL is already session-safe', () => {
    expect(resolveMigrationConnectionString(SUPABASE_SESSION, undefined)).toBeNull();
    expect(resolveMigrationConnectionString(DIRECT, '  ')).toBeNull();
  });

  it('returns null for a non-Supabase transaction pooler it cannot rewrite', () => {
    expect(
      resolveMigrationConnectionString('postgresql://u:p@pgbouncer.internal:6543/db', undefined),
    ).toBeNull();
  });
});
