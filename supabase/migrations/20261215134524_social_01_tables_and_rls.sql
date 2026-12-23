-- ============================================================================
-- NUTRITRACK PRO — MÓDULO SOCIAL (MIGRATION 1: TABELAS, ÍNDICES, RLS, STORAGE)
-- ============================================================================

-- Helper para gerar código público legível (ex.: NT-7K3Q9X)
CREATE OR REPLACE FUNCTION public.social_generate_public_code()
RETURNS text
LANGUAGE plpgsql
VOLATILE
SET search_path = public, pg_temp
AS $$
DECLARE
  chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  code text := 'NT-';
  i int;
BEGIN
  FOR i IN 1..6 LOOP
    code := code || substr(chars, 1 + floor(random() * length(chars))::int, 1);
  END LOOP;
  RETURN code;
END;
$$;

-- 1. PROFILES (perfil social público/controlado, sem e-mail/telefone/nascimento)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text NOT NULL,
  display_name text NOT NULL,
  avatar_url text,
  bio text DEFAULT '',
  fitness_goal text NOT NULL DEFAULT 'emagrecimento'
    CHECK (fitness_goal IN ('emagrecimento', 'hipertrofia', 'manutencao')),
  public_code text NOT NULL DEFAULT public.social_generate_public_code(),
  searchable boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_username_format CHECK (username ~ '^[a-z0-9_.]{3,20}$'),
  CONSTRAINT profiles_display_name_len CHECK (char_length(trim(display_name)) BETWEEN 2 AND 60),
  CONSTRAINT profiles_bio_len CHECK (char_length(COALESCE(bio, '')) <= 180)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_lower ON public.profiles (lower(username));
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_public_code ON public.profiles (public_code);
CREATE INDEX IF NOT EXISTS idx_profiles_searchable ON public.profiles (searchable) WHERE searchable = true;

-- 2. USER_BLOCKS (bloqueios entre usuários)
CREATE TABLE IF NOT EXISTS public.user_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_blocks_no_self CHECK (blocker_id <> blocked_id),
  CONSTRAINT user_blocks_unique UNIQUE (blocker_id, blocked_id)
);

CREATE INDEX IF NOT EXISTS idx_user_blocks_blocker ON public.user_blocks (blocker_id);
CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON public.user_blocks (blocked_id);

-- 3. FRIEND_REQUESTS (solicitações de amizade com histórico de status)
CREATE TABLE IF NOT EXISTS public.friend_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  receiver_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CONSTRAINT friend_requests_no_self CHECK (sender_id <> receiver_id)
);

-- Garante no máximo 1 solicitação pendente entre o mesmo par (em qualquer direção)
CREATE UNIQUE INDEX IF NOT EXISTS idx_friend_requests_unique_pending_pair
  ON public.friend_requests (least(sender_id, receiver_id), greatest(sender_id, receiver_id))
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_friend_requests_sender ON public.friend_requests (sender_id, status);
CREATE INDEX IF NOT EXISTS idx_friend_requests_receiver ON public.friend_requests (receiver_id, status);

-- 4. FRIENDSHIPS (amizades únicas independentemente da ordem dos usuários)
CREATE TABLE IF NOT EXISTS public.friendships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_low uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_high uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT friendships_ordered CHECK (user_low < user_high),
  CONSTRAINT friendships_unique_pair UNIQUE (user_low, user_high)
);

CREATE INDEX IF NOT EXISTS idx_friendships_low ON public.friendships (user_low);
CREATE INDEX IF NOT EXISTS idx_friendships_high ON public.friendships (user_high);

-- 5. SOCIAL_PRIVACY (permissões individuais por categoria; padrão = FALSE)
CREATE TABLE IF NOT EXISTS public.social_privacy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('body', 'nutrition', 'training', 'consistency')),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT social_privacy_unique UNIQUE (user_id, category)
);

CREATE INDEX IF NOT EXISTS idx_social_privacy_user ON public.social_privacy (user_id);

-- 6. FRIEND_REACTIONS (incentivos predefinidos e reações rápidas)
CREATE TABLE IF NOT EXISTS public.friend_reactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sender_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  receiver_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  activity_ref text,
  reaction_type text NOT NULL CHECK (reaction_type IN ('like', 'fire', 'strength', 'congrats', 'encouragement')),
  message_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT friend_reactions_no_self CHECK (sender_id <> receiver_id)
);

CREATE INDEX IF NOT EXISTS idx_friend_reactions_sender_date ON public.friend_reactions (sender_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_friend_reactions_receiver_date ON public.friend_reactions (receiver_id, created_at DESC);

-- 7. CHALLENGES (desafios individuais e entre amigos)
CREATE TABLE IF NOT EXISTS public.challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  creator_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 3 AND 100),
  description text DEFAULT '' CHECK (char_length(COALESCE(description, '')) <= 300),
  challenge_type text NOT NULL CHECK (challenge_type IN (
    'workouts_count',
    'cardio_count',
    'weekly_workouts',
    'protein_days',
    'food_streak',
    'calorie_days',
    'activity_streak',
    'weekly_goals',
    'routine_days'
  )),
  target_value integer NOT NULL CHECK (target_value > 0 AND target_value <= 365),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT challenges_valid_dates CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_challenges_creator ON public.challenges (creator_id);
CREATE INDEX IF NOT EXISTS idx_challenges_status_end ON public.challenges (status, end_date);

-- 8. CHALLENGE_PARTICIPANTS (participantes e progresso calculado somente no servidor)
CREATE TABLE IF NOT EXISTS public.challenge_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  challenge_id uuid NOT NULL REFERENCES public.challenges(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'accepted', 'rejected', 'left')),
  progress numeric(8,2) NOT NULL DEFAULT 0 CHECK (progress >= 0),
  joined_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT challenge_participants_unique UNIQUE (challenge_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_challenge_participants_challenge ON public.challenge_participants (challenge_id);
CREATE INDEX IF NOT EXISTS idx_challenge_participants_user ON public.challenge_participants (user_id, status);

-- 9. SOCIAL_NOTIFICATIONS (central de notificações, preparada para push futuro)
CREATE TABLE IF NOT EXISTS public.social_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  notification_type text NOT NULL CHECK (notification_type IN (
    'friend_request',
    'friend_accepted',
    'challenge_invite',
    'encouragement',
    'reaction',
    'challenge_ending'
  )),
  reference_id uuid,
  message text NOT NULL,
  read_at timestamptz,
  push_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_social_notifications_user_unread
  ON public.social_notifications (user_id, created_at DESC);

-- ============================================================================
-- FUNÇÕES AUXILIARES DE SEGURANÇA PARA RLS (SECURITY DEFINER, search_path fixo)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.social_is_blocked(p_a uuid, p_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = p_a AND blocked_id = p_b)
       OR (blocker_id = p_b AND blocked_id = p_a)
  );
$$;

CREATE OR REPLACE FUNCTION public.social_are_friends(p_a uuid, p_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.friendships
    WHERE user_low = least(p_a, p_b)
      AND user_high = greatest(p_a, p_b)
  );
$$;

CREATE OR REPLACE FUNCTION public.social_is_challenge_member(p_challenge_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.challenge_participants
    WHERE challenge_id = p_challenge_id
      AND user_id = p_user_id
      AND status IN ('invited', 'accepted')
  );
$$;

REVOKE ALL ON FUNCTION public.social_generate_public_code() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_is_blocked(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_are_friends(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.social_is_challenge_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_is_blocked(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_are_friends(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.social_is_challenge_member(uuid, uuid) TO authenticated;

-- ============================================================================
-- ROW LEVEL SECURITY (RLS) RIGOROSA EM TODAS AS 9 TABELAS
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friend_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_privacy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friend_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.challenge_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.social_notifications ENABLE ROW LEVEL SECURITY;

-- PROFILES
CREATE POLICY profiles_select_policy ON public.profiles
  FOR SELECT TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR (
      NOT public.social_is_blocked((SELECT auth.uid()), id)
      AND (searchable = true OR public.social_are_friends((SELECT auth.uid()), id))
    )
  );

CREATE POLICY profiles_insert_own ON public.profiles
  FOR INSERT TO authenticated
  WITH CHECK (id = (SELECT auth.uid()));

CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

-- USER_BLOCKS (somente quem bloqueou vê seus bloqueios; alterações via RPC)
CREATE POLICY user_blocks_select_own ON public.user_blocks
  FOR SELECT TO authenticated
  USING (blocker_id = (SELECT auth.uid()));

-- FRIEND_REQUESTS (somente envolvidos visualizam; alterações via RPC)
CREATE POLICY friend_requests_select_involved ON public.friend_requests
  FOR SELECT TO authenticated
  USING (
    sender_id = (SELECT auth.uid())
    OR receiver_id = (SELECT auth.uid())
  );

-- FRIENDSHIPS (somente envolvidos visualizam; alterações via RPC)
CREATE POLICY friendships_select_involved ON public.friendships
  FOR SELECT TO authenticated
  USING (
    user_low = (SELECT auth.uid())
    OR user_high = (SELECT auth.uid())
  );

-- SOCIAL_PRIVACY (somente o dono lê e altera suas permissões)
CREATE POLICY social_privacy_select_own ON public.social_privacy
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY social_privacy_insert_own ON public.social_privacy
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT auth.uid()));

CREATE POLICY social_privacy_update_own ON public.social_privacy
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- FRIEND_REACTIONS (somente remetente/destinatário visualizam; criação via RPC com anti-spam)
CREATE POLICY friend_reactions_select_involved ON public.friend_reactions
  FOR SELECT TO authenticated
  USING (
    sender_id = (SELECT auth.uid())
    OR receiver_id = (SELECT auth.uid())
  );

-- CHALLENGES (somente criador ou participantes/convidados visualizam; criação/cancelamento via RPC)
CREATE POLICY challenges_select_participants ON public.challenges
  FOR SELECT TO authenticated
  USING (
    creator_id = (SELECT auth.uid())
    OR public.social_is_challenge_member(id, (SELECT auth.uid()))
  );

-- CHALLENGE_PARTICIPANTS (somente membros do desafio visualizam; progresso nunca editável pelo cliente)
CREATE POLICY challenge_participants_select_members ON public.challenge_participants
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR public.social_is_challenge_member(challenge_id, (SELECT auth.uid()))
  );

-- SOCIAL_NOTIFICATIONS (somente destinatário lê e marca como lida; criação bloqueada para clientes)
CREATE POLICY social_notifications_select_own ON public.social_notifications
  FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY social_notifications_update_own ON public.social_notifications
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- ============================================================================
-- STORAGE BUCKET PARA AVATARES (PÚBLICO LEITURA, ESCRITA SÓ NA PRÓPRIA PASTA)
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  true,
  1048576,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'avatars_public_read'
  ) THEN
    CREATE POLICY avatars_public_read ON storage.objects
      FOR SELECT TO public
      USING (bucket_id = 'avatars');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'avatars_insert_own'
  ) THEN
    CREATE POLICY avatars_insert_own ON storage.objects
      FOR INSERT TO authenticated
      WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'avatars_update_own'
  ) THEN
    CREATE POLICY avatars_update_own ON storage.objects
      FOR UPDATE TO authenticated
      USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
      )
      WITH CHECK (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'avatars_delete_own'
  ) THEN
    CREATE POLICY avatars_delete_own ON storage.objects
      FOR DELETE TO authenticated
      USING (
        bucket_id = 'avatars'
        AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
      );
  END IF;
END $$;
