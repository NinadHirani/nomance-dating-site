-- REVIEW ONLY — not part of the automatic database setup.
-- Apply only after inspecting legacy rows and preparing a rollback/staging plan.
-- Allows NULL birth dates for provisional auth-created rows; does not verify age
-- or grant admission, replace RLS, or guarantee location anonymity.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='profiles' AND column_name='birth_date' AND data_type='date')
     OR (SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='profiles' AND column_name IN ('location_lat','location_lng') AND data_type='double precision') <> 2 THEN
    RAISE EXCEPTION 'Unexpected profiles schema; stop and inspect';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.profiles'::regclass AND conname='nomance_adult_birth_date_v1') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT nomance_adult_birth_date_v1
      CHECK (birth_date IS NULL OR (birth_date >= DATE '1900-01-01'
        AND birth_date <= ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - INTERVAL '18 years')::date))
      NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.profiles'::regclass AND conname='nomance_coarse_location_v1') THEN
    ALTER TABLE public.profiles ADD CONSTRAINT nomance_coarse_location_v1
      CHECK ((location_lat IS NULL AND location_lng IS NULL) OR
        (location_lat IS NOT NULL AND location_lng IS NOT NULL
          AND location_lat BETWEEN -90 AND 90 AND location_lng BETWEEN -180 AND 180
          AND location_lat * 4 = round(location_lat * 4)
          AND location_lng * 4 = round(location_lng * 4)))
      NOT VALID;
  END IF;
END $$;
COMMIT;
