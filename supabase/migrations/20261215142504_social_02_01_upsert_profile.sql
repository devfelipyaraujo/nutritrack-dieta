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
AS $fn$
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

  FOREACH v_cat IN ARRAY ARRAY['body', 'nutrition', 'training', 'consistency'] LOOP
    INSERT INTO public.social_privacy (user_id, category, enabled)
    VALUES (v_uid, v_cat, false)
    ON CONFLICT (user_id, category) DO NOTHING;
  END LOOP;

  RETURN v_row;
END;
$fn$;

REVOKE ALL ON FUNCTION public.social_upsert_profile(text, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.social_upsert_profile(text, text, text, text, text, boolean) TO authenticated;
