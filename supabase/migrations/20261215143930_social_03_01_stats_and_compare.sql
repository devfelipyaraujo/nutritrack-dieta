CREATE OR REPLACE FUNCTION public._social_compute_user_metrics(
  p_user_id uuid,
  p_days int DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn1$
DECLARE
  v_days int := CASE WHEN p_days IN (7, 30, 90) THEN p_days ELSE 30 END;
  v_since date := current_date - (v_days - 1);
  v_since_str text := to_char(v_since, 'YYYY-MM-DD');
  v_uas public.user_app_state;
  v_cal_goal numeric;
  v_prot_goal numeric;
  v_current_weight numeric;
  v_initial_weight numeric;
  v_body_fat numeric;
  v_delta_7 numeric;
  v_delta_30 numeric;
  v_delta_90 numeric;
  v_weight_series jsonb;
  v_days_logged int := 0;
  v_avg_cal numeric;
  v_avg_prot numeric;
  v_avg_carb numeric;
  v_avg_fat numeric;
  v_days_hit_cal int := 0;
  v_days_hit_prot int := 0;
  v_nut_adherence numeric;
  v_total_workouts int := 0;
  v_strength_count int := 0;
  v_cardio_count int := 0;
  v_weekly_freq numeric;
  v_recent_workouts jsonb;
  v_top_loads jsonb;
  v_active_days_set date[];
  v_streak int := 0;
  v_cur date := current_date;
  v_days_with_workout int := 0;
  v_logging_freq_pct numeric;
  v_weekly_goals_pct numeric;
BEGIN
  SELECT * INTO v_uas FROM public.user_app_state WHERE user_id = p_user_id;
  IF v_uas.user_id IS NULL THEN
    RETURN jsonb_build_object(
      'body', jsonb_build_object('currentWeight', null, 'initialWeight', null, 'weightDelta7d', null, 'weightDelta30d', null, 'weightDelta90d', null, 'bodyFatPct', null, 'weightSeries', '[]'::jsonb),
      'nutrition', jsonb_build_object('avgCalories', null, 'calorieGoal', null, 'avgProtein', null, 'proteinGoal', null, 'avgCarbs', null, 'avgFat', null, 'daysLogged', 0, 'daysHitCalories', 0, 'daysHitProtein', 0, 'adherencePct', null),
      'training', jsonb_build_object('totalWorkouts', 0, 'strengthSessions', 0, 'cardioSessions', 0, 'weeklyFrequency', 0, 'recentWorkouts', '[]'::jsonb, 'topLoads', '[]'::jsonb),
      'consistency', jsonb_build_object('activeStreakDays', 0, 'daysWithFoodLog', 0, 'daysWithWorkout', 0, 'loggingFrequencyPct', 0, 'weeklyGoalsMetPct', null)
    );
  END IF;

  v_cal_goal := NULLIF((v_uas.profile->>'caloriesGoal')::numeric, 0);
  v_prot_goal := NULLIF((v_uas.profile->>'proteinGoal')::numeric, 0);

  WITH w_all AS (
    SELECT (w->>'date')::date AS dt, (w->>'weight')::numeric AS wt, NULLIF(w->>'bodyFat', '')::numeric AS bf
    FROM jsonb_array_elements(COALESCE(v_uas.weights, '[]'::jsonb)) w
    WHERE w->>'date' ~ '^\d{4}-\d{2}-\d{2}$' AND (w->>'weight') IS NOT NULL
    ORDER BY dt ASC
  )
  SELECT
    (SELECT wt FROM w_all ORDER BY dt DESC LIMIT 1),
    (SELECT wt FROM w_all ORDER BY dt ASC LIMIT 1),
    (SELECT bf FROM w_all WHERE bf IS NOT NULL ORDER BY dt DESC LIMIT 1),
    (SELECT CASE WHEN count(*) >= 2 THEN round(((array_agg(wt ORDER BY dt DESC))[1] - (array_agg(wt ORDER BY dt ASC))[1])::numeric, 2) END FROM w_all WHERE dt >= current_date - 6),
    (SELECT CASE WHEN count(*) >= 2 THEN round(((array_agg(wt ORDER BY dt DESC))[1] - (array_agg(wt ORDER BY dt ASC))[1])::numeric, 2) END FROM w_all WHERE dt >= current_date - 29),
    (SELECT CASE WHEN count(*) >= 2 THEN round(((array_agg(wt ORDER BY dt DESC))[1] - (array_agg(wt ORDER BY dt ASC))[1])::numeric, 2) END FROM w_all WHERE dt >= current_date - 89),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('date', to_char(dt, 'YYYY-MM-DD'), 'weight', wt) ORDER BY dt ASC) FROM w_all WHERE dt >= v_since), '[]'::jsonb)
  INTO v_current_weight, v_initial_weight, v_body_fat, v_delta_7, v_delta_30, v_delta_90, v_weight_series;

  IF v_current_weight IS NULL THEN
    v_current_weight := NULLIF((v_uas.profile->>'weight')::numeric, 0);
  END IF;

  WITH daily_meals AS (
    SELECT m->>'date' AS dt,
      sum(COALESCE((m->'totals'->>'calories')::numeric, 0)) AS kcal,
      sum(COALESCE((m->'totals'->>'protein')::numeric, 0)) AS prot,
      sum(COALESCE((m->'totals'->>'carbs')::numeric, 0)) AS carbs,
      sum(COALESCE((m->'totals'->>'fat')::numeric, 0)) AS fat
    FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
    WHERE m->>'date' >= v_since_str AND m->>'date' <= to_char(current_date, 'YYYY-MM-DD')
    GROUP BY m->>'date'
  )
  SELECT
    count(*)::int,
    CASE WHEN count(*) > 0 THEN round(avg(kcal)::numeric, 1) END,
    CASE WHEN count(*) > 0 THEN round(avg(prot)::numeric, 1) END,
    CASE WHEN count(*) > 0 THEN round(avg(carbs)::numeric, 1) END,
    CASE WHEN count(*) > 0 THEN round(avg(fat)::numeric, 1) END,
    CASE WHEN v_cal_goal IS NOT NULL THEN count(*) FILTER (WHERE kcal BETWEEN v_cal_goal * 0.85 AND v_cal_goal * 1.10)::int ELSE 0 END,
    CASE WHEN v_prot_goal IS NOT NULL THEN count(*) FILTER (WHERE prot >= v_prot_goal * 0.90)::int ELSE 0 END
  INTO v_days_logged, v_avg_cal, v_avg_prot, v_avg_carb, v_avg_fat, v_days_hit_cal, v_days_hit_prot
  FROM daily_meals;

  IF v_days_logged > 0 AND (v_cal_goal IS NOT NULL OR v_prot_goal IS NOT NULL) THEN
    v_nut_adherence := round(((v_days_hit_cal + v_days_hit_prot)::numeric / (v_days_logged * 2.0)) * 100, 1);
  END IF;

  WITH wk AS (
    SELECT k AS dt,
      COALESCE((v->>'strength')::boolean, false) AS has_strength,
      COALESCE((v->>'cardio')::boolean, false) AS has_cardio,
      NULLIF(v->>'strengthMin', '')::numeric AS strength_min,
      NULLIF(v->>'cardioKm', '')::numeric AS cardio_km
    FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k >= v_since_str AND k <= to_char(current_date, 'YYYY-MM-DD')
      AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
  )
  SELECT count(*)::int, count(*) FILTER (WHERE has_strength)::int, count(*) FILTER (WHERE has_cardio)::int,
    COALESCE(jsonb_agg(jsonb_build_object('date', dt, 'strength', has_strength, 'cardio', has_cardio, 'strengthMin', strength_min, 'cardioKm', cardio_km) ORDER BY dt DESC), '[]'::jsonb)
  INTO v_days_with_workout, v_strength_count, v_cardio_count, v_recent_workouts
  FROM wk;

  v_total_workouts := v_strength_count + v_cardio_count;
  v_weekly_freq := round((v_days_with_workout::numeric / GREATEST(v_days / 7.0, 1.0)), 1);

  WITH ex_loads AS (
    SELECT ex->>'namePt' AS ex_name, (s->>'date') AS dt, max(COALESCE((st->>'weightKg')::numeric, 0)) AS max_kg
    FROM jsonb_array_elements(COALESCE(v_uas.strength_sessions, '[]'::jsonb)) s,
         jsonb_array_elements(COALESCE(s->'exercises', '[]'::jsonb)) ex,
         jsonb_array_elements(COALESCE(ex->'sets', '[]'::jsonb)) st
    WHERE s->>'date' >= v_since_str AND COALESCE((st->>'weightKg')::numeric, 0) > 0
    GROUP BY ex->>'namePt', s->>'date'
  ),
  ex_summary AS (
    SELECT ex_name, max(max_kg) AS best_kg,
      (array_agg(max_kg ORDER BY dt ASC))[1] AS first_kg,
      (array_agg(max_kg ORDER BY dt DESC))[1] AS last_kg,
      count(*) AS sessions
    FROM ex_loads WHERE ex_name IS NOT NULL AND ex_name <> ''
    GROUP BY ex_name ORDER BY sessions DESC, best_kg DESC LIMIT 5
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('exercise', ex_name, 'bestKg', best_kg, 'firstKg', first_kg, 'lastKg', last_kg, 'deltaKg', round((last_kg - first_kg)::numeric, 1), 'sessions', sessions)), '[]'::jsonb)
  INTO v_top_loads FROM ex_summary;

  WITH active_dates AS (
    SELECT DISTINCT (m->>'date')::date AS dt FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
    WHERE m->>'date' ~ '^\d{4}-\d{2}-\d{2}$' AND (m->>'date')::date <= current_date
    UNION
    SELECT DISTINCT k::date AS dt FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k ~ '^\d{4}-\d{2}-\d{2}$' AND k::date <= current_date
      AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
  )
  SELECT array_agg(dt ORDER BY dt DESC) INTO v_active_days_set FROM active_dates;

  IF v_active_days_set IS NOT NULL THEN
    IF NOT (v_cur = ANY(v_active_days_set)) AND ((v_cur - 1) = ANY(v_active_days_set)) THEN v_cur := v_cur - 1; END IF;
    WHILE v_cur = ANY(v_active_days_set) LOOP v_streak := v_streak + 1; v_cur := v_cur - 1; END LOOP;
  END IF;

  v_logging_freq_pct := round((v_days_logged::numeric / v_days::numeric) * 100, 1);
  v_weekly_goals_pct := v_nut_adherence;

  RETURN jsonb_build_object(
    'body', jsonb_build_object('currentWeight', v_current_weight, 'initialWeight', v_initial_weight, 'weightDelta7d', v_delta_7, 'weightDelta30d', v_delta_30, 'weightDelta90d', v_delta_90, 'bodyFatPct', v_body_fat, 'weightSeries', v_weight_series),
    'nutrition', jsonb_build_object('avgCalories', v_avg_cal, 'calorieGoal', v_cal_goal, 'avgProtein', v_avg_prot, 'proteinGoal', v_prot_goal, 'avgCarbs', v_avg_carb, 'avgFat', v_avg_fat, 'daysLogged', v_days_logged, 'daysHitCalories', v_days_hit_cal, 'daysHitProtein', v_days_hit_prot, 'adherencePct', v_nut_adherence),
    'training', jsonb_build_object('totalWorkouts', v_total_workouts, 'strengthSessions', v_strength_count, 'cardioSessions', v_cardio_count, 'weeklyFrequency', v_weekly_freq, 'recentWorkouts', v_recent_workouts, 'topLoads', v_top_loads),
    'consistency', jsonb_build_object('activeStreakDays', v_streak, 'daysWithFoodLog', v_days_logged, 'daysWithWorkout', v_days_with_workout, 'loggingFrequencyPct', v_logging_freq_pct, 'weeklyGoalsMetPct', v_weekly_goals_pct)
  );
END;
$fn1$;

REVOKE ALL ON FUNCTION public._social_compute_user_metrics(uuid, int) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.social_get_friend_stats(p_friend_id uuid, p_days int DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn2$
DECLARE
  v_uid uuid := auth.uid();
  v_days int := CASE WHEN p_days IN (7, 30, 90) THEN p_days ELSE 30 END;
  v_profile public.profiles;
  v_allow_body boolean; v_allow_nut boolean; v_allow_train boolean; v_allow_cons boolean;
  v_metrics jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_friend_id IS NULL OR p_friend_id = v_uid THEN RAISE EXCEPTION 'Selecione um amigo válido.'; END IF;
  IF NOT public.social_are_friends(v_uid, p_friend_id) OR public.social_is_blocked(v_uid, p_friend_id) THEN
    RAISE EXCEPTION 'Acesso negado: você precisa ser amigo ativo deste usuário.';
  END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = p_friend_id;
  IF v_profile.id IS NULL THEN RAISE EXCEPTION 'Perfil social não encontrado.'; END IF;

  v_allow_body := COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = p_friend_id AND category = 'body'), false);
  v_allow_nut := COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = p_friend_id AND category = 'nutrition'), false);
  v_allow_train := COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = p_friend_id AND category = 'training'), false);
  v_allow_cons := COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = p_friend_id AND category = 'consistency'), false);
  v_metrics := public._social_compute_user_metrics(p_friend_id, v_days);

  RETURN jsonb_build_object(
    'periodDays', v_days,
    'profile', jsonb_build_object('id', v_profile.id, 'username', v_profile.username, 'display_name', v_profile.display_name, 'avatar_url', v_profile.avatar_url, 'bio', v_profile.bio, 'fitness_goal', v_profile.fitness_goal, 'created_at', v_profile.created_at),
    'permissions', jsonb_build_object('body', v_allow_body, 'nutrition', v_allow_nut, 'training', v_allow_train, 'consistency', v_allow_cons),
    'body', CASE WHEN v_allow_body THEN v_metrics->'body' ELSE NULL END,
    'nutrition', CASE WHEN v_allow_nut THEN v_metrics->'nutrition' ELSE NULL END,
    'training', CASE WHEN v_allow_train THEN v_metrics->'training' ELSE NULL END,
    'consistency', CASE WHEN v_allow_cons THEN v_metrics->'consistency' ELSE NULL END
  );
END;
$fn2$;

CREATE OR REPLACE FUNCTION public.social_compare_friends(p_friend_id uuid, p_days int DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn3$
DECLARE
  v_uid uuid := auth.uid();
  v_days int := CASE WHEN p_days IN (7, 30, 90) THEN p_days ELSE 30 END;
  v_me_profile public.profiles;
  v_me_metrics jsonb;
  v_friend_data jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  v_friend_data := public.social_get_friend_stats(p_friend_id, v_days);
  SELECT * INTO v_me_profile FROM public.profiles WHERE id = v_uid;
  v_me_metrics := public._social_compute_user_metrics(v_uid, v_days);

  RETURN jsonb_build_object(
    'periodDays', v_days,
    'goalsDifferent', COALESCE(v_me_profile.fitness_goal, '') <> COALESCE(v_friend_data->'profile'->>'fitness_goal', ''),
    'me', jsonb_build_object(
      'profile', jsonb_build_object('id', v_me_profile.id, 'username', v_me_profile.username, 'display_name', v_me_profile.display_name, 'avatar_url', v_me_profile.avatar_url, 'fitness_goal', v_me_profile.fitness_goal),
      'body', v_me_metrics->'body', 'nutrition', v_me_metrics->'nutrition', 'training', v_me_metrics->'training', 'consistency', v_me_metrics->'consistency'
    ),
    'friend', v_friend_data
  );
END;
$fn3$;

REVOKE ALL ON FUNCTION public.social_get_friend_stats(uuid, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_compare_friends(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_get_friend_stats(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_compare_friends(uuid, int) TO authenticated;
