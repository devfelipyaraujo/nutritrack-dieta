-- ============================================================================
-- NUTRITRACK PRO — MÓDULO SOCIAL (MIGRATION 2: RPCs CORE)
-- Perfis, pesquisa, solicitações, amizades, bloqueios, privacidade,
-- incentivos/reações (anti-spam) e central de notificações.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.social_upsert_profile(
  p_username text,
  p_display_name text,
  p_bio text DEFAULT '',
  p_fitness_goal text DEFAULT 'emagrecimento',
  p_avatar_url text DEFAULT NULL,
  p_searchable boolean DEFAULT true
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_uname text := lower(trim(COALESCE(p_username, '')));
  v_dname text := trim(COALESCE(p_display_name, ''));
  v_bio text := left(trim(COALESCE(p_bio, '')), 180);
  v_goal text := COALESCE(p_fitness_goal, 'emagrecimento');
  v_row public.profiles;
  v_cat text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF v_uname !~ '^[a-z0-9_.]{3,20}$' THEN
    RAISE EXCEPTION 'Username inválido. Use 3 a 20 caracteres (letras minúsculas, números, _ ou .).';
  END IF;
  IF char_length(v_dname) < 2 OR char_length(v_dname) > 60 THEN
    RAISE EXCEPTION 'Nome de exibição deve ter entre 2 e 60 caracteres.';
  END IF;
  IF v_goal NOT IN ('emagrecimento', 'hipertrofia', 'manutencao') THEN
    v_goal := 'emagrecimento';
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE lower(username) = v_uname AND id <> v_uid) THEN
    RAISE EXCEPTION 'Este username já está em uso. Escolha outro.';
  END IF;

  INSERT INTO public.profiles (id, username, display_name, bio, fitness_goal, avatar_url, searchable, updated_at)
  VALUES (v_uid, v_uname, v_dname, v_bio, v_goal, p_avatar_url, COALESCE(p_searchable, true), now())
  ON CONFLICT (id) DO UPDATE SET
    username = EXCLUDED.username,
    display_name = EXCLUDED.display_name,
    bio = EXCLUDED.bio,
    fitness_goal = EXCLUDED.fitness_goal,
    avatar_url = CASE WHEN p_avatar_url IS NOT NULL THEN p_avatar_url ELSE public.profiles.avatar_url END,
    searchable = EXCLUDED.searchable,
    updated_at = now()
  RETURNING * INTO v_row;

  -- Garante as 4 categorias de privacidade com padrão FALSE (NÃO COMPARTILHAR)
  FOREACH v_cat IN ARRAY ARRAY['body', 'nutrition', 'training', 'consistency'] LOOP
    INSERT INTO public.social_privacy (user_id, category, enabled)
    VALUES (v_uid, v_cat, false)
    ON CONFLICT (user_id, category) DO NOTHING;
  END LOOP;

  RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.social_search_users(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := trim(COALESCE(p_query, ''));
  v_like text;
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF char_length(v_q) < 2 THEN RETURN '[]'::jsonb; END IF;
  v_like := '%' || replace(replace(replace(lower(v_q), '!', '!!'), '%', '!%'), '_', '!_') || '%';

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_res
  FROM (
    SELECT
      p.id, p.username, p.display_name, p.avatar_url, p.fitness_goal, p.public_code, p.bio, p.created_at,
      CASE
        WHEN public.social_are_friends(v_uid, p.id) THEN 'friend'
        WHEN EXISTS (SELECT 1 FROM public.friend_requests fr WHERE fr.sender_id = v_uid AND fr.receiver_id = p.id AND fr.status = 'pending') THEN 'request_sent'
        WHEN EXISTS (SELECT 1 FROM public.friend_requests fr WHERE fr.sender_id = p.id AND fr.receiver_id = v_uid AND fr.status = 'pending') THEN 'request_received'
        ELSE 'none'
      END AS relation_status,
      (
        SELECT fr.id FROM public.friend_requests fr
        WHERE fr.status = 'pending'
          AND ((fr.sender_id = v_uid AND fr.receiver_id = p.id) OR (fr.sender_id = p.id AND fr.receiver_id = v_uid))
        LIMIT 1
      ) AS pending_request_id
    FROM public.profiles p
    WHERE p.id <> v_uid
      AND NOT public.social_is_blocked(v_uid, p.id)
      AND (p.searchable = true OR public.social_are_friends(v_uid, p.id))
      AND (
        lower(p.username) LIKE v_like ESCAPE '!'
        OR lower(p.display_name) LIKE v_like ESCAPE '!'
        OR lower(p.public_code) = lower(v_q)
      )
    ORDER BY
      CASE WHEN lower(p.username) = lower(v_q) OR lower(p.public_code) = lower(v_q) THEN 0 ELSE 1 END,
      p.display_name ASC
    LIMIT 20
  ) t;

  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.social_send_request(p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_sender_name text;
  v_req_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_target_id IS NULL OR p_target_id = v_uid THEN RAISE EXCEPTION 'Você não pode enviar solicitação de amizade para si mesmo.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_uid) THEN RAISE EXCEPTION 'Crie seu perfil social antes de adicionar amigos.'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_target_id) THEN RAISE EXCEPTION 'Usuário não encontrado.'; END IF;
  IF public.social_is_blocked(v_uid, p_target_id) THEN RAISE EXCEPTION 'Não é possível enviar solicitação para este usuário.'; END IF;
  IF public.social_are_friends(v_uid, p_target_id) THEN RAISE EXCEPTION 'Vocês já são amigos.'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.friend_requests
    WHERE status = 'pending'
      AND least(sender_id, receiver_id) = least(v_uid, p_target_id)
      AND greatest(sender_id, receiver_id) = greatest(v_uid, p_target_id)
  ) THEN
    RAISE EXCEPTION 'Já existe uma solicitação pendente entre vocês.';
  END IF;

  INSERT INTO public.friend_requests (sender_id, receiver_id, status)
  VALUES (v_uid, p_target_id, 'pending')
  RETURNING id INTO v_req_id;

  SELECT display_name INTO v_sender_name FROM public.profiles WHERE id = v_uid;

  INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
  VALUES (p_target_id, v_uid, 'friend_request', v_req_id, COALESCE(v_sender_name, 'Um usuário') || ' enviou uma solicitação de amizade.');

  RETURN jsonb_build_object('request_id', v_req_id, 'status', 'pending');
END;
$$;

CREATE OR REPLACE FUNCTION public.social_respond_request(p_request_id uuid, p_accept boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_req public.friend_requests;
  v_receiver_name text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT * INTO v_req FROM public.friend_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN RAISE EXCEPTION 'Solicitação não encontrada.'; END IF;
  IF v_req.receiver_id <> v_uid THEN RAISE EXCEPTION 'Apenas o destinatário pode responder a esta solicitação.'; END IF;
  IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'Esta solicitação já foi respondida ou cancelada.'; END IF;

  IF p_accept THEN
    IF public.social_is_blocked(v_req.sender_id, v_uid) THEN
      RAISE EXCEPTION 'Não é possível aceitar devido a um bloqueio ativo.';
    END IF;
    UPDATE public.friend_requests SET status = 'accepted', responded_at = now(), updated_at = now() WHERE id = p_request_id;
    INSERT INTO public.friendships (user_low, user_high)
    VALUES (least(v_req.sender_id, v_uid), greatest(v_req.sender_id, v_uid))
    ON CONFLICT (user_low, user_high) DO NOTHING;

    SELECT display_name INTO v_receiver_name FROM public.profiles WHERE id = v_uid;
    INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
    VALUES (v_req.sender_id, v_uid, 'friend_accepted', p_request_id, COALESCE(v_receiver_name, 'Seu amigo') || ' aceitou sua solicitação de amizade!');
    RETURN jsonb_build_object('status', 'accepted');
  ELSE
    UPDATE public.friend_requests SET status = 'rejected', responded_at = now(), updated_at = now() WHERE id = p_request_id;
    RETURN jsonb_build_object('status', 'rejected');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.social_cancel_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_req public.friend_requests;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT * INTO v_req FROM public.friend_requests WHERE id = p_request_id FOR UPDATE;
  IF v_req.id IS NULL THEN RAISE EXCEPTION 'Solicitação não encontrada.'; END IF;
  IF v_req.sender_id <> v_uid THEN RAISE EXCEPTION 'Apenas quem enviou pode cancelar esta solicitação.'; END IF;
  IF v_req.status <> 'pending' THEN RAISE EXCEPTION 'Somente solicitações pendentes podem ser canceladas.'; END IF;

  UPDATE public.friend_requests SET status = 'cancelled', updated_at = now() WHERE id = p_request_id;
  RETURN jsonb_build_object('status', 'cancelled');
END;
$$;

CREATE OR REPLACE FUNCTION public.social_get_requests()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_received jsonb;
  v_sent jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.created_at DESC), '[]'::jsonb) INTO v_received
  FROM (
    SELECT fr.id, fr.status, fr.created_at, p.id AS user_id, p.username, p.display_name, p.avatar_url, p.fitness_goal
    FROM public.friend_requests fr
    JOIN public.profiles p ON p.id = fr.sender_id
    WHERE fr.receiver_id = v_uid AND fr.status = 'pending' AND NOT public.social_is_blocked(v_uid, fr.sender_id)
  ) r;

  SELECT COALESCE(jsonb_agg(row_to_json(s) ORDER BY s.created_at DESC), '[]'::jsonb) INTO v_sent
  FROM (
    SELECT fr.id, fr.status, fr.created_at, fr.responded_at, p.id AS user_id, p.username, p.display_name, p.avatar_url, p.fitness_goal
    FROM public.friend_requests fr
    JOIN public.profiles p ON p.id = fr.receiver_id
    WHERE fr.sender_id = v_uid AND fr.status IN ('pending', 'rejected', 'cancelled')
      AND fr.created_at > now() - interval '30 days'
      AND NOT public.social_is_blocked(v_uid, fr.receiver_id)
  ) s;

  RETURN jsonb_build_object('received', v_received, 'sent', v_sent);
END;
$$;

CREATE OR REPLACE FUNCTION public.social_remove_friend(p_friend_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  DELETE FROM public.friendships WHERE user_low = least(v_uid, p_friend_id) AND user_high = greatest(v_uid, p_friend_id);
  RETURN jsonb_build_object('removed', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.social_block_user(p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_target_id IS NULL OR p_target_id = v_uid THEN RAISE EXCEPTION 'Não é possível bloquear a si mesmo.'; END IF;
  DELETE FROM public.friendships WHERE user_low = least(v_uid, p_target_id) AND user_high = greatest(v_uid, p_target_id);
  UPDATE public.friend_requests SET status = 'cancelled', updated_at = now()
  WHERE status = 'pending' AND least(sender_id, receiver_id) = least(v_uid, p_target_id) AND greatest(sender_id, receiver_id) = greatest(v_uid, p_target_id);
  INSERT INTO public.user_blocks (blocker_id, blocked_id) VALUES (v_uid, p_target_id) ON CONFLICT (blocker_id, blocked_id) DO NOTHING;
  RETURN jsonb_build_object('blocked', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.social_unblock_user(p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  DELETE FROM public.user_blocks WHERE blocker_id = v_uid AND blocked_id = p_target_id;
  RETURN jsonb_build_object('unblocked', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.social_get_blocked_users()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT COALESCE(jsonb_agg(row_to_json(b) ORDER BY b.created_at DESC), '[]'::jsonb) INTO v_res
  FROM (
    SELECT ub.blocked_id AS user_id, ub.created_at, p.username, p.display_name, p.avatar_url
    FROM public.user_blocks ub
    JOIN public.profiles p ON p.id = ub.blocked_id
    WHERE ub.blocker_id = v_uid
  ) b;
  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.social_get_my_privacy()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  RETURN jsonb_build_object(
    'body', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'body'), false),
    'nutrition', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'nutrition'), false),
    'training', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'training'), false),
    'consistency', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'consistency'), false)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.social_set_privacy(p_category text, p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_category NOT IN ('body', 'nutrition', 'training', 'consistency') THEN
    RAISE EXCEPTION 'Categoria de privacidade inválida.';
  END IF;
  INSERT INTO public.social_privacy (user_id, category, enabled, updated_at)
  VALUES (v_uid, p_category, COALESCE(p_enabled, false), now())
  ON CONFLICT (user_id, category) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();
  RETURN public.social_get_my_privacy();
END;
$$;

CREATE OR REPLACE FUNCTION public.social_get_friends()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_res jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;

  SELECT COALESCE(jsonb_agg(row_to_json(f) ORDER BY f.display_name ASC), '[]'::jsonb) INTO v_res
  FROM (
    SELECT
      p.id, p.username, p.display_name, p.avatar_url, p.bio, p.fitness_goal, p.public_code,
      p.created_at AS member_since,
      fs.created_at AS friends_since,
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
            SELECT count(*)
            FROM jsonb_each(COALESCE(uas.workouts, '{}'::jsonb)) w(k, v)
            WHERE k >= to_char(current_date - 6, 'YYYY-MM-DD')
              AND (COALESCE((v->>'strength')::boolean, false) OR COALESCE((v->>'cardio')::boolean, false))
          )
          FROM public.user_app_state uas WHERE uas.user_id = p.id
        )
        ELSE NULL
      END AS active_days_7d
    FROM public.friendships fs
    JOIN public.profiles p ON p.id = CASE WHEN fs.user_low = v_uid THEN fs.user_high ELSE fs.user_low END
    WHERE (fs.user_low = v_uid OR fs.user_high = v_uid)
      AND NOT public.social_is_blocked(v_uid, p.id)
  ) f;

  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.social_send_interaction(
  p_target_id uuid,
  p_reaction_type text,
  p_message_key text DEFAULT NULL,
  p_activity_ref text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_sender_name text;
  v_msg text;
  v_notif_type text;
  v_react_id uuid;
  v_daily_pair int;
  v_daily_total int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_target_id IS NULL OR p_target_id = v_uid THEN RAISE EXCEPTION 'Destinatário inválido.'; END IF;
  IF NOT public.social_are_friends(v_uid, p_target_id) OR public.social_is_blocked(v_uid, p_target_id) THEN
    RAISE EXCEPTION 'Você só pode enviar incentivos e reações para amigos ativos.';
  END IF;
  IF p_reaction_type NOT IN ('like', 'fire', 'strength', 'congrats', 'encouragement') THEN
    RAISE EXCEPTION 'Tipo de interação inválido.';
  END IF;

  SELECT count(*) INTO v_daily_pair FROM public.friend_reactions
  WHERE sender_id = v_uid AND receiver_id = p_target_id AND created_at > now() - interval '24 hours';
  IF v_daily_pair >= 10 THEN RAISE EXCEPTION 'Limite diário de interações com este amigo atingido (10/dia).'; END IF;

  SELECT count(*) INTO v_daily_total FROM public.friend_reactions
  WHERE sender_id = v_uid AND created_at > now() - interval '24 hours';
  IF v_daily_total >= 50 THEN RAISE EXCEPTION 'Limite diário total de interações atingido (50/dia).'; END IF;

  IF p_activity_ref IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.friend_reactions
    WHERE sender_id = v_uid AND receiver_id = p_target_id
      AND reaction_type = p_reaction_type AND activity_ref = p_activity_ref
  ) THEN
    RAISE EXCEPTION 'Você já enviou essa reação para esta atividade.';
  END IF;

  SELECT display_name INTO v_sender_name FROM public.profiles WHERE id = v_uid;

  IF p_reaction_type = 'encouragement' THEN
    v_notif_type := 'encouragement';
    v_msg := CASE p_message_key
      WHEN 'train_today' THEN 'Vamos treinar hoje?'
      WHEN 'good_workout' THEN 'Boa! Mais um treino concluído!'
      WHEN 'dont_give_up' THEN 'Não desista agora!'
      WHEN 'congrats_progress' THEN 'Parabéns pela evolução!'
      WHEN 'hit_weekly_goal' THEN 'Vamos bater a meta desta semana!'
      WHEN 'following_progress' THEN 'Estou acompanhando sua evolução!'
      ELSE NULL
    END;
    IF v_msg IS NULL THEN RAISE EXCEPTION 'Mensagem de incentivo inválida.'; END IF;
    v_msg := COALESCE(v_sender_name, 'Seu amigo') || ' enviou um incentivo: "' || v_msg || '"';
  ELSE
    v_notif_type := 'reaction';
    v_msg := COALESCE(v_sender_name, 'Seu amigo') || ' reagiu com ' ||
      CASE p_reaction_type
        WHEN 'like' THEN '👍 Curtir'
        WHEN 'fire' THEN '🔥 Fogo'
        WHEN 'strength' THEN '💪 Força'
        WHEN 'congrats' THEN '🎉 Parabéns'
      END || ' à sua evolução!';
  END IF;

  INSERT INTO public.friend_reactions (sender_id, receiver_id, activity_ref, reaction_type, message_key)
  VALUES (v_uid, p_target_id, p_activity_ref, p_reaction_type, p_message_key)
  RETURNING id INTO v_react_id;

  INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
  VALUES (p_target_id, v_uid, v_notif_type, v_react_id, v_msg);

  RETURN jsonb_build_object('id', v_react_id, 'sent', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.social_get_notifications(p_limit int DEFAULT 40)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_items jsonb;
  v_unread int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT count(*) INTO v_unread FROM public.social_notifications WHERE user_id = v_uid AND read_at IS NULL;

  SELECT COALESCE(jsonb_agg(row_to_json(n)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT sn.id, sn.notification_type, sn.reference_id, sn.message, sn.read_at, sn.created_at,
           sn.actor_id, p.display_name AS actor_name, p.username AS actor_username, p.avatar_url AS actor_avatar
    FROM public.social_notifications sn
    LEFT JOIN public.profiles p ON p.id = sn.actor_id
    WHERE sn.user_id = v_uid
    ORDER BY sn.created_at DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100)
  ) n;

  RETURN jsonb_build_object('unread_count', v_unread, 'items', v_items);
END;
$$;

CREATE OR REPLACE FUNCTION public.social_mark_notifications_read(p_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_updated int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_ids IS NULL THEN
    UPDATE public.social_notifications SET read_at = now() WHERE user_id = v_uid AND read_at IS NULL;
  ELSE
    UPDATE public.social_notifications SET read_at = now() WHERE user_id = v_uid AND id = ANY(p_ids) AND read_at IS NULL;
  END IF;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN jsonb_build_object('marked_read', v_updated);
END;
$$;

REVOKE ALL ON FUNCTION public.social_upsert_profile(text, text, text, text, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_search_users(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_send_request(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_respond_request(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_cancel_request(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_requests() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_remove_friend(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_block_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_unblock_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_blocked_users() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_my_privacy() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_set_privacy(text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_friends() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_send_interaction(uuid, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_notifications(int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_mark_notifications_read(uuid[]) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.social_upsert_profile(text, text, text, text, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_search_users(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_send_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_respond_request(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_cancel_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_requests() TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_remove_friend(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_block_user(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_unblock_user(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_blocked_users() TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_my_privacy() TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_set_privacy(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_friends() TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_send_interaction(uuid, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_notifications(int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_mark_notifications_read(uuid[]) TO authenticated;
