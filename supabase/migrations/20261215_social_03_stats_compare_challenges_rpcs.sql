-- ============================================================================
-- NUTRITRACK PRO — MÓDULO SOCIAL (MIGRATION 3: STATS, COMPARAÇÕES E DESAFIOS)
-- Lê diretamente public.user_app_state dentro do servidor (sem duplicar dados),
-- respeita public.social_privacy por categoria e impede manipulação retroativa.
-- ============================================================================

-- Função interna (NÃO exposta ao cliente) que agrega métricas reais de um usuário
CREATE OR REPLACE FUNCTION public._social_compute_user_metrics(
  p_user_id uuid,
  p_days int DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_days int := CASE WHEN p_days IN (7, 30, 90) THEN p_days ELSE 30 END;
  v_since date := current_date - (v_days - 1);
  v_since_str text := to_char(v_since, 'YYYY-MM-DD');
  v_uas public.user_app_state;

  v_cal_goal numeric;
  v_prot_goal numeric;

  -- Body
  v_current_weight numeric;
  v_initial_weight numeric;
  v_body_fat numeric;
  v_delta_7 numeric;
  v_delta_30 numeric;
  v_delta_90 numeric;
  v_weight_series jsonb;

  -- Nutrition
  v_days_logged int := 0;
  v_avg_cal numeric;
  v_avg_prot numeric;
  v_avg_carb numeric;
  v_avg_fat numeric;
  v_days_hit_cal int := 0;
  v_days_hit_prot int := 0;
  v_nut_adherence numeric;

  -- Training
  v_total_workouts int := 0;
  v_strength_count int := 0;
  v_cardio_count int := 0;
  v_weekly_freq numeric;
  v_recent_workouts jsonb;
  v_top_loads jsonb;

  -- Consistency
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

  -- 1. EVOLUÇÃO CORPORAL (sem inventar zeros; retorna NULL se não houver registro)
  WITH w_all AS (
    SELECT
      (w->>'date')::date AS dt,
      (w->>'weight')::numeric AS wt,
      NULLIF(w->>'bodyFat', '')::numeric AS bf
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

  -- 2. ALIMENTAÇÃO (apenas agregados — NUNCA refeições detalhadas nem alimentos individuais)
  WITH daily_meals AS (
    SELECT
      m->>'date' AS dt,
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

  -- 3. TREINAMENTO (check-ins + cardio_sessions + strength_sessions — sem notas privadas)
  WITH wk AS (
    SELECT
      k AS dt,
      COALESCE((v->>'strength')::boolean, false) AS has_strength,
      COALESCE((v->>'cardio')::boolean, false) AS has_cardio,
      NULLIF(v->>'strengthMin', '')::numeric AS strength_min,
      NULLIF(v->>'cardioKm', '')::numeric AS cardio_km
    FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k >= v_since_str AND k <= to_char(current_date, 'YYYY-MM-DD')
      AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
  )
  SELECT
    count(*)::int,
    count(*) FILTER (WHERE has_strength)::int,
    count(*) FILTER (WHERE has_cardio)::int,
    COALESCE(jsonb_agg(jsonb_build_object(
      'date', dt,
      'strength', has_strength,
      'cardio', has_cardio,
      'strengthMin', strength_min,
      'cardioKm', cardio_km
    ) ORDER BY dt DESC), '[]'::jsonb)
  INTO v_days_with_workout, v_strength_count, v_cardio_count, v_recent_workouts
  FROM wk;

  v_total_workouts := v_strength_count + v_cardio_count;
  v_weekly_freq := round((v_days_with_workout::numeric / GREATEST(v_days / 7.0, 1.0)), 1);

  -- Evolução de cargas (top 5 exercícios registrados em strength_sessions)
  WITH ex_loads AS (
    SELECT
      ex->>'namePt' AS ex_name,
      (s->>'date') AS dt,
      max(COALESCE((st->>'weightKg')::numeric, 0)) AS max_kg
    FROM jsonb_array_elements(COALESCE(v_uas.strength_sessions, '[]'::jsonb)) s,
         jsonb_array_elements(COALESCE(s->'exercises', '[]'::jsonb)) ex,
         jsonb_array_elements(COALESCE(ex->'sets', '[]'::jsonb)) st
    WHERE s->>'date' >= v_since_str AND COALESCE((st->>'weightKg')::numeric, 0) > 0
    GROUP BY ex->>'namePt', s->>'date'
  ),
  ex_summary AS (
    SELECT
      ex_name,
      max(max_kg) AS best_kg,
      (array_agg(max_kg ORDER BY dt ASC))[1] AS first_kg,
      (array_agg(max_kg ORDER BY dt DESC))[1] AS last_kg,
      count(*) AS sessions
    FROM ex_loads
    WHERE ex_name IS NOT NULL AND ex_name <> ''
    GROUP BY ex_name
    ORDER BY sessions DESC, best_kg DESC
    LIMIT 5
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'exercise', ex_name,
    'bestKg', best_kg,
    'firstKg', first_kg,
    'lastKg', last_kg,
    'deltaKg', round((last_kg - first_kg)::numeric, 1),
    'sessions', sessions
  )), '[]'::jsonb) INTO v_top_loads
  FROM ex_summary;

  -- 4. CONSISTÊNCIA (streak de dias ativos — refeição ou treino)
  WITH active_dates AS (
    SELECT DISTINCT (m->>'date')::date AS dt
    FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
    WHERE m->>'date' ~ '^\d{4}-\d{2}-\d{2}$' AND (m->>'date')::date <= current_date
    UNION
    SELECT DISTINCT k::date AS dt
    FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k ~ '^\d{4}-\d{2}-\d{2}$' AND k::date <= current_date
      AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
  )
  SELECT array_agg(dt ORDER BY dt DESC) INTO v_active_days_set FROM active_dates;

  IF v_active_days_set IS NOT NULL THEN
    -- Permite streak ativo se registrou hoje ou ontem
    IF NOT (v_cur = ANY(v_active_days_set)) AND ((v_cur - 1) = ANY(v_active_days_set)) THEN
      v_cur := v_cur - 1;
    END IF;
    WHILE v_cur = ANY(v_active_days_set) LOOP
      v_streak := v_streak + 1;
      v_cur := v_cur - 1;
    END LOOP;
  END IF;

  v_logging_freq_pct := round((v_days_logged::numeric / v_days::numeric) * 100, 1);
  v_weekly_goals_pct := v_nut_adherence;

  RETURN jsonb_build_object(
    'body', jsonb_build_object(
      'currentWeight', v_current_weight,
      'initialWeight', v_initial_weight,
      'weightDelta7d', v_delta_7,
      'weightDelta30d', v_delta_30,
      'weightDelta90d', v_delta_90,
      'bodyFatPct', v_body_fat,
      'weightSeries', v_weight_series
    ),
    'nutrition', jsonb_build_object(
      'avgCalories', v_avg_cal,
      'calorieGoal', v_cal_goal,
      'avgProtein', v_avg_prot,
      'proteinGoal', v_prot_goal,
      'avgCarbs', v_avg_carb,
      'avgFat', v_avg_fat,
      'daysLogged', v_days_logged,
      'daysHitCalories', v_days_hit_cal,
      'daysHitProtein', v_days_hit_prot,
      'adherencePct', v_nut_adherence
    ),
    'training', jsonb_build_object(
      'totalWorkouts', v_total_workouts,
      'strengthSessions', v_strength_count,
      'cardioSessions', v_cardio_count,
      'weeklyFrequency', v_weekly_freq,
      'recentWorkouts', v_recent_workouts,
      'topLoads', v_top_loads
    ),
    'consistency', jsonb_build_object(
      'activeStreakDays', v_streak,
      'daysWithFoodLog', v_days_logged,
      'daysWithWorkout', v_days_with_workout,
      'loggingFrequencyPct', v_logging_freq_pct,
      'weeklyGoalsMetPct', v_weekly_goals_pct
    )
  );
END;
$$;

-- Revoga acesso direto da função interna de qualquer role de cliente
REVOKE ALL ON FUNCTION public._social_compute_user_metrics(uuid, int) FROM PUBLIC, anon, authenticated;

-- 1. DASHBOARD DE EVOLUÇÃO DE UM AMIGO (VALIDA AMIZADE, BLOQUEIO E PRIVACIDADE)
CREATE OR REPLACE FUNCTION public.social_get_friend_stats(
  p_friend_id uuid,
  p_days int DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_days int := CASE WHEN p_days IN (7, 30, 90) THEN p_days ELSE 30 END;
  v_profile public.profiles;
  v_allow_body boolean;
  v_allow_nut boolean;
  v_allow_train boolean;
  v_allow_cons boolean;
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
    'profile', jsonb_build_object(
      'id', v_profile.id,
      'username', v_profile.username,
      'display_name', v_profile.display_name,
      'avatar_url', v_profile.avatar_url,
      'bio', v_profile.bio,
      'fitness_goal', v_profile.fitness_goal,
      'created_at', v_profile.created_at
    ),
    'permissions', jsonb_build_object(
      'body', v_allow_body,
      'nutrition', v_allow_nut,
      'training', v_allow_train,
      'consistency', v_allow_cons
    ),
    'body', CASE WHEN v_allow_body THEN v_metrics->'body' ELSE NULL END,
    'nutrition', CASE WHEN v_allow_nut THEN v_metrics->'nutrition' ELSE NULL END,
    'training', CASE WHEN v_allow_train THEN v_metrics->'training' ELSE NULL END,
    'consistency', CASE WHEN v_allow_cons THEN v_metrics->'consistency' ELSE NULL END
  );
END;
$$;

-- 2. COMPARAÇÃO ENTRE AMIGOS (PERÍODOS EQUIVALENTES, RESPEITA PRIVACIDADE E OBJETIVOS)
CREATE OR REPLACE FUNCTION public.social_compare_friends(
  p_friend_id uuid,
  p_days int DEFAULT 30
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
      'profile', jsonb_build_object(
        'id', v_me_profile.id,
        'username', v_me_profile.username,
        'display_name', v_me_profile.display_name,
        'avatar_url', v_me_profile.avatar_url,
        'fitness_goal', v_me_profile.fitness_goal
      ),
      'body', v_me_metrics->'body',
      'nutrition', v_me_metrics->'nutrition',
      'training', v_me_metrics->'training',
      'consistency', v_me_metrics->'consistency'
    ),
    'friend', v_friend_data
  );
END;
$$;

-- 3. CÁLCULO DE PROGRESSO DE DESAFIO (INTERNO, BASEADO EM REGISTROS REAIS + ANTI-RETROATIVO)
CREATE OR REPLACE FUNCTION public._social_calc_challenge_progress(
  p_challenge public.challenges,
  p_user_id uuid
)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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

  IF p_challenge.challenge_type = 'workouts_count' THEN
    SELECT count(*) INTO v_progress
    FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k >= v_start AND k <= v_end
      AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false));

  ELSIF p_challenge.challenge_type = 'cardio_count' THEN
    SELECT count(*) INTO v_progress
    FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k >= v_start AND k <= v_end
      AND COALESCE((v->>'cardio')::boolean, false);

  ELSIF p_challenge.challenge_type = 'weekly_workouts' THEN
    SELECT count(*) INTO v_progress
    FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
    WHERE k >= v_start AND k <= v_end
      AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false));

  ELSIF p_challenge.challenge_type IN ('protein_days', 'calorie_days', 'weekly_goals') THEN
    -- Filtra refeições criadas dentro da janela anti-retroativa (até 48h após a data da refeição)
    WITH valid_meals AS (
      SELECT
        m->>'date' AS dt,
        sum(COALESCE((m->'totals'->>'calories')::numeric, 0)) AS kcal,
        sum(COALESCE((m->'totals'->>'protein')::numeric, 0)) AS prot
      FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
      WHERE m->>'date' >= v_start AND m->>'date' <= v_end
        AND (
          m->>'createdAt' IS NULL
          OR (m->>'createdAt')::timestamptz <= ((m->>'date')::date + interval '3 days')
        )
      GROUP BY m->>'date'
    )
    SELECT
      CASE p_challenge.challenge_type
        WHEN 'protein_days' THEN COALESCE(count(*) FILTER (WHERE v_prot_goal IS NOT NULL AND prot >= v_prot_goal * 0.90), 0)
        WHEN 'calorie_days' THEN COALESCE(count(*) FILTER (WHERE v_cal_goal IS NOT NULL AND kcal BETWEEN v_cal_goal * 0.85 AND v_cal_goal * 1.10), 0)
        ELSE COALESCE(count(*) FILTER (WHERE (v_prot_goal IS NOT NULL AND prot >= v_prot_goal * 0.90) AND (v_cal_goal IS NOT NULL AND kcal BETWEEN v_cal_goal * 0.85 AND v_cal_goal * 1.10)), 0)
      END
    INTO v_progress
    FROM valid_meals;

  ELSIF p_challenge.challenge_type IN ('food_streak', 'activity_streak') THEN
    IF p_challenge.challenge_type = 'food_streak' THEN
      SELECT array_agg(DISTINCT (m->>'date')::date ORDER BY (m->>'date')::date ASC) INTO v_dates
      FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
      WHERE m->>'date' >= v_start AND m->>'date' <= v_end
        AND (m->>'createdAt' IS NULL OR (m->>'createdAt')::timestamptz <= ((m->>'date')::date + interval '3 days'));
    ELSE
      WITH act AS (
        SELECT DISTINCT (m->>'date')::date AS dt
        FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
        WHERE m->>'date' >= v_start AND m->>'date' <= v_end
        UNION
        SELECT DISTINCT k::date AS dt
        FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
        WHERE k >= v_start AND k <= v_end
          AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
      )
      SELECT array_agg(dt ORDER BY dt ASC) INTO v_dates FROM act;
    END IF;

    IF v_dates IS NOT NULL THEN
      FOREACH v_d IN ARRAY v_dates LOOP
        IF v_prev IS NOT NULL AND v_d = v_prev + 1 THEN
          v_cur_streak := v_cur_streak + 1;
        ELSE
          v_cur_streak := 1;
        END IF;
        IF v_cur_streak > v_best_streak THEN v_best_streak := v_cur_streak; END IF;
        v_prev := v_d;
      END LOOP;
    END IF;
    v_progress := v_best_streak;

  ELSIF p_challenge.challenge_type = 'routine_days' THEN
    WITH act AS (
      SELECT DISTINCT (m->>'date')::date AS dt
      FROM jsonb_array_elements(COALESCE(v_uas.meals, '[]'::jsonb)) m
      WHERE m->>'date' >= v_start AND m->>'date' <= v_end
      UNION
      SELECT DISTINCT k::date AS dt
      FROM jsonb_each(COALESCE(v_uas.workouts, '{}'::jsonb)) w(k, v)
      WHERE k >= v_start AND k <= v_end
        AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
    )
    SELECT count(*) INTO v_progress FROM act;
  END IF;

  RETURN LEAST(COALESCE(v_progress, 0), p_challenge.target_value);
END;
$$;

REVOKE ALL ON FUNCTION public._social_calc_challenge_progress(public.challenges, uuid) FROM PUBLIC, anon, authenticated;

-- 4. CRIAR DESAFIO E CONVIDAR AMIGOS
CREATE OR REPLACE FUNCTION public.social_create_challenge(
  p_title text,
  p_description text,
  p_challenge_type text,
  p_target_value int,
  p_start_date date,
  p_end_date date,
  p_invite_user_ids uuid[] DEFAULT ARRAY[]::uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cid uuid;
  v_creator_name text;
  v_invitee uuid;
  v_ch public.challenges;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid) THEN
    RAISE EXCEPTION 'Crie seu perfil social antes de criar desafios.';
  END IF;
  IF p_end_date < p_start_date THEN
    RAISE EXCEPTION 'A data final deve ser igual ou posterior à data inicial.';
  END IF;
  IF p_start_date < current_date - 1 THEN
    RAISE EXCEPTION 'Não é permitido criar desafios com data retroativa para manipular resultados.';
  END IF;

  INSERT INTO public.challenges (creator_id, title, description, challenge_type, target_value, start_date, end_date, status)
  VALUES (v_uid, trim(p_title), left(trim(COALESCE(p_description, '')), 300), p_challenge_type, p_target_value, p_start_date, p_end_date, 'active')
  RETURNING * INTO v_ch;
  v_cid := v_ch.id;

  -- Criador entra automaticamente como accepted
  INSERT INTO public.challenge_participants (challenge_id, user_id, status, progress, joined_at)
  VALUES (v_cid, v_uid, 'accepted', public._social_calc_challenge_progress(v_ch, v_uid), now());

  SELECT display_name INTO v_creator_name FROM public.profiles WHERE id = v_uid;

  IF p_invite_user_ids IS NOT NULL THEN
    FOREACH v_invitee IN ARRAY p_invite_user_ids LOOP
      IF v_invitee IS NOT NULL AND v_invitee <> v_uid
         AND public.social_are_friends(v_uid, v_invitee)
         AND NOT public.social_is_blocked(v_uid, v_invitee)
      THEN
        INSERT INTO public.challenge_participants (challenge_id, user_id, status)
        VALUES (v_cid, v_invitee, 'invited')
        ON CONFLICT (challenge_id, user_id) DO NOTHING;

        INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
        VALUES (
          v_invitee,
          v_uid,
          'challenge_invite',
          v_cid,
          COALESCE(v_creator_name, 'Seu amigo') || ' convidou você para o desafio "' || trim(p_title) || '".'
        );
      END IF;
    END LOOP;
  END IF;

  RETURN jsonb_build_object('id', v_cid, 'status', 'active');
END;
$$;

-- 5. ACEITAR OU REJEITAR CONVITE DE DESAFIO
CREATE OR REPLACE FUNCTION public.social_respond_challenge(p_challenge_id uuid, p_accept boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ch public.challenges;
  v_prog numeric := 0;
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
    UPDATE public.challenge_participants
    SET status = 'accepted',
        joined_at = COALESCE(joined_at, now()),
        progress = v_prog,
        completed_at = CASE WHEN v_prog >= v_ch.target_value THEN COALESCE(completed_at, now()) ELSE NULL END
    WHERE challenge_id = p_challenge_id AND user_id = v_uid;
    RETURN jsonb_build_object('status', 'accepted', 'progress', v_prog);
  ELSE
    UPDATE public.challenge_participants
    SET status = 'rejected'
    WHERE challenge_id = p_challenge_id AND user_id = v_uid;
    RETURN jsonb_build_object('status', 'rejected');
  END IF;
END;
$$;

-- 6. CANCELAR DESAFIO (SOMENTE CRIADOR)
CREATE OR REPLACE FUNCTION public.social_cancel_challenge(p_challenge_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  UPDATE public.challenges SET status = 'cancelled'
  WHERE id = p_challenge_id AND creator_id = v_uid AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Desafio não encontrado ou sem permissão para cancelar.'; END IF;
  RETURN jsonb_build_object('status', 'cancelled');
END;
$$;

-- 7. LISTAR MEUS DESAFIOS (COM ATUALIZAÇÃO AUTOMÁTICA DE PROGRESSO REAL E ENCERRAMENTO)
CREATE OR REPLACE FUNCTION public.social_get_my_challenges()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ch public.challenges;
  v_part record;
  v_prog numeric;
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;

  -- Atualiza progresso real dos desafios ativos dos quais o usuário participa
  FOR v_ch IN
    SELECT c.* FROM public.challenges c
    JOIN public.challenge_participants cp ON cp.challenge_id = c.id
    WHERE cp.user_id = v_uid AND cp.status IN ('invited', 'accepted') AND c.status = 'active'
  LOOP
    FOR v_part IN
      SELECT user_id FROM public.challenge_participants
      WHERE challenge_id = v_ch.id AND status = 'accepted'
    LOOP
      v_prog := public._social_calc_challenge_progress(v_ch, v_part.user_id);
      UPDATE public.challenge_participants
      SET progress = v_prog,
          completed_at = CASE WHEN v_prog >= v_ch.target_value THEN COALESCE(completed_at, now()) ELSE NULL END
      WHERE challenge_id = v_ch.id AND user_id = v_part.user_id;
    END LOOP;

    -- Notifica uma vez se faltar <= 2 dias para encerrar
    IF v_ch.end_date >= current_date AND v_ch.end_date <= current_date + 2 THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.social_notifications
        WHERE user_id = v_uid AND notification_type = 'challenge_ending' AND reference_id = v_ch.id
      ) THEN
        INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
        VALUES (
          v_uid, NULL, 'challenge_ending', v_ch.id,
          'O desafio "' || v_ch.title || '" termina em breve (' || to_char(v_ch.end_date, 'DD/MM') || ')!'
        );
      END IF;
    END IF;

    -- Conclui automaticamente desafios cuja data final já passou
    IF v_ch.end_date < current_date THEN
      UPDATE public.challenges SET status = 'completed' WHERE id = v_ch.id;
    END IF;
  END LOOP;

  SELECT COALESCE(jsonb_agg(row_to_json(row_ch) ORDER BY row_ch.created_at DESC), '[]'::jsonb) INTO v_res
  FROM (
    SELECT
      c.id, c.creator_id, c.title, c.description, c.challenge_type, c.target_value,
      to_char(c.start_date, 'YYYY-MM-DD') AS start_date,
      to_char(c.end_date, 'YYYY-MM-DD') AS end_date,
      GREATEST(0, (c.end_date - current_date))::int AS days_remaining,
      c.status, c.created_at,
      my_cp.status AS my_status,
      my_cp.progress AS my_progress,
      my_cp.completed_at AS my_completed_at,
      (
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
          'user_id', cp.user_id,
          'username', p.username,
          'display_name', p.display_name,
          'avatar_url', p.avatar_url,
          'status', cp.status,
          'progress', cp.progress,
          'pct', LEAST(100, round((cp.progress / GREATEST(c.target_value, 1)::numeric) * 100, 1)),
          'completed_at', cp.completed_at
        ) ORDER BY cp.progress DESC, p.display_name ASC), '[]'::jsonb)
        FROM public.challenge_participants cp
        JOIN public.profiles p ON p.id = cp.user_id
        WHERE cp.challenge_id = c.id AND cp.status IN ('accepted', 'invited')
      ) AS participants
    FROM public.challenges c
    JOIN public.challenge_participants my_cp ON my_cp.challenge_id = c.id AND my_cp.user_id = v_uid
    WHERE my_cp.status IN ('invited', 'accepted')
  ) row_ch;

  RETURN v_res;
END;
$$;

REVOKE ALL ON FUNCTION public.social_get_friend_stats(uuid, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_compare_friends(uuid, int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_create_challenge(text, text, text, int, date, date, uuid[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_respond_challenge(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_cancel_challenge(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_my_challenges() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.social_get_friend_stats(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_compare_friends(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_create_challenge(text, text, text, int, date, date, uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_respond_challenge(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_cancel_challenge(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_my_challenges() TO authenticated;
