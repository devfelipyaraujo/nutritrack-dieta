CREATE OR REPLACE FUNCTION public.social_get_my_privacy()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn1$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  RETURN jsonb_build_object(
    'body', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'body'), false),
    'nutrition', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'nutrition'), false),
    'training', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'training'), false),
    'consistency', COALESCE((SELECT enabled FROM public.social_privacy WHERE user_id = v_uid AND category = 'consistency'), false)
  );
END;
$fn1$;

CREATE OR REPLACE FUNCTION public.social_set_privacy(p_category text, p_enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn2$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_category NOT IN ('body', 'nutrition', 'training', 'consistency') THEN RAISE EXCEPTION 'Categoria de privacidade inválida.'; END IF;
  INSERT INTO public.social_privacy (user_id, category, enabled, updated_at)
  VALUES (v_uid, p_category, COALESCE(p_enabled, false), now())
  ON CONFLICT (user_id, category) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now();
  RETURN public.social_get_my_privacy();
END;
$fn2$;

CREATE OR REPLACE FUNCTION public.social_send_interaction(
  p_target_id uuid, p_reaction_type text, p_message_key text DEFAULT NULL, p_activity_ref text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn3$
DECLARE
  v_uid uuid := auth.uid(); v_sender_name text; v_msg text; v_notif_type text; v_react_id uuid; v_daily_pair int; v_daily_total int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_target_id IS NULL OR p_target_id = v_uid THEN RAISE EXCEPTION 'Destinatário inválido.'; END IF;
  IF NOT public.social_are_friends(v_uid, p_target_id) OR public.social_is_blocked(v_uid, p_target_id) THEN
    RAISE EXCEPTION 'Você só pode enviar incentivos e reações para amigos ativos.';
  END IF;
  IF p_reaction_type NOT IN ('like', 'fire', 'strength', 'congrats', 'encouragement') THEN RAISE EXCEPTION 'Tipo de interação inválido.'; END IF;

  SELECT count(*) INTO v_daily_pair FROM public.friend_reactions WHERE sender_id = v_uid AND receiver_id = p_target_id AND created_at > now() - interval '24 hours';
  IF v_daily_pair >= 10 THEN RAISE EXCEPTION 'Limite diário de interações com este amigo atingido (10/dia).'; END IF;
  SELECT count(*) INTO v_daily_total FROM public.friend_reactions WHERE sender_id = v_uid AND created_at > now() - interval '24 hours';
  IF v_daily_total >= 50 THEN RAISE EXCEPTION 'Limite diário total de interações atingido (50/dia).'; END IF;
  IF p_activity_ref IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.friend_reactions WHERE sender_id = v_uid AND receiver_id = p_target_id AND reaction_type = p_reaction_type AND activity_ref = p_activity_ref
  ) THEN RAISE EXCEPTION 'Você já enviou essa reação para esta atividade.'; END IF;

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
      CASE p_reaction_type WHEN 'like' THEN '👍 Curtir' WHEN 'fire' THEN '🔥 Fogo' WHEN 'strength' THEN '💪 Força' WHEN 'congrats' THEN '🎉 Parabéns' END || ' à sua evolução!';
  END IF;

  INSERT INTO public.friend_reactions (sender_id, receiver_id, activity_ref, reaction_type, message_key)
  VALUES (v_uid, p_target_id, p_activity_ref, p_reaction_type, p_message_key) RETURNING id INTO v_react_id;
  INSERT INTO public.social_notifications (user_id, actor_id, notification_type, reference_id, message)
  VALUES (p_target_id, v_uid, v_notif_type, v_react_id, v_msg);
  RETURN jsonb_build_object('id', v_react_id, 'sent', true);
END;
$fn3$;

CREATE OR REPLACE FUNCTION public.social_get_notifications(p_limit int DEFAULT 40)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn4$
DECLARE v_uid uuid := auth.uid(); v_items jsonb; v_unread int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  SELECT count(*) INTO v_unread FROM public.social_notifications WHERE user_id = v_uid AND read_at IS NULL;
  SELECT COALESCE(jsonb_agg(row_to_json(n)), '[]'::jsonb) INTO v_items
  FROM (
    SELECT sn.id, sn.notification_type, sn.reference_id, sn.message, sn.read_at, sn.created_at,
           sn.actor_id, p.display_name AS actor_name, p.username AS actor_username, p.avatar_url AS actor_avatar
    FROM public.social_notifications sn LEFT JOIN public.profiles p ON p.id = sn.actor_id
    WHERE sn.user_id = v_uid ORDER BY sn.created_at DESC LIMIT LEAST(GREATEST(COALESCE(p_limit, 40), 1), 100)
  ) n;
  RETURN jsonb_build_object('unread_count', v_unread, 'items', v_items);
END;
$fn4$;

CREATE OR REPLACE FUNCTION public.social_mark_notifications_read(p_ids uuid[] DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn5$
DECLARE v_uid uuid := auth.uid(); v_updated int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Autenticação necessária.'; END IF;
  IF p_ids IS NULL THEN UPDATE public.social_notifications SET read_at = now() WHERE user_id = v_uid AND read_at IS NULL;
  ELSE UPDATE public.social_notifications SET read_at = now() WHERE user_id = v_uid AND id = ANY(p_ids) AND read_at IS NULL;
  END IF;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN jsonb_build_object('marked_read', v_updated);
END;
$fn5$;

REVOKE ALL ON FUNCTION public.social_get_my_privacy() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_set_privacy(text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_send_interaction(uuid, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_notifications(int) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_mark_notifications_read(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_get_my_privacy() TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_set_privacy(text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_send_interaction(uuid, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_notifications(int) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_mark_notifications_read(uuid[]) TO authenticated;
