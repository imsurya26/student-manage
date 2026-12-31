-- Authentication, RBAC (admin/student), and Row Level Security migration
-- Non-destructive upgrade on top of public.students.

-- 1. Profiles table linked 1:1 with auth.users
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  full_name text not null default '' check (char_length(full_name) <= 100),
  role text not null default 'student' check (role in ('admin', 'student')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists profiles_email_lower_uidx
  on public.profiles (lower(btrim(email)));

-- Keep updated_at current on profile updates
create or replace function public.set_profiles_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row
  execute function public.set_profiles_updated_at();

-- Auto-create profile on signup, ALWAYS assigning least-privileged 'student' role.
-- Ignores any client-supplied role in raw_user_meta_data to prevent privilege escalation.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  safe_name text;
begin
  safe_name := left(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 100);
  insert into public.profiles (id, email, full_name, role)
  values (new.id, coalesce(new.email, ''), safe_name, 'student')
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();

-- Backfill any pre-existing auth.users rows safely as 'student'
insert into public.profiles (id, email, full_name, role)
select
  u.id,
  coalesce(u.email, ''),
  left(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), 100),
  'student'
from auth.users u
where not exists (
  select 1 from public.profiles p where p.id = u.id
);

-- Security-definer helper avoids recursive RLS checks inside policies.
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'admin'
  );
$$;

revoke all on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- 2. Lock down public.profiles with RLS (read-only for authenticated users; zero client writes)
alter table public.profiles enable row level security;

revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;

drop policy if exists "Users can read own profile" on public.profiles;
create policy "Users can read own profile"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "Admins can read all profiles" on public.profiles;
create policy "Admins can read all profiles"
  on public.profiles
  for select
  to authenticated
  using (public.is_admin());

-- 3. Non-destructively link public.students to auth.users for student self-access
alter table public.students
  add column if not exists user_id uuid unique references auth.users (id) on delete set null;

-- RLS policies for public.students
alter table public.students enable row level security;

revoke all on table public.students from anon, authenticated;
revoke usage, select on sequence public.students_id_seq from anon, authenticated;

grant select, insert, update, delete on table public.students to authenticated;
grant usage, select on sequence public.students_id_seq to authenticated;

drop policy if exists "Admins can select all students" on public.students;
create policy "Admins can select all students"
  on public.students
  for select
  to authenticated
  using (public.is_admin());

drop policy if exists "Students can select own student record" on public.students;
create policy "Students can select own student record"
  on public.students
  for select
  to authenticated
  using (
    user_id = (select auth.uid())
    or lower(btrim(email)) = lower(btrim(coalesce((select auth.jwt() ->> 'email'), '')))
  );

drop policy if exists "Admins can insert students" on public.students;
create policy "Admins can insert students"
  on public.students
  for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Admins can update students" on public.students;
create policy "Admins can update students"
  on public.students
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Admins can delete students" on public.students;
create policy "Admins can delete students"
  on public.students
  for delete
  to authenticated
  using (public.is_admin());
