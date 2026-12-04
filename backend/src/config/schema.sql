-- Database Schema for MHT CET Career Guidance Platform
-- Version: 1.2.0
-- Updated: 2026-05-26
-- Purpose: Complete, production-ready schema definitions with high precision and optimized indexes.

-- Enable UUID extension if not already enabled
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- TABLE: updates
-- Purpose: Stores official CET notifications and updates
-- ============================================================================
CREATE TABLE IF NOT EXISTS updates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  published_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  edited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  -- Link to the official notice this update summarizes. Nullable — added in
  -- migrations/017_updates_source_url.sql, only populated going forward.
  source_url TEXT
);

-- Index for chronological queries
CREATE INDEX IF NOT EXISTS idx_updates_published_date 
ON updates(published_date);

-- ============================================================================
-- TABLE: admin_users
-- Purpose: Stores authorized admin accounts
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for login queries
CREATE INDEX IF NOT EXISTS idx_admin_users_email 
ON admin_users(email);

-- ============================================================================
-- CUTOFF SCHEMA (colleges + courses + cutoffs)
-- Defined in migrations/012_cutoffs_redesign.sql. The legacy flat `cutoff_data`
-- table it superseded is intentionally NOT created by this baseline; it was
-- dropped from the live database by migrations/029_drop_legacy_cutoff_data.sql.
-- ============================================================================

-- ============================================================================
-- TABLE: resources
-- Purpose: Downloadable documents — seat matrices, circulars, cutoff PDFs
-- ============================================================================
CREATE TABLE IF NOT EXISTS resources (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  file_url TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Others',
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for active resources listing
CREATE INDEX IF NOT EXISTS idx_resources_created_at
ON resources(created_at DESC);

-- ============================================================================
-- TABLE: guides
-- Purpose: Metadata for downloadable PDF guides
-- ============================================================================
CREATE TABLE IF NOT EXISTS guides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  file_url TEXT NOT NULL,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for active guides query
CREATE INDEX IF NOT EXISTS idx_guides_is_active 
ON guides(is_active);

-- ============================================================================
-- TABLE: guide_downloads
-- Purpose: Track guide download activity and lead capture
-- ============================================================================
-- name/email are nullable: guide downloads no longer require a lead-capture
-- form, but the columns are kept for any future opt-in capture.
CREATE TABLE IF NOT EXISTS guide_downloads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  guide_id UUID NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  name TEXT,
  email TEXT,
  percentile DECIMAL(10,7),
  downloaded_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for analytics and lead tracking
CREATE INDEX IF NOT EXISTS idx_guide_downloads_guide_id
ON guide_downloads(guide_id);

-- ============================================================================
-- TABLE: testimonials
-- Purpose: Student-submitted reviews. Auto-published (no approval queue) —
-- gated only by an application-layer abuse-word filter. email is admin-only,
-- never returned by the public API.
-- ============================================================================
CREATE TABLE IF NOT EXISTS testimonials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  review_text TEXT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_testimonials_created_at
  ON testimonials(created_at DESC);

-- ============================================================================
-- TABLE: faqs
-- Purpose: Public FAQ content managed from the admin panel
-- ============================================================================
CREATE TABLE IF NOT EXISTS faqs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_faqs_display_order
ON faqs(display_order);

-- ============================================================================
-- TABLE: bookings
-- Purpose: Store consultation booking records
-- ============================================================================
CREATE TABLE IF NOT EXISTS bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  percentile DECIMAL(10,7) NOT NULL,
  category TEXT NOT NULL,
  branch_preference TEXT NOT NULL,
  meeting_purpose TEXT NOT NULL DEFAULT 'General admission guidance',
  meeting_time TIMESTAMPTZ NOT NULL,
  meet_link TEXT NOT NULL,
  -- Same list as migrations/032_booking_status_check.sql.
  booking_status TEXT NOT NULL DEFAULT 'scheduled'
    CONSTRAINT bookings_booking_status_check
    CHECK (booking_status IN ('scheduled', 'confirmed', 'rescheduled', 'cancelled', 'no_show', 'completed')),
  email_status TEXT DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Indexes for booking management
CREATE INDEX IF NOT EXISTS idx_bookings_meeting_time 
ON bookings(meeting_time);

CREATE INDEX IF NOT EXISTS idx_bookings_status 
ON bookings(booking_status);

-- ============================================================================
-- TABLE: cap_schedule
-- Purpose: Structured CAP round dates for the rule-based chatbot.
-- Defined in migrations/014_cap_schedule.sql.
-- ============================================================================

-- ============================================================================
-- TABLE: document_checklist
-- Purpose: Seeded CAP admission document checklist for the chatbot.
-- Defined in migrations/015_document_checklist.sql.
-- ============================================================================

-- ============================================================================
-- TABLE: unanswered_queries
-- Purpose: Logs chatbot fallback queries — the Phase 2 RAG content backlog.
-- Defined in migrations/016_unanswered_queries.sql.
-- Retention: purged after 180 days via a pg_cron job scheduled in
-- migrations/024_unanswered_queries_retention.sql.
-- ============================================================================

-- ============================================================================
-- COLUMN: updates.source_url
-- Purpose: Link to the official notice an update summarizes.
-- Defined in migrations/017_updates_source_url.sql.
-- ============================================================================

-- ============================================================================
-- TABLE: rag_chunks
-- Purpose: pgvector storage for the Phase 2 RAG corpus (seat-mechanics
-- cluster) — retrieved and passed to Gemini as grounding context.
-- Defined in migrations/020_rag_chunks.sql.
-- ============================================================================

-- ============================================================================
-- TABLE: cap_schedule_events
-- Purpose: Revision-tracked CAP admission-cycle timeline (registration
-- through post-CAP cutoff date) powering the public /mht-cet-cap-2026-schedule
-- page and its admin editor. Separate from `cap_schedule`, which continues to
-- serve only the chatbot's round-date lookups.
-- Defined in migrations/027_cap_schedule_events.sql.
-- ============================================================================

-- ============================================================================
-- ROW LEVEL SECURITY (RLS)
-- Purpose: Protect Supabase Data API exposure while allowing intended public reads
-- ============================================================================
ALTER TABLE updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE faqs ENABLE ROW LEVEL SECURITY;
ALTER TABLE guides ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE guide_downloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE testimonials ENABLE ROW LEVEL SECURITY;

-- Public read policies for app-facing content
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'updates' AND policyname = 'updates_public_read'
  ) THEN
    CREATE POLICY updates_public_read ON updates FOR SELECT USING (true);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'faqs' AND policyname = 'faqs_public_read_active'
  ) THEN
    CREATE POLICY faqs_public_read_active ON faqs FOR SELECT USING (is_active = true);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'guides' AND policyname = 'guides_public_read_active'
  ) THEN
    CREATE POLICY guides_public_read_active ON guides FOR SELECT USING (is_active = true);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'resources' AND policyname = 'resources_public_read_active'
  ) THEN
    CREATE POLICY resources_public_read_active ON resources FOR SELECT USING (is_active = true);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'testimonials' AND policyname = 'testimonials_public_read'
  ) THEN
    CREATE POLICY testimonials_public_read ON testimonials FOR SELECT USING (true);
  END IF;
END
$$;

-- Private tables: explicit deny-all for the Data API. The backend's database
-- role bypasses RLS, so it is unaffected.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'admin_users' AND policyname = 'admin_users_no_access'
  ) THEN
    CREATE POLICY admin_users_no_access ON admin_users FOR ALL USING (false) WITH CHECK (false);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'bookings' AND policyname = 'bookings_no_access'
  ) THEN
    CREATE POLICY bookings_no_access ON bookings FOR ALL USING (false) WITH CHECK (false);
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'guide_downloads' AND policyname = 'guide_downloads_no_access'
  ) THEN
    CREATE POLICY guide_downloads_no_access ON guide_downloads FOR ALL USING (false) WITH CHECK (false);
  END IF;
END
$$;

-- ============================================================================
-- END OF SCHEMA
-- ============================================================================
