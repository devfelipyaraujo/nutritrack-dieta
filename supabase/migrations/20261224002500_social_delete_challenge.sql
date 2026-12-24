-- Permite ao criador excluir permanentemente qualquer desafio (ativo, concluído ou cancelado)
-- e permite a participantes removerem um desafio da sua lista/histórico.
CREATE OR REPLACE FUNCTION public.social_delete_challenge(p_challenge_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_creator_id uuid;
  v_is_participant boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Autenticação necessária.';
  END IF;

  SELECT creator_id INTO v_creator_id
  FROM public.challenges
  WHERE id = p_challenge_id;

  IF v_creator_id IS NULL THEN
    RAISE EXCEPTION 'Desafio não encontrado.';
  END IF;

  IF v_creator_id = v_uid THEN
    DELETE FROM public.social_notifications
    WHERE reference_id = p_challenge_id
      AND notification_type IN ('challenge_invite', 'challenge_checkin', 'challenge_ending');

    DELETE FROM public.challenges
    WHERE id = p_challenge_id
      AND creator_id = v_uid;

    RETURN jsonb_build_object('action', 'deleted', 'challenge_id', p_challenge_id);
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.challenge_participants
    WHERE challenge_id = p_challenge_id
      AND user_id = v_uid
  ) INTO v_is_participant;

  IF v_is_participant THEN
    DELETE FROM public.social_notifications
    WHERE reference_id = p_challenge_id
      AND user_id = v_uid
      AND notification_type IN ('challenge_invite', 'challenge_checkin', 'challenge_ending');

    DELETE FROM public.challenge_participants
    WHERE challenge_id = p_challenge_id
      AND user_id = v_uid;

    RETURN jsonb_build_object('action', 'removed', 'challenge_id', p_challenge_id);
  END IF;

  RAISE EXCEPTION 'Sem permissão para excluir este desafio.';
END;
$fn$;

REVOKE ALL ON FUNCTION public.social_delete_challenge(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_delete_challenge(uuid) TO authenticated;
