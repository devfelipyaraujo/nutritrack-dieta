-- 1) Distância Haversine em metros
CREATE OR REPLACE FUNCTION public._social_haversine_meters(
  lat1 double precision,
  lng1 double precision,
  lat2 double precision,
  lng2 double precision
)
RETURNS double precision
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $fn1$
  SELECT 2.0 * 6371000.0 * asin(
    LEAST(1.0, sqrt(
      power(sin(radians((lat2 - lat1) / 2.0)), 2) +
      cos(radians(lat1)) * cos(radians(lat2)) *
      power(sin(radians((lng2 - lng1) / 2.0)), 2)
    ))
  );
$fn1$;

-- 2) Progresso de desafio (conta check-ins GPS verificados quando require_geo_checkin = true)
CREATE OR REPLACE FUNCTION public._social_calc_challenge_progress(p_challenge public.challenges, p_user_id uuid)
RETURNS numeric
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn2$
DECLARE
  v_uas public.user_app_state;
  v_start text := to_char(p_challenge.start_date, 'YYYY-MM-DD');
  v_end text := to_char(p_challenge.end_date, 'YYYY-MM-DD');
  v_cal_goal numeric;
  v_prot_goal numeric;
  v_progress numeric := 0;
  v_dates date[];
  v_best_streak int := 0;
  v_cur_streak int := 0;
  v_prev date := NULL;
  v_d date;
BEGIN
  -- Desafios com check-in por geolocalização exigem check-ins verificados pelo servidor
  IF COALESCE(p_challenge.require_geo_checkin, false) OR p_challenge.challenge_type = 'gym_checkin_week' THEN
    SELECT count(DISTINCT checkin_date) INTO v_progress
    FROM public.challenge_checkins
    WHERE challenge_id = p_challenge.id
      AND user_id = p_user_id
      AND verified = true
      AND checkin_date >= p_challenge.start_date
      AND checkin_date <= p_challenge.end_date;
    RETURN LEAST(COALESCE(v_progress, 0), p_challenge.target_value);
  END IF;

  SELECT * INTO v_uas FROM public.user_app_state WHERE user_id = p_user_id;
  IF v_uas.user_id IS NULL THEN RETURN 0; END IF;

  v_cal_goal := NULLIF((v_uas.profile->>'caloriesGoal')::numeric, 0);
  v_prot_goal := NULLIF((v_uas.profile->>'proteinGoal')::numeric, 0);

  IF p_challenge.challenge_type IN ('workouts_count', 'weekly_workouts') THEN
    SELECT count(*) INTO v_progress FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k >= v_start AND k <= v_end
      AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false));
  ELSIF p_challenge.challenge_type = 'cardio_count' THEN
    SELECT count(*) INTO v_progress FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k >= v_start AND k <= v_end AND COALESCE((v->>'cardio')::boolean, false);
  ELSIF p_challenge.challenge_type IN ('protein_days', 'calorie_days', 'weekly_goals') THEN
    WITH valid_meals AS (
      SELECT m->>'date' AS dt,
        sum(COALESCE((m->'totals'->>'calories')::numeric, 0)) AS kcal,
        sum(COALESCE((m->'totals'->>'protein')::numeric, 0)) AS prot
      FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
      WHERE m->>'date' >= v_start AND m->>'date' <= v_end
        AND (m->>'createdAt' IS NULL OR (m->>'createdAt')::timestamptz <= ((m->>'date')::date + interval '3 days'))
      GROUP BY m->>'date'
    )
    SELECT CASE p_challenge.challenge_type
      WHEN 'protein_days' THEN COALESCE(count(*) FILTER (WHERE v_prot_goal IS NOT NULL AND prot >= v_prot_goal * 0.90), 0)
      WHEN 'calorie_days' THEN COALESCE(count(*) FILTER (WHERE v_cal_goal IS NOT NULL AND kcal BETWEEN v_cal_goal * 0.85 AND v_cal_goal * 1.10), 0)
      ELSE COALESCE(count(*) FILTER (WHERE (v_prot_goal IS NOT NULL AND prot >= v_prot_goal * 0.90) AND (v_cal_goal IS NOT NULL AND kcal BETWEEN v_cal_goal * 0.85 AND v_cal_goal * 1.10)), 0)
    END INTO v_progress FROM valid_meals;
  ELSIF p_challenge.challenge_type IN ('food_streak', 'activity_streak') THEN
    IF p_challenge.challenge_type = 'food_streak' THEN
      SELECT array_agg(DISTINCT (m->>'date')::date ORDER BY (m->>'date')::date ASC) INTO v_dates
      FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
      WHERE m->>'date' >= v_start AND m->>'date' <= v_end
        AND (m->>'createdAt' IS NULL OR (m->>'createdAt')::timestamptz <= ((m->>'date')::date + interval '3 days'));
    ELSE
      WITH act AS (
        SELECT DISTINCT (m->>'date')::date AS dt FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m WHERE m->>'date' >= v_start AND m->>'date' <= v_end
        UNION
        SELECT DISTINCT k::date AS dt FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
        WHERE k >= v_start AND k <= v_end AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
      )
      SELECT array_agg(dt ORDER BY dt ASC) INTO v_dates FROM act;
    END IF;
    IF v_dates IS NOT NULL THEN
      FOREACH v_d IN ARRAY v_dates LOOP
        IF v_prev IS NOT NULL AND v_d = v_prev + 1 THEN v_cur_streak := v_cur_streak + 1; ELSE v_cur_streak := 1; END IF;
        IF v_cur_streak > v_best_streak THEN v_best_streak := v_cur_streak; END IF;
        v_prev := v_d;
      END LOOP;
    END IF;
    v_progress := v_best_streak;
  ELSIF p_challenge.challenge_type = 'routine_days' THEN
    WITH act AS (
      SELECT DISTINCT (m->>'date')::date AS dt FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m WHERE m->>'date' >= v_start AND m->>'date' <= v_end
      UNION
      SELECT DISTINCT k::date AS dt FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
      WHERE k >= v_start AND k <= v_end AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
    )
    SELECT count(*) INTO v_progress FROM act;
  END IF;

  RETURN LEAST(COALESCE(v_progress, 0), p_challenge.target_value);
END;
$fn2$;

-- 3) Obter e salvar Minha Academia (privado do próprio usuário)
CREATE OR REPLACE FUNCTION public.social_get_my_gym()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn3$
DECLARE
  v_uid uuid := auth.uid();
  v_rec public.user_gym_locations;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT * INTO v_rec FROM public.user_gym_locations WHERE user_id = v_uid;
  IF v_rec.user_id IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'gym_name', v_rec.gym_name,
    'latitude', v_rec.latitude,
    'longitude', v_rec.longitude,
    'radius_meters', v_rec.radius_meters,
    'updated_at', v_rec.updated_at
  );
END;
$fn3$;

CREATE OR REPLACE FUNCTION public.social_save_my_gym(
  p_gym_name text,
  p_latitude double precision,
  p_longitude double precision,
  p_radius_meters integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn4$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := left(trim(COALESCE(p_gym_name, '')), 100);
  v_radius integer := LEAST(1000, GREATEST(50, COALESCE(p_radius_meters, 200)));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF char_length(v_name) < 2 THEN RAISE EXCEPTION 'Informe o nome da sua academia (mínimo 2 caracteres).'; END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL OR p_latitude < -90 OR p_latitude > 90 OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Coordenadas GPS inválidas.';
  END IF;

  INSERT INTO public.user_gym_locations (user_id, gym_name, latitude, longitude, radius_meters, updated_at)
  VALUES (v_uid, v_name, p_latitude, p_longitude, v_radius, now())
  ON CONFLICT (user_id) DO UPDATE SET
    gym_name = EXCLUDED.gym_name,
    latitude = EXCLUDED.latitude,
    longitude = EXCLUDED.longitude,
    radius_meters = EXCLUDED.radius_meters,
    updated_at = now();

  RETURN jsonb_build_object(
    'gym_name', v_name,
    'latitude', p_latitude,
    'longitude', p_longitude,
    'radius_meters', v_radius
  );
END;
$fn4$;

-- 4) Realizar check-in por geolocalização (validação server-side anti-fraude)
CREATE OR REPLACE FUNCTION public.social_challenge_geo_checkin(
  p_challenge_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_meters integer DEFAULT NULL,
  p_local_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn5$
DECLARE
  v_uid uuid := auth.uid();
  v_ch public.challenges;
  v_gym public.user_gym_locations;
  v_target_lat double precision;
  v_target_lng double precision;
  v_target_name text;
  v_radius integer;
  v_dist double precision;
  v_allowed double precision;
  v_checkin_date date := COALESCE(p_local_date, current_date);
  v_prog numeric;
  v_my_name text;
  v_other uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL OR p_latitude < -90 OR p_latitude > 90 OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Coordenadas GPS inválidas.';
  END IF;
  IF v_checkin_date < current_date - 1 OR v_checkin_date > current_date + 1 THEN
    RAISE EXCEPTION 'Data de check-in inválida (não é permitido check-in retroativo).';
  END IF;

  SELECT * INTO v_ch FROM public.challenges WHERE id = p_challenge_id;
  IF v_ch.id IS NULL THEN RAISE EXCEPTION 'Desafio não encontrado.'; END IF;
  IF v_ch.status <> 'active' THEN RAISE EXCEPTION 'Este desafio não está mais ativo.'; END IF;
  IF NOT (COALESCE(v_ch.require_geo_checkin, false) OR v_ch.challenge_type = 'gym_checkin_week') THEN
    RAISE EXCEPTION 'Este desafio não utiliza check-in por geolocalização.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.challenge_participants
    WHERE challenge_id = p_challenge_id AND user_id = v_uid AND status = 'accepted'
  ) THEN
    RAISE EXCEPTION 'Você precisa aceitar o desafio antes de fazer check-in.';
  END IF;

  IF v_checkin_date < v_ch.start_date OR v_checkin_date > v_ch.end_date THEN
    RAISE EXCEPTION 'O check-in só pode ser feito durante o período do desafio (% até %).', to_char(v_ch.start_date, 'DD/MM'), to_char(v_ch.end_date, 'DD/MM');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.challenge_checkins
    WHERE challenge_id = p_challenge_id AND user_id = v_uid AND checkin_date = v_checkin_date
  ) THEN
    RAISE EXCEPTION 'Você já realizou check-in hoje neste desafio!';
  END IF;

  IF v_ch.geo_mode = 'shared_gym' AND v_ch.geo_latitude IS NOT NULL AND v_ch.geo_longitude IS NOT NULL THEN
    v_target_lat := v_ch.geo_latitude;
    v_target_lng := v_ch.geo_longitude;
    v_target_name := COALESCE(NULLIF(trim(v_ch.geo_gym_name), ''), 'Academia do desafio');
    v_radius := COALESCE(v_ch.geo_radius_meters, 200);
  ELSE
    SELECT * INTO v_gym FROM public.user_gym_locations WHERE user_id = v_uid;
    IF v_gym.user_id IS NULL THEN
      RAISE EXCEPTION 'Cadastre primeiro "Minha Academia" no topo da aba Desafios para validar o check-in por GPS.';
    END IF;
    v_target_lat := v_gym.latitude;
    v_target_lng := v_gym.longitude;
    v_target_name := v_gym.gym_name;
    v_radius := GREATEST(COALESCE(v_ch.geo_radius_meters, 200), COALESCE(v_gym.radius_meters, 200));
  END IF;

  v_dist := public._social_haversine_meters(p_latitude, p_longitude, v_target_lat, v_target_lng);
  v_allowed := v_radius + LEAST(GREATEST(COALESCE(p_accuracy_meters, 0), 0), 100);

  IF v_dist > v_allowed THEN
    RAISE EXCEPTION 'Você está a % m de "%" (raio permitido: % m). Aproxime-se da academia para validar o check-in.',
      round(v_dist)::int, v_target_name, v_radius;
  END IF;

  INSERT INTO public.challenge_checkins (challenge_id, user_id, checkin_date, gym_name, distance_meters, accuracy_meters, verified)
  VALUES (p_challenge_id, v_uid, v_checkin_date, v_target_name, round(v_dist)::int, p_accuracy_meters, true);

  v_prog := public._social_calc_challenge_progress(v_ch, v_uid);
  UPDATE public.challenge_participants
  SET progress = v_prog,
      completed_at = CASE WHEN v_prog >= v_ch.target_value THEN COALESCE(completed_at, now()) ELSE NULL END
  WHERE challenge_id = p_challenge_id AND user_id = v_uid;

  SELECT display_name INTO v_my_name FROM public.profiles WHERE id = v_uid;
  FOR v_other IN
    SELECT user_id FROM public.challenge_participants
    WHERE challenge_id = p_challenge_id AND status = 'accepted' AND user_id <> v_uid
  LOOP
    INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
    VALUES (
      v_other, v_uid, 'challenge_checkin', p_challenge_id,
      '📍 ' || COALESCE(v_my_name, 'Seu amigo') || ' fez check-in verificado na academia no desafio "' || v_ch.title || '" (' || v_prog || '/' || v_ch.target_value || ')!'
    );
  END LOOP;

  RETURN jsonb_build_object(
    'verified', true,
    'gym_name', v_target_name,
    'distance_meters', round(v_dist)::int,
    'progress', v_prog,
    'target_value', v_ch.target_value,
    'completed', (v_prog >= v_ch.target_value)
  );
END;
$fn5$;
