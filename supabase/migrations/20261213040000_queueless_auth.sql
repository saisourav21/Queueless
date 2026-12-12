-- Durable Queueless credentials and sessions for serverless deployments.
-- These records contain personal data and MPIN hashes. Access is limited to
-- the service role; browser clients must never query these tables directly.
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

create index if not exists queueless_sessions_expires_at_idx
  on public.queueless_sessions (expires_at);

alter table public.queueless_users enable row level security;
alter table public.queueless_sessions enable row level security;

revoke all on public.queueless_users from anon, authenticated;
revoke all on public.queueless_sessions from anon, authenticated;
grant select, insert, update, delete on public.queueless_users to service_role;
grant select, insert, update, delete on public.queueless_sessions to service_role;
