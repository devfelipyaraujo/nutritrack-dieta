-- Restringe policies de user_gym_locations e challenge_checkins explicitamente ao role authenticated
DROP POLICY IF EXISTS user_gym_select_own ON public.user_gym_locations;
DROP POLICY IF EXISTS user_gym_insert_own ON public.user_gym_locations;
DROP POLICY IF EXISTS user_gym_update_own ON public.user_gym_locations;
DROP POLICY IF EXISTS user_gym_delete_own ON public.user_gym_locations;

CREATE POLICY user_gym_select_own ON public.user_gym_locations
  FOR SELECT TO authenticated USING ((SELECT auth.uid()) = user_id);
CREATE POLICY user_gym_insert_own ON public.user_gym_locations
  FOR INSERT TO authenticated WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY user_gym_update_own ON public.user_gym_locations
  FOR UPDATE TO authenticated USING ((SELECT auth.uid()) = user_id) WITH CHECK ((SELECT auth.uid()) = user_id);
CREATE POLICY user_gym_delete_own ON public.user_gym_locations
  FOR DELETE TO authenticated USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS challenge_checkins_select_member ON public.challenge_checkins;
CREATE POLICY challenge_checkins_select_member ON public.challenge_checkins
  FOR SELECT TO authenticated USING (social_is_challenge_member(challenge_id, (SELECT auth.uid())));
