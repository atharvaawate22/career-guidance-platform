# Changelog

## [Unreleased]

### Changed
- College predictor: Safe / Target / Dream now compare the student's rank with how far
  last year's cutoffs went by Round I, Round III and the last round, replacing the
  `50 * sqrt(rank)` window (evidence in `docs/predictor-backtest`)
- College predictor: percentile input is scaled by expected merit-list growth
  (`PERCENTILE_RANK_GROWTH`, default 1.14)

### Fixed
- College predictor: the percentile-to-rank estimate no longer uses All India quota
  rows, whose JEE Main percentiles made some estimates several times too small

### Added
- Cutoffs database redesign: normalized `colleges` / `courses` / `cutoffs`
  schema replacing the flat `cutoff_data` table (migration 012); legacy table
  kept as a revert backup at first; its public-read policy was dropped by
  migration 028, then the table itself by migration 029 after a verified
  export (database 220 MB → 128 MB)
- RLS on `platform_settings` (public read) and `schema_migrations` (no policy)
  (migration 013)
- CAP schedule table for registration/choice-filling/allotment dates (migration 014)
- Document checklist content (migration 015)
- Chatbot: rule-based FAQ matching + confidence-scored fallback, `unanswered_queries`
  logging and admin review endpoint (migrations 016, 018, 019)
- Chatbot Phase 2: RAG retrieval + generation via Gemini, `pgvector` embeddings,
  `rag_chunks` table, Supabase `embed` edge function (migration 020)
- WhatsApp chatbot channel via Meta Cloud API, with per-`wa_id` webhook rate
  limiting and `msg.id` dedup (Redis `SET NX`, 7-day TTL)
- Redis caching layer (content/reference/availability caches) and Vercel edge
  proxy for `/cutoffs`
- Supabase `pg_cron` keep-warm ping (primary), GitHub Actions keep-warm workflow (backup)
- `platform_settings` table for admin-editable config (migration 010)

## [1.0.0] - 2026-05-20

### Added
- College predictor with Safe / Target / Dream classification
- Historical cutoff explorer (2022-2025, all CAP rounds)
- Consultation booking with Google Meet integration
- Automated email confirmation on booking
- CET updates section with admin management
- Downloadable admission guides with lead capture
- Role-protected admin dashboard
- Baseline database schema (`src/config/schema.sql`)
- Zod input validation on predictor and booking endpoints
- Rate limiting on predictor, booking, and auth routes
- Security headers via helmet
- Request logging via morgan
- /api/v1/ versioning prefix on all routes
- /api/v1/health smoke test endpoint
- GitHub Actions CI for backend and frontend
- Local font hosting (Inter, Playfair Display)

### Fixed
- Double-booking race condition via unique partial index on bookings.meeting_time (migration 011)
- Booking timezone ambiguity - meeting_time now stored as TIMESTAMPTZ (migration 004)
- Admin password rotation now re-hashes when env password changes

### Security
- CORS locked to FRONTEND_URL environment variable
- helmet security headers on all responses
- Rate limiting prevents brute force on auth and booking spam
