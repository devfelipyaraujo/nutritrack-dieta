DROP FUNCTION IF EXISTS public.social_create_challenge(text, text, text, integer, date, date, uuid[]);

CREATE OR REPLACE FUNCTION public.social_create_challenge(
  p_title text,
  p_description text,
  p_challenge_type text,
  p_target_value integer,
  p_start_date date,
  p_end_date date,
  p_invite_user_ids uuid[] DEFAULT ARRAY[]::uuid[],
  p_require_geo_checkin boolean DEFAULT false,
  p_geo_mode text DEFAULT 'own_gym',
  p_geo_gym_name text DEFAULT NULL,
  p_geo_latitude double precision DEFAULT NULL,
  p_geo_longitude double precision DEFAULT NULL,
  p_geo_radius_meters integer DEFAULT 200
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn1$
DECLARE
  v_uid uuid := auth.uid();
  v_cid uuid;
  v_creator_name text;
  v_invitee uuid;
  v_ch public.challenges;
  v_req_geo boolean := COALESCE(p_require_geo_checkin, false) OR (p_challenge_type = 'gym_checkin_week');
  v_geo_mode text := CASE WHEN p_geo_mode = 'shared_gym' THEN 'shared_gym' ELSE 'own_gym' END;
  v_geo_radius integer := LEAST(1000, GREATEST(50, COALESCE(p_geo_radius_meters, 200)));
  v_geo_name text := NULLIF(left(trim(COALESCE(p_geo_gym_name, '')), 100), '');
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid) THEN RAISE EXCEPTION 'Crie seu perfil social antes de criar desafios.'; END IF;
  IF p_end_date < p_start_date THEN RAISE EXCEPTION 'A data final deve ser igual ou posterior à data inicial.'; END IF;
  IF p_start_date < current_date - 1 THEN RAISE EXCEPTION 'Não é permitido criar desafios com data retroativa para manipular resultados.'; END IF;

  IF v_req_geo AND v_geo_mode = 'shared_gym' THEN
    IF p_geo_latitude IS NULL OR p_geo_longitude IS NULL THEN
      RAISE EXCEPTION 'Para academia única compartilhada, capture a localização da academia antes de criar o desafio.';
    END IF;
    IF v_geo_name IS NULL THEN
      v_geo_name := 'Academia do desafio';
    END IF;
  END IF;

  INSERT INTO public.challenges (
    creator_id, title, description, challenge_type, target_value, start_date, end_date, status,
    require_geo_checkin, geo_mode, geo_gym_name, geo_latitude, geo_longitude, geo_radius_meters
  )
  VALUES (
    v_uid, trim(p_title), left(trim(COALESCE(p_description, '')), 300), p_challenge_type, p_target_value, p_start_date, p_end_date, 'active',
    v_req_geo,
    CASE WHEN v_req_geo THEN v_geo_mode ELSE 'own_gym' END,
    CASE WHEN v_req_geo AND v_geo_mode = 'shared_gym' THEN v_geo_name ELSE NULL END,
    CASE WHEN v_req_geo AND v_geo_mode = 'shared_gym' THEN p_geo_latitude ELSE NULL END,
    CASE WHEN v_req_geo AND v_geo_mode = 'shared_gym' THEN p_geo_longitude ELSE NULL END,
    v_geo_radius
  )
  RETURNING * INTO v_ch;
  v_cid := v_ch.id;

  INSERT INTO public.challenge_participants (challenge_id, user_id, status, progress, joined_at)
  VALUES (v_cid, v_uid, 'accepted', public._social_calc_challenge_progress(v_ch, v_uid), now());

  SELECT display_name INTO v_creator_name FROM public.profiles WHERE id = v_uid;
  IF p_invite_user_ids IS NOT NULL THEN
    FOREACH v_invitee IN ARRAY p_invite_user_ids LOOP
      IF v_invitee IS NOT NULL AND v_invitee <> v_uid AND public.social_are_friends(v_uid, v_invitee) AND NOT public.social_is_blocked(v_uid, v_invitee) THEN
        INSERT INTO public.challenge_participants (challenge_id, user_id, status) VALUES (v_cid, v_invitee, 'invited') ON CONFLICT (challenge_id, user_id) DO NOTHING;
        INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
        VALUES (
          v_invitee, v_uid, 'challenge_invite', v_cid,
          COALESCE(v_creator_name, 'Seu amigo') || ' convidou você para o desafio "' || trim(p_title) || '"' ||
          CASE WHEN v_req_geo THEN ' (com check-in GPS na academia 📍).' ELSE '.' END
        );
      END IF;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('id', v_cid, 'status', 'active', 'require_geo_checkin', v_req_geo);
END;
$fn1$;

CREATE OR REPLACE FUNCTION public.social_get_my_challenges()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $fn2$
DECLARE
  v_uid uuid := auth.uid();
  v_ch public.challenges;
  v_part record;
  v_prog numeric;
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;

  FOR v_ch IN
    SELECT c.* FROM public.challenges c
    JOIN public.challenge_participants cp ON cp.challenge_id = c.id
    WHERE cp.user_id = v_uid AND cp.status IN ('invited', 'accepted') AND c.status = 'active'
  LOOP
    FOR v_part IN SELECT user_id FROM public.challenge_participants WHERE challenge_id = v_ch.id AND status = 'accepted' LOOP
      v_prog := public._social_calc_challenge_progress(v_ch, v_part.user_id);
      UPDATE public.challenge_participants SET progress = v_prog,
        completed_at = CASE WHEN v_prog >= v_ch.target_value THEN COALESCE(completed_at, now()) ELSE NULL END
      WHERE challenge_id = v_ch.id AND user_id = v_part.user_id;
    END LOOP;

    IF v_ch.end_date >= current_date AND v_ch.end_date <= current_date + 2 THEN
      IF NOT EXISTS (SELECT 1 FROM public.social_notifications WHERE user_id = v_uid AND notification_type = 'challenge_ending' AND reference_id = v_ch.id) THEN
        INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
        VALUES (v_uid, NULL, 'challenge_ending', v_ch.id, 'O desafio "' || v_ch.title || '" termina em breve (' || to_char(v_ch.end_date, 'DD/MM') || ')!');
      END IF;
    END IF;

    IF v_ch.end_date < current_date THEN
      UPDATE public.challenges SET status = 'completed' WHERE id = v_ch.id;
    END IF;
  END LOOP;

  SELECT COALESCE(jsonb_agg(row_to_json(row_ch) ORDER BY row_ch.created_at DESC), '[]'::jsonb) INTO v_res
  FROM (
    SELECT c.id, c.creator_id, c.title, c.description, c.challenge_type, c.target_value,
      to_char(c.start_date, 'YYYY-MM-DD') AS start_date, to_char(c.end_date, 'YYYY-MM-DD') AS end_date,
      GREATEST(0, (c.end_date - current_date))::int AS days_remaining, c.status, c.created_at,
      COALESCE(c.require_geo_checkin, false) AS require_geo_checkin,
      COALESCE(c.geo_mode, 'own_gym') AS geo_mode,
      c.geo_gym_name,
      COALESCE(c.geo_radius_meters, 200) AS geo_radius_meters,
      EXISTS (
        SELECT 1 FROM public.challenge_checkins cc
        WHERE cc.challenge_id = c.id AND cc.user_id = v_uid AND cc.checkin_date = current_date
      ) AS checked_in_today,
      my_cp.status AS my_status, my_cp.progress AS my_progress, my_cp.completed_at AS my_completed_at,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'user_id', cp.user_id, 'username', p.username, 'display_name', p.display_name, 'avatar_url', p.avatar_url,
          'status', cp.status, 'progress', cp.progress,
          'pct', LEAST(100, round((cp.progress / GREATEST(c.target_value, 1)::numeric) * 100, 1)),
          'completed_at', cp.completed_at,
          'checkins_count', (
            SELECT count(*) FROM public.challenge_checkins cc2
            WHERE cc2.challenge_id = c.id AND cc2.user_id = cp.user_id AND cc2.verified = true
          )
        ) ORDER BY cp.progress DESC, p.display_name ASC), '[]'::jsonb)
        FROM public.challenge_participants cp JOIN public.profiles p ON p.id = cp.user_id
        WHERE cp.challenge_id = c.id AND cp.status IN ('accepted', 'invited')
      ) AS participants,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'id', cc.id,
          'user_id', cc.user_id,
          'display_name', p2.display_name,
          'checkin_date', to_char(cc.checkin_date, 'YYYY-MM-DD'),
          'gym_name', cc.gym_name,
          'distance_meters', cc.distance_meters,
          'created_at', cc.created_at
        ) ORDER BY cc.created_at DESC), '[]'::jsonb)
        FROM (
          SELECT * FROM public.challenge_checkins
          WHERE challenge_id = c.id AND verified = true
          ORDER BY created_at DESC
          LIMIT 8
        ) cc
        JOIN public.profiles p2 ON p2.id = cc.user_id
      ) AS recent_checkins
    FROM public.challenges c
    JOIN public.challenge_participants my_cp ON my_cp.challenge_id = c.id AND my_cp.user_id = v_uid
    WHERE my_cp.status IN ('invited', 'accepted')
  ) row_ch;

  RETURN v_res;
END;
$fn2$;
