-- Run once in Supabase SQL Editor before deploying Queueless to Vercel.
create table if not exists public.queueless_users (
  id text primary key,
  phone_number text not null unique,
  record jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.queueless_sessions (
  id text primary key,
  user_id text not null references public.queueless_users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table public.queueless_users enable row level security;
alter table public.queueless_sessions enable row level security;

revoke all on public.queueless_users from anon, authenticated;
revoke all on public.queueless_sessions from anon, authenticated;
grant all on public.queueless_users to service_role;
grant all on public.queueless_sessions to service_role;
