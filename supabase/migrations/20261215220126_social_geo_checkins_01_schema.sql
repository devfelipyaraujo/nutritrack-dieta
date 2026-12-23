-- 1) Tabela privada com a academia de cada usuário (para check-ins por GPS)
CREATE TABLE IF NOT EXISTS public.user_gym_locations (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  gym_name text NOT NULL CHECK (char_length(trim(gym_name)) BETWEEN 2 AND 100),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  radius_meters integer NOT NULL DEFAULT 200 CHECK (radius_meters BETWEEN 50 AND 1000),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.user_gym_locations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_gym_select_own ON public.user_gym_locations;
CREATE POLICY user_gym_select_own ON public.user_gym_locations
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_gym_insert_own ON public.user_gym_locations;
CREATE POLICY user_gym_insert_own ON public.user_gym_locations
  FOR INSERT WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_gym_update_own ON public.user_gym_locations;
CREATE POLICY user_gym_update_own ON public.user_gym_locations
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_gym_delete_own ON public.user_gym_locations;
CREATE POLICY user_gym_delete_own ON public.user_gym_locations
  FOR DELETE USING (auth.uid() = user_id);

-- 2) Novos campos de geolocalização na tabela challenges
ALTER TABLE public.challenges
  ADD COLUMN IF NOT EXISTS require_geo_checkin boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS geo_mode text NOT NULL DEFAULT 'own_gym',
  ADD COLUMN IF NOT EXISTS geo_gym_name text,
  ADD COLUMN IF NOT EXISTS geo_latitude double precision,
  ADD COLUMN IF NOT EXISTS geo_longitude double precision,
  ADD COLUMN IF NOT EXISTS geo_radius_meters integer NOT NULL DEFAULT 200;

ALTER TABLE public.challenges DROP CONSTRAINT IF EXISTS challenges_geo_mode_check;
ALTER TABLE public.challenges ADD CONSTRAINT challenges_geo_mode_check
  CHECK (geo_mode IN ('own_gym', 'shared_gym'));

ALTER TABLE public.challenges DROP CONSTRAINT IF EXISTS challenges_geo_lat_check;
ALTER TABLE public.challenges ADD CONSTRAINT challenges_geo_lat_check
  CHECK (geo_latitude IS NULL OR (geo_latitude BETWEEN -90 AND 90));

ALTER TABLE public.challenges DROP CONSTRAINT IF EXISTS challenges_geo_lng_check;
ALTER TABLE public.challenges ADD CONSTRAINT challenges_geo_lng_check
  CHECK (geo_longitude IS NULL OR (geo_longitude BETWEEN -180 AND 180));

ALTER TABLE public.challenges DROP CONSTRAINT IF EXISTS challenges_geo_radius_check;
ALTER TABLE public.challenges ADD CONSTRAINT challenges_geo_radius_check
  CHECK (geo_radius_meters BETWEEN 50 AND 1000);

ALTER TABLE public.challenges DROP CONSTRAINT IF EXISTS challenges_challenge_type_check;
ALTER TABLE public.challenges ADD CONSTRAINT challenges_challenge_type_check
  CHECK (challenge_type = ANY (ARRAY[
    'workouts_count'::text, 'cardio_count'::text, 'weekly_workouts'::text,
    'gym_checkin_week'::text,
    'protein_days'::text, 'food_streak'::text, 'calorie_days'::text,
    'activity_streak'::text, 'weekly_goals'::text, 'routine_days'::text
  ]));

ALTER TABLE public.social_notifications DROP CONSTRAINT IF EXISTS social_notifications_notification_type_check;
ALTER TABLE public.social_notifications ADD CONSTRAINT social_notifications_notification_type_check
  CHECK (notification_type = ANY (ARRAY[
    'friend_request'::text, 'friend_accepted'::text, 'challenge_invite'::text,
    'encouragement'::text, 'reaction'::text, 'challenge_ending'::text,
    'challenge_checkin'::text
  ]));

-- 3) Tabela de check-ins verificados por geolocalização (sem expor lat/lng brutas)
CREATE TABLE IF NOT EXISTS public.challenge_checkins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id uuid NOT NULL REFERENCES public.challenges(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  checkin_date date NOT NULL,
  gym_name text NOT NULL,
  distance_meters integer NOT NULL CHECK (distance_meters >= 0),
  accuracy_meters integer,
  verified boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (challenge_id, user_id, checkin_date)
);

CREATE INDEX IF NOT EXISTS idx_challenge_checkins_challenge_date
  ON public.challenge_checkins (challenge_id, checkin_date DESC);

ALTER TABLE public.challenge_checkins ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS challenge_checkins_select_member ON public.challenge_checkins;
CREATE POLICY challenge_checkins_select_member ON public.challenge_checkins
  FOR SELECT USING (public.social_is_challenge_member(challenge_id, auth.uid()));
