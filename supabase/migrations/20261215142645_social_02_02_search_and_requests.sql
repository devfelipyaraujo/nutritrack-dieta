CREATE OR REPLACE FUNCTION public.social_search_users(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn1$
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
$fn1$;

CREATE OR REPLACE FUNCTION public.social_send_request(p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn2$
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
$fn2$;

CREATE OR REPLACE FUNCTION public.social_respond_request(p_request_id uuid, p_accept boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn3$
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
$fn3$;

CREATE OR REPLACE FUNCTION public.social_cancel_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn4$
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
$fn4$;

CREATE OR REPLACE FUNCTION public.social_get_requests()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn5$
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
$fn5$;

REVOKE ALL ON FUNCTION public.social_search_users(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_send_request(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_respond_request(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_cancel_request(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_get_requests() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.social_search_users(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_send_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_respond_request(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_cancel_request(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_get_requests() TO authenticated;
