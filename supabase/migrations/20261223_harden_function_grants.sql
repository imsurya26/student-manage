-- Prevent direct RPC invocation of trigger functions by anon/authenticated roles.
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.set_students_updated_at() from public, anon, authenticated;
revoke all on function public.set_profiles_updated_at() from public, anon, authenticated;
