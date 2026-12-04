-- Migration 032: restrict bookings.booking_status to the known values
-- Purpose: the admin API already validates the status (ALLOWED_STATUSES in
-- src/modules/admin/admin.bookings.routes.ts), but a row edited by hand could
-- hold anything. A typo such as 'canceled' counts as an active booking, so its
-- slot stays blocked by idx_bookings_meeting_time_active_unique; a NULL drops
-- out of that index, so the same slot could be booked twice.
--
-- Keep this list in step with ALLOWED_STATUSES: a new status needs a migration
-- that replaces the constraint. Idempotent; fails without changing anything if
-- an existing row has another value.

ALTER TABLE bookings ALTER COLUMN booking_status SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'bookings'::regclass AND conname = 'bookings_booking_status_check'
  ) THEN
    ALTER TABLE bookings ADD CONSTRAINT bookings_booking_status_check
      CHECK (booking_status IN ('scheduled', 'confirmed', 'rescheduled', 'cancelled', 'no_show', 'completed'));
  END IF;
END
$$;
