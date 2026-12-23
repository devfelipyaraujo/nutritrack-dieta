CREATE OR REPLACE FUNCTION public.social_remove_friend(p_friend_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn1$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  DELETE FROM public.friendships WHERE user_low = least(v_uid, p_friend_id) AND user_high = greatest(v_uid, p_friend_id);
  RETURN jsonb_build_object('removed', true);
END;
$fn1$;

CREATE OR REPLACE FUNCTION public.social_block_user(p_target_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn2$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_target_id IS NULL OR p_target_id = v_uid THEN RAISE EXCEPTION 'Não é possível bloquear a si mesmo.'; END IF;
  DELETE FROM public.friendships WHERE user_low = least(v_uid, p_target_id) AND user_high = greatest(v_uid, p_target_id);
  UPDATE public.friend_requests SET status = 'cancelled', updated_at = now()
  WHERE status = 'pending' AND least(sender_id, receiver_id) = least(v_uid, p_target_id) AND greatest(sender_id, receiver_id) = greatest(v_uid, p_target_id);
  INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES (v_uid, p_target_id) ON CONFLICT (blocker_id, blocked_id) DO NOTHING;
  RETURN jsonb_build_object('blocked', true);
END;
$fn2$;

CREATE OR REPLACE FUNCTION public.social_unblock_user(p_target_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn3$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  DELETE FROM public.user_blocks WHERE blocker_id = v_uid AND blocked_id = p_target_id;
  RETURN jsonb_build_object('unblocked', true);
END;
$fn3$;

CREATE OR REPLACE FUNCTION public.social_get_blocked_users()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn4$
DECLARE v_uid uuid := auth.uid(); v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT COALESCE(jsonb_agg(row_to_json(b) ORDER BY b.created_at DESC), '[]'::jsonb) INTO v_res
  FROM (
    SELECT ub.blocked_id AS user_id, ub.created_at, p.username, p.display_name, p.avatar_url
    FROM public.user_blocks ub JOIN public.profiles p ON p.id = ub.blocked_id
    WHERE ub.blocker_id = v_uid
  ) b;
  RETURN v_res;
END;
$fn4$;

CREATE OR REPLACE FUNCTION public.social_get_friends()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn5$
DECLARE v_uid uuid := auth.uid(); v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT COALESCE(jsonb_agg(row_to_json(f) ORDER BY f.display_name ASC), '[]'::jsonb) INTO v_res
  FROM (
    SELECT
      p.id, p.username, p.display_name, p.avatar_url, p.bio, p.fitness_goal, p.public_code,
      p.created_at AS member_since, fs.created_at AS friends_since,
      jsonb_build_object(
        'body', COALESCE((SELECT sp.enabled FROM public.social_privacy sp WHERE sp.user_id = p.id AND sp.category = 'body'), false),
        'nutrition', COALESCE((SELECT sp.enabled FROM public.social_privacy sp WHERE sp.user_id = p.id AND sp.category = 'nutrition'), false),
        'training', COALESCE((SELECT sp.enabled FROM public.social_privacy sp WHERE sp.user_id = p.id AND sp.category = 'training'), false),
        'consistency', COALESCE((SELECT sp.enabled FROM public.social_privacy sp WHERE sp.user_id = p.id AND sp.category = 'consistency'), false)
      ) AS permissions,
      CASE
        WHEN COALESCE((SELECT sp.enabled FROM public.social_privacy sp WHERE sp.user_id = p.id AND sp.category = 'training'), false)
          OR COALESCE((SELECT sp.enabled FROM public.social_privacy sp WHERE sp.user_id = p.id AND sp.category = 'consistency'), false)
        THEN (
          SELECT (
            SELECT count(*) FROM jsonb_each(COALESCE(uas.workouts, '{}'::jsonb)) w(k, v)
            WHERE k >= to_char(current_date - 6, 'YYYY-MM-DD')
              AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
          ) FROM public.user_app_state uas WHERE uas.user_id = p.id
        )
        ELSE NULL
      END AS active_days_7d
    FROM public.friendships fs
    JOIN public.profiles p ON p.id = CASE WHEN fs.user_low = v_uid THEN fs.user_high ELSE fs.user_low END
    WHERE (fs.user_low = v_uid OR fs.user_high = v_uid) AND NOT public.social_is_blocked(v_uid, p.id)
  ) f;
  RETURN v_res;
END;
$fn5$;

REVOKE ALL ON FUNCTION public.social_remove_friend(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_block_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_unblock_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_blocked_users() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_friends() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_remove_friend(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_block_user(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_unblock_user(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_blocked_users() TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_friends() TO authenticated;
