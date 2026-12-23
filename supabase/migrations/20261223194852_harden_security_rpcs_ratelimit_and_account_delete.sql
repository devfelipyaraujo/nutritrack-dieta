-- =============================================================================
-- NutriTrack Pro — Etapa 0B: Segurança Real (RPCs, Rate Limit & Exclusão de Conta)
-- =============================================================================

-- 1) Revogar execução anônima / pública nas 4 RPCs sociais SECURITY DEFINER + helper
REVOKE ALL ON FUNCTION public.social_challenge_geo_checkin(uuid, double precision, double precision, integer, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_challenge_geo_checkin(uuid, double precision, double precision, integer, date) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.social_create_challenge(text, text, text, integer, date, date, uuid[], boolean, text, text, double precision, double precision, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_create_challenge(text, text, text, integer, date, date, uuid[], boolean, text, text, double precision, double precision, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.social_get_my_gym() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_get_my_gym() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.social_save_my_gym(text, double precision, double precision, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_save_my_gym(text, double precision, double precision, integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public._social_haversine_meters(double precision, double precision, double precision, double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._social_haversine_meters(double precision, double precision, double precision, double precision) TO authenticated, service_role;

-- 2) Tabela persistente de Rate Limit por usuário para Edge Functions (sem acesso cliente direto)
CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  user_id uuid NOT NULL,
  endpoint text NOT NULL,
  window_start timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, endpoint)
);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.api_rate_limits FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.consume_api_rate_limit(
  p_user_id uuid,
  p_endpoint text,
  p_max_requests integer DEFAULT 60,
  p_window_seconds integer DEFAULT 3600
)
RETURNS TABLE(allowed boolean, remaining integer, reset_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_rec public.api_rate_limits%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR coalesce(trim(p_endpoint), '') = '' THEN
    RETURN QUERY SELECT false, 0, v_now;
    RETURN;
  END IF;

  INSERT INTO public.api_rate_limits (user_id, endpoint, window_start, request_count, updated_at)
  VALUES (p_user_id, p_endpoint, v_now, 1, v_now)
  ON CONFLICT (user_id, endpoint) DO UPDATE
    SET
      request_count = CASE
        WHEN public.api_rate_limits.window_start + make_interval(secs => p_window_seconds) <= v_now
          THEN 1
        ELSE public.api_rate_limits.request_count + 1
      END,
      window_start = CASE
        WHEN public.api_rate_limits.window_start + make_interval(secs => p_window_seconds) <= v_now
          THEN v_now
        ELSE public.api_rate_limits.window_start
      END,
      updated_at = v_now
  RETURNING * INTO v_rec;

  RETURN QUERY SELECT
    (v_rec.request_count <= p_max_requests),
    GREATEST(0, p_max_requests - v_rec.request_count),
    (v_rec.window_start + make_interval(secs => p_window_seconds));
END;
$$;

REVOKE ALL ON FUNCTION public.consume_api_rate_limit(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_api_rate_limit(uuid, text, integer, integer) TO service_role;

-- 3) RPC autenticada para exclusão completa dos dados do usuário (requisito Google Play Store)
CREATE OR REPLACE FUNCTION public.delete_my_account_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação obrigatória para excluir dados da conta.';
  END IF;

  DELETE FROM public.social_notifications WHERE user_id = v_uid OR actor_id = v_uid;
  DELETE FROM public.friend_reactions WHERE sender_id = v_uid OR receiver_id = v_uid;
  DELETE FROM public.challenge_checkins WHERE user_id = v_uid;
  DELETE FROM public.challenge_participants WHERE user_id = v_uid;
  DELETE FROM public.challenges WHERE creator_id = v_uid;
  DELETE FROM public.friend_requests WHERE sender_id = v_uid OR receiver_id = v_uid;
  DELETE FROM public.friendships WHERE user_low = v_uid OR user_high = v_uid;
  DELETE FROM public.user_blocks WHERE blocker_id = v_uid OR blocked_id = v_uid;
  DELETE FROM public.social_privacy WHERE user_id = v_uid;
  DELETE FROM public.user_gym_locations WHERE user_id = v_uid;
  DELETE FROM public.api_rate_limits WHERE user_id = v_uid;
  DELETE FROM public.user_app_state WHERE user_id = v_uid;
  DELETE FROM public.profiles WHERE id = v_uid;

  RETURN jsonb_build_object('deleted', true, 'user_id', v_uid, 'deleted_at', now());
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_account_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account_data() TO authenticated, service_role;
