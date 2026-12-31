-- Disposable database only. Never run against a live database.
\set ON_ERROR_STOP on
CREATE TABLE public.profiles (id integer PRIMARY KEY, birth_date date, location_lat double precision, location_lng double precision);
INSERT INTO public.profiles VALUES (1, DATE '2020-01-01', 22.30123, 70.83456);
\ir ../docs/sql/profile-admission-draft.sql
\ir ../docs/sql/profile-admission-draft.sql
DO $$
DECLARE
  cutoff date := ((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - INTERVAL '18 years')::date;
BEGIN
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id=1 AND birth_date=DATE '2020-01-01' AND location_lat=22.30123) THEN
    RAISE EXCEPTION 'Legacy record modified';
  END IF;
  INSERT INTO public.profiles VALUES (2, cutoff, 0, 0), (3, NULL, NULL, NULL), (4, cutoff, 90, -180);
  BEGIN
    INSERT INTO public.profiles VALUES (5, cutoff + 1, NULL, NULL);
    RAISE EXCEPTION 'Underage row was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles VALUES (6, CURRENT_DATE + 1, NULL, NULL);
    RAISE EXCEPTION 'Future date was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles VALUES (7, cutoff, 22.30123, 70.25);
    RAISE EXCEPTION 'Precise location was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles VALUES (8, cutoff, NULL, 70.25);
    RAISE EXCEPTION 'Partial location was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles VALUES (9, cutoff, 90.25, 0);
    RAISE EXCEPTION 'Out-of-range location was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.profiles VALUES (10, cutoff, 'NaN', 0);
    RAISE EXCEPTION 'NaN location was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.profiles SET birth_date=cutoff+1 WHERE id=2;
    RAISE EXCEPTION 'Underage update was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE public.profiles SET birth_date=cutoff, location_lat=NULL, location_lng=NULL WHERE id=1;
END $$;
ALTER TABLE public.profiles VALIDATE CONSTRAINT nomance_adult_birth_date_v1;
ALTER TABLE public.profiles VALIDATE CONSTRAINT nomance_coarse_location_v1;
