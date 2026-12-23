CREATE OR REPLACE FUNCTION public._social_calc_challenge_progress(
  p_challenge public.challenges,
  p_user_id uuid
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn1$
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
$fn1$;

REVOKE ALL ON FUNCTION public._social_calc_challenge_progress(public.challenges, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.social_create_challenge(
  p_title text, p_description text, p_challenge_type text, p_target_value int, p_start_date date, p_end_date date, p_invite_user_ids uuid[] DEFAULT ARRAY[]::uuid[]
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn2$
DECLARE
  v_uid uuid := auth.uid(); v_cid uuid; v_creator_name text; v_invitee uuid; v_ch public.challenges;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid) THEN RAISE EXCEPTION 'Crie seu perfil social antes de criar desafios.'; END IF;
  IF p_end_date < p_start_date THEN RAISE EXCEPTION 'A data final deve ser igual ou posterior à data inicial.'; END IF;
  IF p_start_date < current_date - 1 THEN RAISE EXCEPTION 'Não é permitido criar desafios com data retroativa para manipular resultados.'; END IF;

  INSERT INTO public.challenges (creator_id, title, description, challenge_type, target_value, start_date, end_date, status)
  VALUES (v_uid, trim(p_title), left(trim(COALESCE(p_description, '')), 300), p_challenge_type, p_target_value, p_start_date, p_end_date, 'active')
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
        VALUES (v_invitee, v_uid, 'challenge_invite', v_cid, COALESCE(v_creator_name, 'Seu amigo') || ' convidou você para o desafio "' || trim(p_title) || '".');
      END IF;
    END LOOP;
  END IF;
  RETURN jsonb_build_object('id', v_cid, 'status', 'active');
END;
$fn2$;

CREATE OR REPLACE FUNCTION public.social_respond_challenge(p_challenge_id uuid, p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn3$
DECLARE v_uid uuid := auth.uid(); v_ch public.challenges; v_prog numeric := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT * INTO v_ch FROM public.challenges WHERE id = p_challenge_id;
  IF v_ch.id IS NULL THEN RAISE EXCEPTION 'Desafio não encontrado.'; END IF;
  IF v_ch.status <> 'active' THEN RAISE EXCEPTION 'Este desafio não está mais ativo.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.challenge_participants WHERE challenge_id = p_challenge_id AND user_id = v_uid) THEN
    RAISE EXCEPTION 'Você não foi convidado para este desafio.';
  END IF;
  IF p_accept THEN
    v_prog := public._social_calc_challenge_progress(v_ch, v_uid);
    UPDATE public.challenge_participants SET status = 'accepted', joined_at = COALESCE(joined_at, now()), progress = v_prog,
      completed_at = CASE WHEN v_prog >= v_ch.target_value THEN COALESCE(completed_at, now()) ELSE NULL END
    WHERE challenge_id = p_challenge_id AND user_id = v_uid;
    RETURN jsonb_build_object('status', 'accepted', 'progress', v_prog);
  ELSE
    UPDATE public.challenge_participants SET status = 'rejected' WHERE challenge_id = p_challenge_id AND user_id = v_uid;
    RETURN jsonb_build_object('status', 'rejected');
  END IF;
END;
$fn3$;

CREATE OR REPLACE FUNCTION public.social_cancel_challenge(p_challenge_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn4$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  UPDATE public.challenges SET status = 'cancelled' WHERE id = p_challenge_id AND creator_id = v_uid AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Desafio não encontrado ou sem permissão para cancelar.'; END IF;
  RETURN jsonb_build_object('status', 'cancelled');
END;
$fn4$;

CREATE OR REPLACE FUNCTION public.social_get_my_challenges()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn5$
DECLARE v_uid uuid := auth.uid(); v_ch public.challenges; v_part record; v_prog numeric; v_res jsonb;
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
      my_cp.status AS my_status, my_cp.progress AS my_progress, my_cp.completed_at AS my_completed_at,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'user_id', cp.user_id, 'username', p.username, 'display_name', p.display_name, 'avatar_url', p.avatar_url,
          'status', cp.status, 'progress', cp.progress,
          'pct', LEAST(100, round((cp.progress / GREATEST(c.target_value, 1)::numeric) * 100, 1)),
          'completed_at', cp.completed_at
        ) ORDER BY cp.progress DESC, p.display_name ASC), '[]'::jsonb)
        FROM public.challenge_participants cp JOIN public.profiles p ON p.id = cp.user_id
        WHERE cp.challenge_id = c.id AND cp.status IN ('accepted', 'invited')
      ) AS participants
    FROM public.challenges c
    JOIN public.challenge_participants my_cp ON my_cp.challenge_id = c.id AND my_cp.user_id = v_uid
    WHERE my_cp.status IN ('invited', 'accepted')
  ) row_ch;

  RETURN v_res;
END;
$fn5$;

REVOKE ALL ON FUNCTION public.social_create_challenge(text, text, text, int, date, date, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_respond_challenge(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_cancel_challenge(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_my_challenges() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_create_challenge(text, text, text, int, date, date, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_respond_challenge(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_cancel_challenge(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_my_challenges() TO authenticated;
