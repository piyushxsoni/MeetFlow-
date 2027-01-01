-- MeetFlow AI — Supabase Postgres Schema (Reference Copy)
-- Project: meetflow-ai (qadvirpbfkrvqrielooo, ap-south-1)
-- Security: RLS enabled on all public tables, TO authenticated + (select auth.uid()) ownership checks.

create or replace function public.set_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null,
  role text not null default 'Product Manager',
  timezone text not null default 'UTC',
  meeting_reminders boolean not null default true,
  email_digest boolean not null default false,
  browser_notifications boolean not null default false,
  default_duration integer not null default 30 check (default_duration in (15, 30, 45, 60)),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.meetings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  meeting_date date not null,
  start_time time not null,
  end_time time not null,
  location text not null default 'Video Call',
  participants text not null default '',
  agenda text not null default '',
  color text not null default 'teal' check (color in ('teal', 'emerald', 'slate')),
  status text not null default 'upcoming' check (status in ('upcoming', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_meetings_user_date on public.meetings (user_id, meeting_date, start_time);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  due_date date not null,
  priority text not null default 'medium' check (priority in ('high', 'medium', 'low')),
  category text not null default 'General',
  completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_tasks_user_due on public.tasks (user_id, completed, due_date);

create table if not exists public.emails (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  sender_name text not null,
  sender_email text not null,
  subject text not null,
  preview text not null default '',
  body text not null default '',
  display_time text not null default '',
  folder text not null default 'inbox' check (folder in ('inbox', 'sent', 'trash')),
  unread boolean not null default false,
  starred boolean not null default false,
  important boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_emails_user_folder on public.emails (user_id, folder, created_at desc);

create table if not exists public.reminders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  reminder_date date not null,
  reminder_time time not null,
  category text not null default 'Meeting' check (category in ('Meeting', 'Task', 'Email', 'Schedule')),
  priority text not null default 'medium' check (priority in ('high', 'medium', 'low')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_reminders_user_active on public.reminders (user_id, active, reminder_date, reminder_time);

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('user', 'ai')),
  content text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_assistant_messages_user_created on public.assistant_messages (user_id, created_at);

revoke all on table public.profiles, public.meetings, public.tasks, public.emails, public.reminders, public.assistant_messages from anon;
grant select, insert, update, delete on table public.profiles, public.meetings, public.tasks, public.emails, public.reminders, public.assistant_messages to authenticated;

alter table public.profiles enable row level security;
alter table public.meetings enable row level security;
alter table public.tasks enable row level security;
alter table public.emails enable row level security;
alter table public.reminders enable row level security;
alter table public.assistant_messages enable row level security;

create table if not exists public.meeting_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  meeting_id uuid,
  meeting_title text not null,
  action text not null check (action in (
    'created', 'updated', 'rescheduled', 'completed', 'reopened', 'deleted', 'invite_sent', 'synced_google'
  )),
  summary text not null default '',
  meeting_date date,
  start_time time,
  end_time time,
  location text not null default '',
  source text not null default 'manual',
  created_at timestamptz not null default now()
);

create index if not exists idx_meeting_history_user_created on public.meeting_history (user_id, created_at desc);
create index if not exists idx_meeting_history_user_action on public.meeting_history (user_id, action, created_at desc);

revoke all on table public.meeting_history from anon;
grant select, insert, update, delete on table public.meeting_history to authenticated;
alter table public.meeting_history enable row level security;
