import { initSentry, Sentry } from './config/sentry';
initSentry();

import * as fs from 'fs';
import * as path from 'path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import cookieParser from 'cookie-parser';
import errorHandler from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { createPublicPostLimiter, createPublicGetLimiter } from './middleware/rateLimit';
import { publicCache } from './middleware/cacheControl';
import updatesRoutes from './modules/updates/updates.routes';
import authRoutes from './modules/auth/auth.routes';
import adminRoutes from './modules/admin/admin.routes';
import cutoffsRoutes from './modules/cutoffs/cutoffs.routes';
import capScheduleRoutes from './modules/capSchedule/capSchedule.routes';
import predictorRoutes from './modules/predictor/predictor.routes';
import guidesRoutes from './modules/guides/guides.routes';
import resourcesRoutes from './modules/resources/resources.routes';
import faqsRoutes from './modules/faqs/faqs.routes';
import bookingRoutes from './modules/booking/booking.routes';
import testimonialsRoutes from './modules/testimonials/testimonials.routes';
import settingsRoutes from './modules/settings/settings.routes';
import chatbotRoutes from './modules/chatbot/chatbot.routes';
import whatsappRoutes from './modules/whatsapp/whatsapp.routes';
import { captureRawBody } from './modules/whatsapp/whatsapp.middleware';
import db, { testConnection, query } from './config/database';
import { getRedis } from './config/redis';
import { runMigrations } from './config/migrations';
import { runSampleSeed, bootstrapAdmin } from './config/seed';
import logger, { pinoLogger } from './utils/logger';
import { HttpError } from './utils/httpError';

// Global error logging for diagnosis — registered after logger is imported
process.on('uncaughtException', (err) => {
  logger.error('Uncaught Exception', err);
});

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Rejection', { reason });
});

export const app = express();

function resolveTrustProxy(): boolean | number | string {
  const configured = (process.env.TRUST_PROXY || '').trim().toLowerCase();
  if (!configured) return process.env.NODE_ENV === 'production' ? 1 : false;
  if (configured === 'false' || configured === '0' || configured === 'no') return false;
  if (configured === 'true' || configured === 'yes') return true;
  const numeric = Number(configured);
  if (Number.isFinite(numeric) && numeric >= 0) return Math.floor(numeric);
  return configured;
}

/**
 * How many .sql migrations this build ships. Read from disk on each readiness
 * probe (a handful of dirent reads, and /ready is not a hot path) so it cannot
 * drift from the directory the way a hardcoded constant did. Returns 0 if the
 * directory is missing, which makes the readiness check skip rather than fail.
 */
function countMigrationFiles(): number {
  try {
    return fs
      .readdirSync(path.join(__dirname, '../migrations'))
      .filter((f) => f.endsWith('.sql')).length;
  } catch {
    return 0;
  }
}

app.set('trust proxy', resolveTrustProxy());
// Per-route public limiters. Predict and booking carry their own dedicated
// limiters inside their route modules (predictorLimiter / bookingLimiter), so
// they are intentionally not double-wrapped here.
const publicBookingSlotsGetLimiter = createPublicGetLimiter(120, 15 * 60 * 1000);
const publicGuideDownloadLimiter = createPublicPostLimiter(30, 15 * 60 * 1000);
// /cutoffs runs the heaviest public DB query (DISTINCT-ON over ~92k rows) and
// was the only unthrottled public endpoint — the easiest lever for an overload
// attack on the small free-tier instance. Cap it per visitor (120/min). It is
// now served through the Vercel edge-cache proxy, so cache-miss requests arrive
// from Vercel's shared IP; the limiter keys on the real visitor IP that the
// proxy forwards (authenticated with INTERNAL_PROXY_TOKEN) so the cap stays
// per-user. Direct traffic still keys on the connection IP.
const publicCutoffsLimiter = createPublicGetLimiter(120, 60 * 1000, {
  proxyToken: process.env.INTERNAL_PROXY_TOKEN,
});

// Public read caching. These endpoints return identical data for every visitor
// (no auth / cookies / per-user content), so browsers and any shared CDN can
// serve repeat reads without waking the small backend instance behind them.
// The server-side Redis cache (6h for cutoffs) remains the source of truth;
// these headers just keep that data closer to the user. See cacheControl.ts.
const referenceCache = publicCache({
  // Reference data that changes a few times a year (cutoffs, FAQs).
  browserMaxAge: 300,
  sharedMaxAge: 21600,
  staleWhileRevalidate: 86400,
});
const contentCache = publicCache({
  // Editorial / settings content that can change during the day.
  browserMaxAge: 120,
  sharedMaxAge: 3600,
  staleWhileRevalidate: 86400,
});
const availabilityCache = publicCache({
  // Booking slot availability shifts as people book — keep it short.
  browserMaxAge: 15,
  sharedMaxAge: 30,
  staleWhileRevalidate: 60,
});

app.use(
  // The WhatsApp webhook needs the raw request bytes to verify Meta's
  // X-Hub-Signature-256 header (see whatsapp.middleware.ts) — JSON.parse
  // output can't be re-serialized byte-identically, so the raw buffer must
  // be captured at parse time. Mounted before the global parser below:
  // body-parser sets req._body = true after parsing, so the global parser
  // skips requests already handled here.
  '/api/v1/whatsapp/webhook',
  express.json({ verify: captureRawBody }),
);
app.use(express.json({ limit: '50kb' }));
app.use(
  cors({
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      const allowed = (process.env.FRONTEND_URL ?? '')
        .split(',')
        .map((url) => url.trim())
        .filter(Boolean);

      if (!origin || allowed.includes(origin)) {
        callback(null, true);
      } else {
        // A rejected origin is a client error, not a server fault. Passing a
        // bare Error here landed in the central error handler with no
        // statusCode and surfaced as a 500 logged at `error` level — so a
        // scanner hitting the API from any other origin looked like an outage
        // and burned Sentry quota. HttpError carries the right status and the
        // handler logs 4xx at `warn`.
        callback(
          new HttpError(403, `CORS: origin ${origin} not allowed`, {
            code: 'CORS_ORIGIN_NOT_ALLOWED',
            publicMessage: 'This origin is not permitted to call the API.',
          }),
        );
      }
    },
    credentials: true,
    maxAge: 86400, // Cache preflight responses for 24 hours
  }),
);
app.use(helmet());
app.use(pinoHttp({ logger: pinoLogger }));
app.use(cookieParser());
app.use(requestLogger);

const PORT = process.env.PORT || 5000;
const seedConfigured = (process.env.ENABLE_SAMPLE_SEED || '').trim().toLowerCase();
const shouldSeedSampleData =
  seedConfigured === 'true' ? true
  : seedConfigured === 'false' ? false
  : process.env.NODE_ENV !== 'production';

// Root endpoint
app.get('/', (_req, res) => {
  res.json({
    name: 'MHT CET Admission Guidance Platform API',
    version: '1.0.0',
    status: 'running',
    endpoints: {
      health: '/api/v1/health',
      updates: '/api/v1/updates',
      capScheduleEvents: '/api/v1/cap-schedule-events',
      cutoffs: '/api/v1/cutoffs',
      predict: '/api/v1/predict',
      guides: '/api/v1/guides',
      faqs: '/api/v1/faqs',
      bookings: '/api/v1/bookings',
      testimonials: '/api/v1/testimonials',
      chatbot: '/api/v1/chatbot/message',
      adminLogin: '/api/v1/admin/login',
    },
  });
});

app.get('/api/v1/health', async (_req, res) => {
  const checks: Record<string, string> = {};

  try {
    await query('SELECT 1');
    checks.database = 'ok';
  } catch {
    checks.database = 'error';
  }

  try {
    const redisClient = getRedis();
    if (redisClient) {
      await redisClient.ping();
      checks.redis = 'ok';
    } else {
      checks.redis = 'not configured';
    }
  } catch {
    checks.redis = 'error';
  }

  const allOk = Object.values(checks).every(
    (value) => value === 'ok' || value === 'not configured',
  );

  res.status(allOk ? 200 : 503).json({
    status: allOk ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    checks,
  });
});

app.get('/api/health', (_req, res) => {
  res.redirect(301, '/api/v1/health');
});

app.get('/api/v1/ready', async (_req, res) => {
  const issues: string[] = [];
  const required = ['DATABASE_URL', 'JWT_SECRET', 'FRONTEND_URL'];

  required.forEach((key) => {
    if (!process.env[key]) issues.push(`Missing env: ${key}`);
  });

  try {
    await query('SELECT 1');
  } catch {
    issues.push('Database unreachable');
  }

  // Compare against the migration files actually shipped in this build rather
  // than a hardcoded number. The old check asserted `count < 10` and was never
  // updated as the directory grew past it, so for the last fourteen migrations
  // it could not have failed — a readiness probe that always passes is worse
  // than none, because it looks like coverage.
  try {
    const expected = countMigrationFiles();
    const result = await query('SELECT COUNT(*) FROM schema_migrations');
    const applied = parseInt(String(result.rows[0].count), 10);
    if (expected > 0 && applied < expected) {
      issues.push(`Only ${applied}/${expected} migrations applied`);
    }
  } catch {
    issues.push('Cannot verify migration state');
  }

  if (issues.length > 0) {
    res.status(503).json({ ready: false, issues });
    return;
  }

  res.json({ ready: true, timestamp: new Date().toISOString() });
});

app.use(/^\/api\/(?!v1(?:\/|$)).+/, (req, res) => {
  res.redirect(301, req.originalUrl.replace('/api/', '/api/v1/'));
});

// Register module routes
app.use('/api/v1/updates', contentCache, updatesRoutes);
app.use('/api/v1/cap-schedule-events', contentCache, capScheduleRoutes);
app.use('/api/v1/cutoffs', publicCutoffsLimiter, referenceCache, cutoffsRoutes);
app.use('/api/v1/predict', predictorRoutes); // POST — not CDN-cacheable; cached server-side in Redis
app.use('/api/v1/guides/download', publicGuideDownloadLimiter);
app.use('/api/v1/guides', contentCache, guidesRoutes);
app.use('/api/v1/resources', contentCache, resourcesRoutes);
app.use('/api/v1/faqs', referenceCache, faqsRoutes);
app.use('/api/v1/bookings/slots', availabilityCache, publicBookingSlotsGetLimiter);
app.use('/api/v1/bookings', bookingRoutes);
app.use('/api/v1/testimonials', contentCache, testimonialsRoutes);
app.use('/api/v1/settings', contentCache, settingsRoutes);
app.use('/api/v1/chatbot', chatbotRoutes); // POST — not CDN-cacheable; own rate limiter inside the route module
app.use('/api/v1/whatsapp', whatsappRoutes); // Meta webhook — GET verification handshake + POST message receipt
app.use('/api/v1/admin', authRoutes);
app.use('/api/v1/admin', adminRoutes);

// Catch-all 404 for unmatched API routes. Without this, Express serves its
// default HTML "Cannot GET ..." page, which both leaks the framework and breaks
// the JSON contract every other endpoint honours. Keep it after all routes and
// before the error handler.
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    error: { code: 'NOT_FOUND', message: 'The requested resource was not found.' },
  });
});

// Register error handler after all routes
Sentry.setupExpressErrorHandler(app);
app.use(errorHandler);

const initializeDatabase = async (): Promise<boolean> => {
  try {
    await testConnection();

    if (shouldSeedSampleData) {
      await runSampleSeed();
    } else {
      logger.info('Skipping sample seed data (ENABLE_SAMPLE_SEED=false)');
    }

    await bootstrapAdmin();

    return true;
  } catch (error) {
    logger.error('Database initialization failed', error);
    logger.error(
      'Continuing startup without database initialization. Set DATABASE_URL (or local DB settings) to enable DB-backed routes.',
    );
    return false;
  }
};

/**
 * Limits on how long a client may take to SEND its request (Node enforces
 * these while the request is being received; they do not bound how long the
 * handler takes to respond, which the per-call timeouts in utils/timeout.ts
 * and the DB statement timeout do).
 *
 * Node's defaults are 60 s for the headers and 300 s for the whole request,
 * so a slow or stalled client can hold a socket and its memory for minutes
 * on a 0.1-CPU instance.
 *   - headersTimeout 30 s: no legitimate client needs longer to send headers;
 *     this is the slow-loris guard.
 *   - requestTimeout 120 s: the admin upload route accepts bodies up to 50 MB
 *     (admin.upload.routes.ts), which needs ~3.5 Mbit/s to arrive within
 *     120 s. 30 s would 408 a 20 MB PDF on a typical 5 Mbit/s uplink.
 */
export const SERVER_HEADERS_TIMEOUT_MS = 30_000;
export const SERVER_REQUEST_TIMEOUT_MS = 120_000;

export function applyServerTimeouts(server: {
  requestTimeout: number;
  headersTimeout: number;
}): void {
  server.requestTimeout = SERVER_REQUEST_TIMEOUT_MS;
  // Must not exceed requestTimeout.
  server.headersTimeout = Math.min(SERVER_HEADERS_TIMEOUT_MS, SERVER_REQUEST_TIMEOUT_MS);
}

export const startServer = async () => {
  // Validate JWT_SECRET is configured and strong enough
  const jwtSecret = process.env.JWT_SECRET || '';
  if (process.env.NODE_ENV === 'production' && jwtSecret.length < 32) {
    logger.error(
      'JWT_SECRET must be at least 32 characters in production. Aborting startup.',
    );
    process.exit(1);
  }

  let migrationsReady = true;
  try {
    await runMigrations();
  } catch (migrationError) {
    migrationsReady = false;
    logger.error(
      'Migration failed. Starting in degraded mode without DB initialization.',
      migrationError,
    );
  }

  const dbReady = migrationsReady ? await initializeDatabase() : false;

  const server = app.listen(PORT, () => {
    logger.info(`Server running on port ${PORT}`);
    if (!dbReady) {
      logger.info('Server started in degraded mode: database is not ready');
    }
  });
  applyServerTimeouts(server);

  const shutdown = async (signal: string) => {
    logger.info(`[shutdown] received ${signal}, draining connections`);
    server.close(async () => {
      try {
        await db.end();
        const redisClient = getRedis();
        if (redisClient) await redisClient.quit();
        logger.info('[shutdown] clean exit');
        process.exit(0);
      } catch (err) {
        logger.error('[shutdown] error during cleanup', err);
        process.exit(1);
      }
    });

    setTimeout(() => {
      logger.error('[shutdown] forced exit after timeout');
      process.exit(1);
    }, 15000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
};


if (process.env.NODE_ENV !== 'test') {
  void startServer();
}
