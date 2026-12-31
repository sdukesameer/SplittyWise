-- ============================================================================
--  SplittyWise — Supabase schema
--  Paste into Supabase Studio → SQL Editor → Run.  Safe to re-run.
--  Currency: INR only. Split modes: equal | exact.
-- ============================================================================

create extension if not exists pgcrypto;

-- ============================================================================
--  1. TABLES
-- ============================================================================

create table if not exists public.profiles (
  id            uuid primary key references auth.users(id) on delete cascade,
  email         text not null unique,
  full_name     text not null default '',
  avatar_emoji  text not null default '🙂',
  -- A UPI virtual payment address, so settling up can open a payment app
  -- with the amount already filled instead of only recording one.
  upi_id        text,
  -- An object in the `avatars` bucket. Capped at 100 KB by the client, so a
  -- few hundred people still cost only tens of megabytes.
  avatar_path   text,
  -- Which events reach you, and which parts of the expense form you want to
  -- see. Kept as JSON because both are lists of small flags that will grow.
  notify_prefs  jsonb not null default '{}'::jsonb,
  ui_prefs      jsonb not null default '{}'::jsonb,
  -- Email notifications are off until asked for. last_email_at records when
  -- the last one went out; it is no longer a gate. Whether a mail is sent is
  -- decided per notification, by comparing it with the one before — see
  -- notifications.emailed_at, netlify/functions/notify-email.mjs, README 4.7.
  email_notify  boolean not null default false,
  last_email_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- One row per friendship, canonically ordered (user_a < user_b) so a pair can
-- never be stored twice in opposite directions.
create table if not exists public.friendships (
  id          uuid primary key default gen_random_uuid(),
  user_a      uuid not null references public.profiles(id) on delete cascade,
  user_b      uuid not null references public.profiles(id) on delete cascade,
  created_by  uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  constraint friendship_ordered check (user_a < user_b),
  constraint friendship_unique  unique (user_a, user_b)
);

create table if not exists public.groups (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(trim(name)) > 0),
  group_type      text not null default 'other'
                  check (group_type in ('trip','home','couple','event','other')),
  emoji           text not null default '👥',
  simplify_debts  boolean not null default true,
  cover_path      text,          -- object in the `covers` bucket
  -- 'paise' splits to the exact paise; 'rupee' rounds each share to a whole
  -- rupee and gives the remainder to the payer, for groups settling in cash.
  rounding        text not null default 'paise' check (rounding in ('paise','rupee')),
  whiteboard      text,          -- shared free-text notes for the group
  -- Day of the month everyone squares up on (1-31), reminded every month.
  -- A 31 in a short month falls back to that month's last day.
  settle_up_day   int check (settle_up_day between 1 and 31),
  created_by      uuid not null references public.profiles(id) on delete cascade,
  created_at      timestamptz not null default now()
);

create table if not exists public.group_members (
  group_id   uuid not null references public.groups(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  role       text not null default 'member' check (role in ('owner','member')),
  -- Which split mode new expenses in this group start on. Per member, not
  -- per group: it is a personal preference, as in the reference app.
  default_split_mode text not null default 'equal'
                     check (default_split_mode in ('equal','exact','percent','shares','adjust')),
  joined_at  timestamptz not null default now(),
  primary key (group_id, user_id)
);

-- group_id null => a plain 1:1 expense between friends.
create table if not exists public.expenses (
  id            uuid primary key default gen_random_uuid(),
  group_id      uuid references public.groups(id) on delete cascade,
  payer_id      uuid not null references public.profiles(id),
  amount        numeric(12,2) not null check (amount > 0),
  description   text not null check (length(trim(description)) > 0),
  emoji         text not null default '🧾',
  category      text not null default 'general',
  split_mode    text not null default 'equal'
                check (split_mode in ('equal','exact','percent','shares','adjust')),
  expense_date  date not null default current_date,
  notes         text,
  created_by    uuid not null references public.profiles(id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  -- Set rather than removed, so a mistaken delete is recoverable.
  deleted_at    timestamptz
);

-- Who owes what on a given expense. Splits must sum to expenses.amount;
-- enforced in create_expense() / replace_expense_splits().
create table if not exists public.expense_splits (
  id          uuid primary key default gen_random_uuid(),
  expense_id  uuid not null references public.expenses(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  amount      numeric(12,2) not null check (amount >= 0),
  unique (expense_id, user_id)
);

-- Who actually put money in. Written for every expense, including the
-- ordinary one-payer case, so the balance engine has a single code path.
-- expenses.payer_id stays as the primary payer, for "Ali paid ₹1,200" labels
-- and for rows written before this table existed.
create table if not exists public.expense_payers (
  expense_id  uuid not null references public.expenses(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  amount      numeric(12,2) not null check (amount > 0),
  primary key (expense_id, user_id)
);

-- A share link. Random token rather than an encoded user id, so an invite
-- cannot be forged to make someone your friend without their say.
create table if not exists public.invites (
  token       text primary key,
  created_by  uuid not null references public.profiles(id) on delete cascade,
  group_id    uuid references public.groups(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '14 days'
);

-- The shape of an expense plus a cadence. Rent, wifi and the maid never
-- change, so retyping them monthly is the app's most obvious pointless work.
-- The splits are stored exactly as create_expense() wants them.
create table if not exists public.recurring_expenses (
  id            uuid primary key default gen_random_uuid(),
  group_id      uuid references public.groups(id) on delete cascade,
  payer_id      uuid not null references public.profiles(id),
  amount        numeric(12,2) not null check (amount > 0),
  description   text not null check (length(trim(description)) > 0),
  emoji         text not null default '🧾',
  category      text not null default 'general',
  split_mode    text not null default 'equal',
  splits        jsonb not null,
  payers        jsonb,
  notes         text,
  cadence       text not null check (cadence in ('weekly','monthly','yearly')),
  day_of_month  int check (day_of_month between 1 and 31),
  next_run      date not null,
  last_run      date,
  runs          int not null default 0,
  active        boolean not null default true,
  created_by    uuid not null references public.profiles(id) on delete cascade,
  created_at    timestamptz not null default now()
);

-- Most disputes about an expense are a conversation, not a number, and that
-- conversation belongs next to the expense rather than lost in WhatsApp.
create table if not exists public.expense_comments (
  id          uuid primary key default gen_random_uuid(),
  expense_id  uuid not null references public.expenses(id) on delete cascade,
  author_id   uuid not null references public.profiles(id) on delete cascade,
  body        text not null check (length(trim(body)) > 0 and length(body) <= 1000),
  created_at  timestamptz not null default now()
);

-- Your own categories, and a monthly cap on any of them. Rows exist for
-- two reasons: to add a category the built-in list does not cover, and to
-- hang a budget on one that it does. `expenses.category` stays plain text,
-- so nothing has to be migrated when a category is renamed or removed.
create table if not exists public.user_categories (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references public.profiles(id) on delete cascade,
  name          text not null check (length(trim(name)) between 1 and 40),
  emoji         text not null default '🏷️',
  -- Paise per month. Null means no cap, which is not the same as zero.
  budget_paise  bigint check (budget_paise is null or budget_paise > 0),
  is_custom     boolean not null default true,
  sort_order    int not null default 0,
  created_at    timestamptz not null default now(),
  unique (user_id, name)
);

-- What you call somebody, which need not be what they call themselves.
-- Private to you: nobody is told their nickname.
create table if not exists public.nicknames (
  user_id    uuid not null references public.profiles(id) on delete cascade,
  other_id   uuid not null references public.profiles(id) on delete cascade,
  nickname   text not null check (length(trim(nickname)) between 1 and 40),
  primary key (user_id, other_id)
);

-- A split you agreed once and should never have to re-derive. `config` holds
-- whatever that mode needs: exact amounts, percentages, shares or extras.
create table if not exists public.split_presets (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  group_id    uuid references public.groups(id) on delete cascade,
  name        text not null check (length(trim(name)) between 1 and 40),
  mode        text not null check (mode in ('equal','exact','percent','shares','adjust')),
  config      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  unique (user_id, group_id, name)
);

-- What changed on an expense, and to what. "Ali changed Groceries" is not
-- checkable; "₹1,240 became ₹1,420" is.
create table if not exists public.expense_history (
  id          uuid primary key default gen_random_uuid(),
  expense_id  uuid not null references public.expenses(id) on delete cascade,
  actor_id    uuid references public.profiles(id) on delete set null,
  changed_at  timestamptz not null default now(),
  changes     jsonb not null
);

-- A payback. Never edits an expense; balances are (expenses - settlements).
create table if not exists public.settlements (
  id          uuid primary key default gen_random_uuid(),
  group_id    uuid references public.groups(id) on delete cascade,
  from_user   uuid not null references public.profiles(id),
  to_user     uuid not null references public.profiles(id),
  amount      numeric(12,2) not null check (amount > 0),
  note        text,
  settled_on  date not null default current_date,
  created_by  uuid not null references public.profiles(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- When the person who received the money agreed that they did. Null means
  -- still waiting, and a waiting payment moves nobody's balance.
  confirmed_at timestamptz,
  deleted_at  timestamptz,
  constraint settlement_distinct check (from_user <> to_user)
);

create table if not exists public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  actor_id    uuid references public.profiles(id) on delete set null,
  type        text not null,
  title       text not null,
  body        text not null default '',
  group_id    uuid references public.groups(id) on delete cascade,
  expense_id  uuid references public.expenses(id) on delete cascade,
  is_read     boolean not null default false,
  created_at  timestamptz not null default now()
);

-- One row per device that has phone notifications switched on (Web Push).
-- The keys are the browser's public half of the encryption; the matching
-- private half never leaves the phone. See README 4.11.
create table if not exists public.push_subscriptions (
  endpoint    text primary key,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  p256dh      text not null,
  auth        text not null,
  ua          text not null default '',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists idx_push_subs_user on public.push_subscriptions(user_id);

-- Columns added after the first release. Safe to re-run.
alter table public.profiles       add column if not exists upi_id      text;
alter table public.profiles       add column if not exists avatar_path text;
alter table public.profiles       add column if not exists notify_prefs jsonb not null default '{}'::jsonb;
alter table public.profiles       add column if not exists ui_prefs     jsonb not null default '{}'::jsonb;
alter table public.groups         add column if not exists rounding     text not null default 'paise';

do $$
begin
  alter table public.groups drop constraint if exists groups_rounding_check;
  alter table public.groups add constraint groups_rounding_check
    check (rounding in ('paise','rupee'));
exception when undefined_table then null;
end $$;

-- Deleting is now recoverable for thirty days rather than immediate.
alter table public.expenses    add column if not exists deleted_at timestamptz;
alter table public.settlements add column if not exists deleted_at timestamptz;

-- Payments recorded before confirmation existed already count, so they arrive
-- confirmed: the default fills them in the one time the column is added, and
-- is then dropped so that a new payment starts out waiting.
alter table public.settlements add column if not exists confirmed_at timestamptz default now();
alter table public.settlements alter column confirmed_at drop default;
alter table public.settlements add column if not exists updated_at timestamptz not null default now();

-- Receipt images are no longer stored: a scan happens on the device and the
-- picture is discarded, so nothing accumulates. The column and its bucket
-- are removed rather than left to rot.
alter table public.expenses       drop column if exists receipt_path;
alter table public.groups        add column if not exists cover_path   text;
alter table public.groups        add column if not exists whiteboard   text;
-- The itemised receipt behind an expense, when there was one: what was
-- bought, at what price, and who was in on each line.
--
-- Kept as jsonb on the expense rather than in its own table because it is
-- read and written whole, never queried across, and belongs to exactly one
-- expense. Storing it at all is a change of mind — the first version threw
-- the itemisation away and kept only a note — and the reason is editing:
-- "one egg, later split three ways" is impossible to revisit from prose.
--
-- Shape: [{ name, qty, totalPaise, kind: 'item'|'fee', who: [user_id] }]
alter table public.expenses         add column if not exists items jsonb;
alter table public.profiles      add column if not exists email_notify boolean not null default false;
alter table public.profiles      add column if not exists last_email_at timestamptz;

-- Which notifications produced an email, so the last one sent can be read
-- back and compared with the next. That replaced a fifteen-minute quiet
-- window, which threw away anything that happened to follow something else
-- — a settle reminder and being added to an expense two minutes later are
-- not the same news. Also makes a webhook retry harmless: the row is claimed
-- before the mail is sent, and a claim that fails means somebody already
-- sent it.
alter table public.notifications add column if not exists emailed_at timestamptz;
-- The same claim for phone notifications (netlify/functions/notify-push.mjs):
-- set before sending so a webhook delivered twice buzzes once, and put back
-- if no device received it. Covered by the is_read-only update grant below,
-- so nobody can stamp their own rows to suppress them.
alter table public.notifications add column if not exists pushed_at timestamptz;

-- How, and how often, somebody is emailed — one choice per person:
--   off      no email; the bell and the phone only
--   instant  one mail per important event (notify-email.mjs)
--   daily    one digest a day, at email_hour local time
--   weekly   one digest on Sunday, at email_hour
--   monthly  one digest on the 1st, at email_hour
-- Digests are sent by netlify/functions/digest.mjs; see README 4.12.
--
-- Replaces the email_notify switch, which stays — older clients still write
-- it — and is kept in step by sync_email_cadence() below: email_notify is
-- always exactly (email_cadence <> 'off'). The backfill maps the switch
-- across once; on a re-run there is nothing left to fill.
alter table public.profiles add column if not exists email_cadence text;
alter table public.profiles add column if not exists email_hour int not null default 8;
update public.profiles
   set email_cadence = case when email_notify then 'instant' else 'off' end
 where email_cadence is null;
alter table public.profiles alter column email_cadence set default 'off';
alter table public.profiles alter column email_cadence set not null;
alter table public.profiles drop constraint if exists profiles_email_cadence_check;
alter table public.profiles add constraint profiles_email_cadence_check
  check (email_cadence in ('off','instant','daily','weekly','monthly'));
alter table public.profiles drop constraint if exists profiles_email_hour_check;
alter table public.profiles add constraint profiles_email_hour_check
  check (email_hour between 0 and 23);
alter table public.groups        add column if not exists settle_up_on date;
alter table public.groups        add column if not exists settle_up_day int;

-- settle_up_on was a single calendar date, which is stale the day after it
-- passes. Carry its day-of-month across, then retire the column.
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'groups'
               and column_name = 'settle_up_on') then
    update public.groups
       set settle_up_day = extract(day from settle_up_on)::int
     where settle_up_on is not null and settle_up_day is null;
    alter table public.groups drop column settle_up_on;
  end if;
end $$;

alter table public.groups drop constraint if exists groups_settle_up_day_check;
alter table public.groups add constraint groups_settle_up_day_check
  check (settle_up_day is null or settle_up_day between 1 and 31);
alter table public.group_members add column if not exists default_split_mode text
                                 not null default 'equal';

do $$
begin
  alter table public.group_members drop constraint if exists group_members_default_split_mode_check;
  alter table public.group_members add constraint group_members_default_split_mode_check
    check (default_split_mode in ('equal','exact','percent','shares','adjust'));
exception when undefined_table then null;
end $$;

-- Widen the split-mode constraint on a database created before percentages,
-- shares and adjustments existed. Safe to re-run.
do $$
begin
  alter table public.expenses drop constraint if exists expenses_split_mode_check;
  alter table public.expenses add constraint expenses_split_mode_check
    check (split_mode in ('equal','exact','percent','shares','adjust'));
exception when undefined_table then null;
end $$;

-- ============================================================================
--  2. INDEXES
-- ============================================================================

create index if not exists idx_friendships_a       on public.friendships(user_a);
create index if not exists idx_friendships_b       on public.friendships(user_b);
create index if not exists idx_group_members_user  on public.group_members(user_id);
create index if not exists idx_expenses_group      on public.expenses(group_id);
create index if not exists idx_expenses_payer      on public.expenses(payer_id);
create index if not exists idx_expenses_date       on public.expenses(expense_date desc);
create index if not exists idx_splits_expense      on public.expense_splits(expense_id);
create index if not exists idx_payers_expense      on public.expense_payers(expense_id);
create index if not exists idx_payers_user         on public.expense_payers(user_id);
create index if not exists idx_invites_creator     on public.invites(created_by);
create index if not exists idx_recurring_due       on public.recurring_expenses(next_run)
  where active;
create index if not exists idx_recurring_creator   on public.recurring_expenses(created_by);
create index if not exists idx_comments_expense    on public.expense_comments(expense_id, created_at);
create index if not exists idx_user_categories     on public.user_categories(user_id, sort_order);
create index if not exists idx_nicknames           on public.nicknames(user_id);
create index if not exists idx_presets             on public.split_presets(user_id, group_id);
create index if not exists idx_history_expense     on public.expense_history(expense_id, changed_at desc);
-- Live rows only: every read filters on this.
create index if not exists idx_expenses_live       on public.expenses(group_id)
  where deleted_at is null;
create index if not exists idx_settlements_live    on public.settlements(group_id)
  where deleted_at is null;
create index if not exists idx_splits_user         on public.expense_splits(user_id);
create index if not exists idx_settle_from         on public.settlements(from_user);
create index if not exists idx_settle_to           on public.settlements(to_user);
create index if not exists idx_notif_user_unread   on public.notifications(user_id, is_read, created_at desc);
-- Partial: only the rows that produced an email are ever looked up this way,
-- and on a busy project that is a small fraction of the table.
create index if not exists idx_notif_emailed       on public.notifications(user_id, emailed_at desc)
  where emailed_at is not null;

-- ============================================================================
--  3. SECURITY-DEFINER HELPERS
--
--  These live in `sw`, not `public`, because `public` is the schema the REST
--  API exposes. In `public` they were callable at /rest/v1/rpc/... by the
--  anon role, and none of them checks who is asking — they cannot, since RLS
--  policies call them. So `are_friends(a, b)` was a way for anyone, signed
--  in or not, to probe who knows whom.
--
--  Policies reference them schema-qualified, so nothing depends on
--  search_path.
-- ============================================================================

create schema if not exists sw;
grant usage on schema sw to authenticated;

-- Older runs put these in `public`. Drop them there so the exposed schema
-- stops carrying a copy.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('is_group_member','is_group_owner','are_friends',
                        'group_peers','has_split','can_see_expense','can_see_profile')
  loop
    execute 'drop function ' || r.sig || ' cascade';
  end loop;
end $$;
--  These exist so RLS policies can ask "is this person in that group?" without
--  re-entering the policy they were called from (Postgres RLS recursion).
--  Each is STABLE and pins search_path.
-- ============================================================================

-- "the 3rd", "the 21st". Used in reminder text.
create or replace function sw.ordinal_day(d int)
returns text language sql immutable set search_path = '' as $$
  select d::text || case
    when d % 100 in (11, 12, 13) then 'th'
    when d % 10 = 1 then 'st'
    when d % 10 = 2 then 'nd'
    when d % 10 = 3 then 'rd'
    else 'th' end;
$$;

alter table public.profiles add column if not exists is_admin boolean not null default false;

create table if not exists public.app_settings (
  key         text primary key,
  value       jsonb not null,
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.profiles(id) on delete set null
);

create or replace function sw.is_admin(uid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = uid), false);
$$;

create or replace function sw.is_group_member(gid uuid, uid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.group_members gm
    where gm.group_id = gid and gm.user_id = uid
  );
$$;

create or replace function sw.is_group_owner(gid uuid, uid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.groups g
    where g.id = gid and g.created_by = uid
  );
$$;

create or replace function sw.are_friends(a uuid, b uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.friendships f
    where f.user_a = least(a, b) and f.user_b = greatest(a, b)
  );
$$;

-- Everyone who shares at least one group with uid (includes uid itself).
create or replace function sw.group_peers(uid uuid)
returns setof uuid language sql security definer stable set search_path = public as $$
  select distinct gm2.user_id
  from public.group_members gm1
  join public.group_members gm2 on gm2.group_id = gm1.group_id
  where gm1.user_id = uid;
$$;

create or replace function sw.has_split(eid uuid, uid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.expense_splits s
    where s.expense_id = eid and s.user_id = uid
  ) or exists (
    select 1 from public.expense_payers p
    where p.expense_id = eid and p.user_id = uid
  );
$$;

create or replace function sw.can_see_expense(eid uuid, uid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select exists (
    select 1 from public.expenses e
    where e.id = eid and (
         e.payer_id   = uid
      or e.created_by = uid
      or (e.group_id is not null and sw.is_group_member(e.group_id, uid))
      or sw.has_split(e.id, uid)
    )
  );
$$;

-- You may read a profile only if it is yours, a friend's, or a co-member's.
-- This is what stops the app from being an email-directory of every signup.
create or replace function sw.can_see_profile(target uuid, uid uuid)
returns boolean language sql security definer stable set search_path = public as $$
  select target = uid
      or sw.are_friends(uid, target)
      or exists (select 1 from sw.group_peers(uid) p where p = target);
$$;

-- ============================================================================
--  4. ROW LEVEL SECURITY
-- ============================================================================

alter table public.profiles       enable row level security;
alter table public.friendships    enable row level security;
alter table public.groups         enable row level security;
alter table public.group_members  enable row level security;
alter table public.expenses       enable row level security;
alter table public.expense_splits enable row level security;
alter table public.expense_payers enable row level security;
alter table public.invites        enable row level security;
alter table public.recurring_expenses enable row level security;
alter table public.expense_comments enable row level security;
alter table public.user_categories enable row level security;
alter table public.nicknames       enable row level security;
alter table public.split_presets   enable row level security;
alter table public.expense_history enable row level security;
alter table public.settlements    enable row level security;
alter table public.notifications  enable row level security;
alter table public.push_subscriptions enable row level security;

-- ---- profiles --------------------------------------------------------------
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles
  for select to authenticated
  using (sw.can_see_profile(id, (select auth.uid())));

drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- RLS is row-level, so the policy above let you rewrite EVERY column of your
-- own row — `email` included. notify-email.mjs mails profiles.email, so
-- pointing it at somebody else's address and switching email_notify on made
-- this app send mail, with text you wrote, to anyone you liked. It also let
-- you squat a stranger's address: add_friend_by_email() would then befriend
-- you in their place, and their own signup would fail on the unique index.
--
-- So the client gets exactly the columns the app edits, and nothing else.
-- `email` follows the login address through sync_profile_email() below;
-- is_admin keeps its trigger as well, so it is refused twice over.
-- Reading is row-level too: a friend's row carried their notification
-- settings, email schedule, last mail and whether they are an admin. The
-- screens need a name, a photo, an address and a UPI ID, so that is all
-- anyone may select. Your own settings come from my_profile() below.
revoke select on public.profiles from authenticated, anon;
grant select (id, full_name, email, avatar_emoji, avatar_path, upi_id)
  on public.profiles to authenticated;

create or replace function public.my_profile()
returns json language sql security definer stable set search_path = '' as $$
  select json_build_object(
    'id', p.id, 'full_name', p.full_name, 'email', p.email,
    'avatar_emoji', p.avatar_emoji, 'avatar_path', p.avatar_path,
    'upi_id', p.upi_id, 'notify_prefs', p.notify_prefs, 'ui_prefs', p.ui_prefs,
    'email_notify', p.email_notify, 'email_cadence', p.email_cadence,
    'email_hour', p.email_hour, 'is_admin', p.is_admin)
  from public.profiles p where p.id = auth.uid();
$$;

revoke update on public.profiles from authenticated, anon;
grant update (full_name, avatar_emoji, upi_id, avatar_path,
              notify_prefs, ui_prefs, email_notify, email_cadence, email_hour,
              updated_at)
  on public.profiles to authenticated;

-- ---- friendships -----------------------------------------------------------
drop policy if exists friendships_select on public.friendships;
create policy friendships_select on public.friendships
  for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));

-- No client INSERT. Every friendship is made by a security definer function
-- that checks how you know the person: add_friend_by_email() (you know their
-- address), add_group_peer_as_friend() (you share a group), redeem_invite()
-- (they sent you a link). A direct insert took any user id at all — and a
-- friendship is what unlocks a profile, so it was a way to read the email,
-- name and UPI ID of anybody whose id you had.
drop policy if exists friendships_insert on public.friendships;

drop policy if exists friendships_delete on public.friendships;
create policy friendships_delete on public.friendships
  for delete to authenticated
  using ((select auth.uid()) in (user_a, user_b));

-- ---- groups ----------------------------------------------------------------
drop policy if exists groups_select on public.groups;
create policy groups_select on public.groups
  for select to authenticated
  using (created_by = (select auth.uid()) or sw.is_group_member(id, (select auth.uid())));

drop policy if exists groups_insert on public.groups;
create policy groups_insert on public.groups
  for insert to authenticated
  with check (created_by = (select auth.uid()));

drop policy if exists groups_update on public.groups;
create policy groups_update on public.groups
  for update to authenticated
  using (sw.is_group_member(id, (select auth.uid())))
  with check (sw.is_group_member(id, (select auth.uid())));

-- Any member may edit the group, but only the parts of it the settings screen
-- edits. Without this a member could set created_by to themselves, which is
-- what sw.is_group_owner() and groups_delete trust — so any member could make
-- themselves the owner, remove everybody else, and delete the group with
-- every expense in it.
revoke update on public.groups from authenticated, anon;
grant update (name, group_type, emoji, simplify_debts, cover_path, rounding,
              whiteboard, settle_up_day)
  on public.groups to authenticated;

drop policy if exists groups_delete on public.groups;
create policy groups_delete on public.groups
  for delete to authenticated
  using (created_by = (select auth.uid()));

-- ---- group_members ---------------------------------------------------------
drop policy if exists group_members_select on public.group_members;
create policy group_members_select on public.group_members
  for select to authenticated
  using (sw.is_group_member(group_id, (select auth.uid()))
      or sw.is_group_owner(group_id, (select auth.uid())));

-- Any member can still add another member (Splitwise behaviour), but only
-- through create_group(), add_group_member_by_email(), add_group_members()
-- and redeem_invite(), which check that you know the person. There is no
-- client INSERT: the old policy accepted any user id, so a member could pull
-- a stranger into their group and read that stranger's profile — or put them
-- on expenses — knowing nothing but their id.
drop policy if exists group_members_insert on public.group_members;

-- Your own membership row is yours to change — that is where your personal
-- default split mode for the group lives. Only that column: `role` is not
-- yours to promote.
drop policy if exists group_members_update on public.group_members;
create policy group_members_update on public.group_members
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke update on public.group_members from authenticated, anon;
grant update (default_split_mode) on public.group_members to authenticated;

-- Leave a group yourself, or be removed by the owner.
drop policy if exists group_members_delete on public.group_members;
create policy group_members_delete on public.group_members
  for delete to authenticated
  using (user_id = (select auth.uid()) or sw.is_group_owner(group_id, (select auth.uid())));

-- ---- expenses --------------------------------------------------------------
drop policy if exists expenses_select on public.expenses;
create policy expenses_select on public.expenses
  for select to authenticated
  using (
       payer_id   = (select auth.uid())
    or created_by = (select auth.uid())
    or (group_id is not null and sw.is_group_member(group_id, (select auth.uid())))
    or sw.has_split(id, (select auth.uid()))
  );

-- No client INSERT or UPDATE. Adding, editing, binning and restoring all go
-- through create_expense(), update_expense() and set_expense_deleted(), which
-- check that everybody on the split is a friend or a member of the group.
-- (Anyone who can see a group expense can still correct it, matching
-- Splitwise — through update_expense().) The direct policies checked only
-- the expense row: you could write one with created_by = you, then move it
-- into a group you are not in, or hang splits on it for anybody's id —
-- money owed by a stranger who never met you.
drop policy if exists expenses_insert on public.expenses;
drop policy if exists expenses_update on public.expenses;

-- Deleting for good is what the Trash screen does, and only to what is
-- already in it. Anything live has to be binned first, which tells everyone
-- on it and can be undone; a straight DELETE did neither.
drop policy if exists expenses_delete on public.expenses;
create policy expenses_delete on public.expenses
  for delete to authenticated
  using (
    deleted_at is not null
    and case
      when group_id is null then (select auth.uid()) in (created_by, payer_id)
      else sw.is_group_member(group_id, (select auth.uid()))
    end
  );

-- ---- expense_splits --------------------------------------------------------
drop policy if exists splits_select on public.expense_splits;
create policy splits_select on public.expense_splits
  for select to authenticated
  using (user_id = (select auth.uid()) or sw.can_see_expense(expense_id, (select auth.uid())));

-- Read-only to clients. Splits are written only by create_expense() and
-- update_expense(), which check that they sum to the total and that every
-- person on them is somebody you share a group or a friendship with. The
-- write policies here checked neither, so anybody who could see an expense
-- could add a stranger to it, or quietly change what each person owed.
drop policy if exists splits_write on public.expense_splits;
drop policy if exists splits_write_insert on public.expense_splits;
drop policy if exists splits_write_update on public.expense_splits;
drop policy if exists splits_write_delete on public.expense_splits;

-- ---- expense_payers --------------------------------------------------------
drop policy if exists payers_select on public.expense_payers;
create policy payers_select on public.expense_payers
  for select to authenticated
  using (user_id = (select auth.uid()) or sw.can_see_expense(expense_id, (select auth.uid())));

-- Read-only to clients, for the same reason as the splits above.
drop policy if exists payers_write on public.expense_payers;
drop policy if exists payers_write_insert on public.expense_payers;
drop policy if exists payers_write_update on public.expense_payers;
drop policy if exists payers_write_delete on public.expense_payers;

-- ---- invites ---------------------------------------------------------------
-- Only your own invites are listable. Redeeming goes through
-- redeem_invite(), which is security definer, so a recipient never needs to
-- read the table and tokens cannot be enumerated.
drop policy if exists invites_select on public.invites;
create policy invites_select on public.invites
  for select to authenticated using (created_by = (select auth.uid()));

-- Minted only by create_invite(), which checks you are in the group. The
-- direct policy checked only created_by, so anybody could write an invite
-- for ANY group id, redeem it from a second account, and be let into a
-- stranger's group — every expense, every member's email.
drop policy if exists invites_insert on public.invites;

drop policy if exists invites_delete on public.invites;
create policy invites_delete on public.invites
  for delete to authenticated using (created_by = (select auth.uid()));

-- ---- recurring_expenses ----------------------------------------------------
-- Visible to whoever set it up and to anyone in the group it posts into, so
-- nobody is surprised by a bill appearing that they cannot see the rule for.
drop policy if exists recurring_select on public.recurring_expenses;
create policy recurring_select on public.recurring_expenses
  for select to authenticated
  using (
    created_by = (select auth.uid())
    or payer_id = (select auth.uid())
    or (group_id is not null and sw.is_group_member(group_id, (select auth.uid())))
  );

drop policy if exists recurring_insert on public.recurring_expenses;
create policy recurring_insert on public.recurring_expenses
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and (group_id is null or sw.is_group_member(group_id, (select auth.uid())))
  );

drop policy if exists recurring_update on public.recurring_expenses;
create policy recurring_update on public.recurring_expenses
  for update to authenticated
  using (created_by = (select auth.uid())) with check (created_by = (select auth.uid()));

drop policy if exists recurring_delete on public.recurring_expenses;
create policy recurring_delete on public.recurring_expenses
  for delete to authenticated using (created_by = (select auth.uid()));

-- ---- expense_comments ------------------------------------------------------
-- Anyone who can see the expense can read and add to the conversation, but
-- only the author can remove their own words.
drop policy if exists comments_select on public.expense_comments;
create policy comments_select on public.expense_comments
  for select to authenticated
  using (sw.can_see_expense(expense_id, (select auth.uid())));

drop policy if exists comments_insert on public.expense_comments;
create policy comments_insert on public.expense_comments
  for insert to authenticated
  with check (author_id = (select auth.uid()) and sw.can_see_expense(expense_id, (select auth.uid())));

drop policy if exists comments_delete on public.expense_comments;
create policy comments_delete on public.expense_comments
  for delete to authenticated using (author_id = (select auth.uid()));

-- ---- user_categories -------------------------------------------------------
-- Entirely private: a budget is nobody else's business, even inside a group.
drop policy if exists categories_all on public.user_categories;
create policy categories_all on public.user_categories
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---- nicknames and presets -------------------------------------------------
-- Both are entirely yours; nobody else can read either.
drop policy if exists nicknames_all on public.nicknames;
create policy nicknames_all on public.nicknames
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists presets_all on public.split_presets;
create policy presets_all on public.split_presets
  for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---- expense_history -------------------------------------------------------
-- Readable by anyone who can see the expense; written only by update_expense.
drop policy if exists history_select on public.expense_history;
create policy history_select on public.expense_history
  for select to authenticated
  using (sw.can_see_expense(expense_id, (select auth.uid())));

-- ---- settlements -----------------------------------------------------------
drop policy if exists settlements_select on public.settlements;
create policy settlements_select on public.settlements
  for select to authenticated
  using (
       (select auth.uid()) in (from_user, to_user)
    or (group_id is not null and sw.is_group_member(group_id, (select auth.uid())))
  );

-- The app records a payment with a plain insert (it is queued offline), so
-- this policy is the whole check. It used to stop at "you are one of the two
-- people": the other could be anybody's id and the group anybody's group,
-- which put a payment from a stranger into a stranger's group balances.
--
-- Now, in a group, both of you must be in it or on one of its expenses
-- (somebody who left can still have a balance to clear there). Outside any
-- group, the other person must be a friend, a co-member, or somebody you
-- share a 1:1 expense with (a removed friend can still be paid back).
drop policy if exists settlements_insert on public.settlements;
create policy settlements_insert on public.settlements
  for insert to authenticated
  with check (
    created_by = (select auth.uid())
    and (select auth.uid()) in (from_user, to_user)
    and case
      when settlements.group_id is not null then
        (
          sw.is_group_member(settlements.group_id, (select auth.uid()))
          or exists (
            select 1 from public.expenses e
            where e.group_id = settlements.group_id
              and (e.payer_id = (select auth.uid())
                   or sw.has_split(e.id, (select auth.uid())))
          )
        )
        and (
          sw.is_group_member(settlements.group_id,
            case when settlements.from_user = (select auth.uid())
                 then settlements.to_user else settlements.from_user end)
          or exists (
            select 1 from public.expenses e
            where e.group_id = settlements.group_id
              and (e.payer_id = case when settlements.from_user = (select auth.uid())
                                     then settlements.to_user else settlements.from_user end
                   or sw.has_split(e.id, case when settlements.from_user = (select auth.uid())
                                              then settlements.to_user else settlements.from_user end))
          )
        )
      else
        sw.are_friends(settlements.from_user, settlements.to_user)
        or exists (
          select 1 from sw.group_peers((select auth.uid())) p
          where p = case when settlements.from_user = (select auth.uid())
                         then settlements.to_user else settlements.from_user end
        )
        or exists (
          select 1 from public.expenses e
          where e.group_id is null
            and (e.payer_id = case when settlements.from_user = (select auth.uid())
                                   then settlements.to_user else settlements.from_user end
                 or sw.has_split(e.id, case when settlements.from_user = (select auth.uid())
                                            then settlements.to_user else settlements.from_user end))
        )
    end
  );

-- No client DELETE or UPDATE. undo_settlement() and respond_settlements() are
-- the only ways to change a payment, because both tell the other person. A
-- straight DELETE moved somebody's balance in silence.
drop policy if exists settlements_delete on public.settlements;

-- ---- notifications ---------------------------------------------------------
-- Read/flag your own only. Rows for OTHER people are written exclusively by
-- the security-definer functions below, never by the client.
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- The client marks notifications read through mark_all_notifications_read(),
-- and never writes this table directly. So `authenticated` needs no more
-- than is_read, and that matters now emailed_at exists: with the blanket
-- update grant Supabase hands out, anybody could stamp their own row as
-- already-sent and quietly suppress their own mail, or rewrite what counts
-- as "the last one sent".
revoke update on public.notifications from authenticated;
grant update (is_read) on public.notifications to authenticated;

drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications
  for delete to authenticated using (user_id = (select auth.uid()));

-- ---- push_subscriptions ----------------------------------------------------
-- You can see your own devices and nothing else. Writes go only through
-- save_push_subscription() and remove_push_subscription(); the Netlify
-- function reads every row with the service key, which bypasses RLS.
drop policy if exists push_subscriptions_select on public.push_subscriptions;
create policy push_subscriptions_select on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));

revoke insert, update, delete on public.push_subscriptions from authenticated, anon;

-- ============================================================================
--  5. SIGNUP HOOK — mirror auth.users into profiles
-- ============================================================================

-- handle_new_user() is defined in section 12, because it also enforces the
-- ban list, the signups switch and invite-only mode — all of which live
-- there. Defining it twice in one file would mean whichever came last won,
-- silently, so it is defined once, later — and its trigger is created there
-- too, since `create trigger` needs the function to exist already and would
-- fail here on a database being set up for the first time.

-- ============================================================================
--  6. FRIENDS
-- ============================================================================

-- Adding somebody by address hands back their name and opens their profile
-- (UPI ID and photo included), and "nobody uses that address" is an answer
-- too, so both are limited: forty people and twenty unknown addresses an
-- hour, which nobody reaches by hand. Every lookup is counted in a table of
-- its own: who, when and whether it was found, never the address.
create table if not exists public.email_lookups (
  user_id  uuid not null references public.profiles(id) on delete cascade,
  found    boolean not null,
  at       timestamptz not null default now()
);
create index if not exists idx_email_lookups_user on public.email_lookups(user_id, at);
alter table public.email_lookups enable row level security;
revoke all on public.email_lookups from anon, authenticated;
drop policy if exists email_lookups_admin on public.email_lookups;
create policy email_lookups_admin on public.email_lookups
  for select to authenticated using ((select sw.is_admin((select auth.uid()))));

create or replace function sw.note_email_lookup(uid uuid, was_found boolean)
returns void language sql security definer set search_path = '' as $$
  delete from public.email_lookups where user_id = uid and at < now() - interval '1 hour';
  insert into public.email_lookups (user_id, found) values (uid, was_found);
$$;

create or replace function sw.limit_adds_by_email(uid uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  hits   int;
  misses int;
begin
  -- A lookup that cannot be counted is not answered at all.
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'This has to be sent as a POST.' using errcode = 'read_only_sql_transaction';
  end if;
  -- One at a time per person, or a burst sent together is all counted as none.
  perform pg_advisory_xact_lock(hashtextextended('email-lookup:' || uid, 0));
  select count(*) filter (where l.found), count(*) filter (where not l.found)
    into hits, misses
    from public.email_lookups l
   where l.user_id = uid and l.at > now() - interval '1 hour';
  if hits >= 40 then
    raise exception 'You have added a lot of people in the last hour. Try again later.'
      using errcode = 'check_violation';
  end if;
  if misses >= 20 then
    raise exception 'You have tried a lot of addresses in the last hour. Try again later.'
      using errcode = 'check_violation';
  end if;
end $$;

-- Look a person up by email and befriend them in one hop. SECURITY DEFINER
-- because the caller cannot (and must not be able to) SELECT profiles they
-- aren't already connected to — that would make emails enumerable.
-- Returns {ok:false, error:'no_user'|'self'|'already'} or {ok:true, ...profile}.
create or replace function public.add_friend_by_email(friend_email text)
returns json language plpgsql security definer set search_path = public as $$
declare
  me        uuid := auth.uid();
  my_name   text;
  target    public.profiles;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  perform sw.limit_adds_by_email(me);

  select * into target from public.profiles
  where email = lower(trim(friend_email));

  if target.id is null then
    perform sw.note_email_lookup(me, false);
    return json_build_object('ok', false, 'error', 'no_user');
  end if;
  if target.id = me   then return json_build_object('ok', false, 'error', 'self');    end if;
  if sw.are_friends(me, target.id) then
    return json_build_object('ok', false, 'error', 'already');
  end if;

  insert into public.friendships (user_a, user_b, created_by)
  values (least(me, target.id), greatest(me, target.id), me);
  perform sw.note_email_lookup(me, true);

  select full_name into my_name from public.profiles where id = me;

  insert into public.notifications (user_id, actor_id, type, title, body)
  values (target.id, me, 'friend_added',
          my_name || ' added you as a friend',
          'You can start splitting expenses together.');

  return json_build_object(
    'ok', true,
    'id', target.id,
    'email', target.email,
    'full_name', target.full_name,
    'avatar_emoji', target.avatar_emoji
  );
end $$;

-- Somebody you share a group with, added as a friend from inside that group.
--
-- add_friend_by_email() cannot serve this. You can see a co-member's name on
-- the group screen without knowing their address, and asking two people to
-- swap emails so they can record a split they are already sharing is silly.
--
-- The gate is the shared group, checked here rather than taken from the
-- client: both of you must be in the group named. So this grants no reach
-- that is not already there — it is the same set of people whose profiles
-- sw.can_see_profile() already lets you read.
--
-- "You are not in that group" and "they are not in that group" return the
-- same refusal on purpose. Told apart, this would answer "is X in group Y?"
-- for any group id, to anybody.
create or replace function public.add_group_peer_as_friend(
  p_group_id uuid,
  p_user_id  uuid
)
returns json language plpgsql security definer set search_path = public as $$
declare
  me       uuid := auth.uid();
  my_name  text;
  gname    text;
  target   public.profiles;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  if p_user_id = me then
    return json_build_object('ok', false, 'error', 'self');
  end if;

  if not exists (select 1 from public.group_members
                 where group_id = p_group_id and user_id = me)
     or not exists (select 1 from public.group_members
                    where group_id = p_group_id and user_id = p_user_id) then
    return json_build_object('ok', false, 'error', 'not_shared');
  end if;

  if sw.are_friends(me, p_user_id) then
    return json_build_object('ok', false, 'error', 'already');
  end if;

  select * into target from public.profiles where id = p_user_id;
  if target.id is null then
    return json_build_object('ok', false, 'error', 'no_user');
  end if;

  insert into public.friendships (user_a, user_b, created_by)
  values (least(me, p_user_id), greatest(me, p_user_id), me);

  select full_name into my_name from public.profiles where id = me;
  select name into gname from public.groups where id = p_group_id;

  insert into public.notifications
    (user_id, actor_id, type, title, body, group_id)
  values (
    p_user_id, me, 'friend_added',
    coalesce(my_name, 'Somebody') || ' added you as a friend',
    coalesce('You are both in ' || gname || '. ', '') ||
      'You can split expenses outside it now too.',
    p_group_id
  );

  return json_build_object('ok', true, 'id', target.id,
    'full_name', target.full_name, 'avatar_emoji', target.avatar_emoji);
end $$;

-- ============================================================================
--  7. GROUPS
-- ============================================================================

-- Create a group and enrol the creator as owner atomically, so the group can
-- never exist with nobody in it.
create or replace function public.create_group(
  p_name        text,
  p_group_type  text default 'other',
  p_emoji       text default '👥'
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  me  uuid := auth.uid();
  gid uuid;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  if length(trim(coalesce(p_name, ''))) = 0 then
    raise exception 'Group name is required';
  end if;

  insert into public.groups (name, group_type, emoji, created_by)
  values (trim(p_name), coalesce(p_group_type, 'other'), coalesce(p_emoji, '👥'), me)
  returning id into gid;

  insert into public.group_members (group_id, user_id, role)
  values (gid, me, 'owner');

  return gid;
end $$;

create or replace function public.add_group_member_by_email(
  p_group_id uuid,
  p_email    text
) returns json language plpgsql security definer set search_path = public as $$
declare
  me       uuid := auth.uid();
  my_name  text;
  gname    text;
  target   public.profiles;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  if not sw.is_group_member(p_group_id, me) then
    raise exception 'You are not a member of this group';
  end if;
  perform sw.limit_adds_by_email(me);

  select * into target from public.profiles where email = lower(trim(p_email));
  if target.id is null then
    perform sw.note_email_lookup(me, false);
    return json_build_object('ok', false, 'error', 'no_user');
  end if;

  if sw.is_group_member(p_group_id, target.id) then
    return json_build_object('ok', false, 'error', 'already');
  end if;

  insert into public.group_members (group_id, user_id) values (p_group_id, target.id);
  perform sw.note_email_lookup(me, true);

  -- Sharing a group implies knowing each other, so mirror Splitwise and
  -- auto-friend them. Keeps 1:1 balances reachable after the group is gone.
  if target.id <> me and not sw.are_friends(me, target.id) then
    insert into public.friendships (user_a, user_b, created_by)
    values (least(me, target.id), greatest(me, target.id), me)
    on conflict do nothing;
  end if;

  select full_name into my_name from public.profiles where id = me;
  select name      into gname   from public.groups   where id = p_group_id;

  insert into public.notifications (user_id, actor_id, type, title, body, group_id)
  values (target.id, me, 'group_added',
          my_name || ' added you to ' || gname, 'Tap to see the group.', p_group_id);

  return json_build_object(
    'ok', true,
    'id', target.id,
    'email', target.email,
    'full_name', target.full_name,
    'avatar_emoji', target.avatar_emoji
  );
end $$;

-- Add several friends to a group at once, so nobody has to retype an email
-- address they already have as a friend.
create or replace function public.add_group_members(
  p_group_id uuid,
  p_user_ids uuid[]
) returns json language plpgsql security definer set search_path = public as $$
declare
  me       uuid := auth.uid();
  my_name  text;
  gname    text;
  uid      uuid;
  added    int := 0;
  skipped  int := 0;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  if not sw.is_group_member(p_group_id, me) then
    raise exception 'You are not a member of this group';
  end if;

  select full_name into my_name from public.profiles where id = me;
  select name      into gname   from public.groups   where id = p_group_id;

  foreach uid in array coalesce(p_user_ids, '{}'::uuid[])
  loop
    -- Only people you already know: a friend, or someone already sharing a
    -- group with you. Otherwise this would be a way to pull in strangers.
    if uid = me
       or sw.is_group_member(p_group_id, uid)
       or not (sw.are_friends(me, uid)
               or exists (select 1 from sw.group_peers(me) g where g = uid))
    then
      skipped := skipped + 1;
      continue;
    end if;

    insert into public.group_members (group_id, user_id) values (p_group_id, uid)
    on conflict do nothing;

    if not sw.are_friends(me, uid) then
      insert into public.friendships (user_a, user_b, created_by)
      values (least(me, uid), greatest(me, uid), me)
      on conflict do nothing;
    end if;

    insert into public.notifications (user_id, actor_id, type, title, body, group_id)
    values (uid, me, 'group_added',
            my_name || ' added you to ' || gname, 'Tap to see the group.', p_group_id);

    added := added + 1;
  end loop;

  return json_build_object('ok', true, 'added', added, 'skipped', skipped);
end $$;

-- ============================================================================
--  7b. INVITE LINKS
-- ============================================================================

-- Mint a share link. Optionally tied to a group, so opening it both befriends
-- the inviter and joins the group.
create or replace function public.create_invite(
  p_group_id uuid default null
) returns json language plpgsql security definer set search_path = public as $$
declare
  me    uuid := auth.uid();
  tok   text;
begin
  if me is null then raise exception 'Not authenticated'; end if;

  if p_group_id is not null and not sw.is_group_member(p_group_id, me) then
    raise exception 'You are not a member of this group';
  end if;

  -- 128 random bits as hex. Random rather than an encoded user id, so a
  -- link cannot be forged to make someone your friend.
  --
  -- gen_random_uuid() and not gen_random_bytes(): pgcrypto lives in the
  -- `extensions` schema on Supabase, and this function pins
  -- search_path = public, so gen_random_bytes was simply not visible —
  -- every "Invite with a link" failed with "function gen_random_bytes(integer)
  -- does not exist". gen_random_uuid is core Postgres, so it needs no
  -- extension and no widened search_path. Hex is already URL-safe.
  tok := replace(gen_random_uuid()::text, '-', '');

  insert into public.invites (token, created_by, group_id)
  values (tok, me, p_group_id);

  return json_build_object('ok', true, 'token', tok,
                           'expires_at', (now() + interval '14 days')::text);
end $$;

-- Redeem one. Security definer because the recipient has no read access to
-- invites at all, which is what stops tokens being enumerated.
create or replace function public.redeem_invite(
  p_token text
) returns json language plpgsql security definer set search_path = public as $$
declare
  me       uuid := auth.uid();
  inv      public.invites;
  inviter  public.profiles;
  my_name  text;
  gname    text;
  joined   boolean := false;
begin
  if me is null then raise exception 'Not authenticated'; end if;

  select * into inv from public.invites where token = trim(p_token);
  if inv.token is null then
    return json_build_object('ok', false, 'error', 'invalid');
  end if;
  if inv.expires_at < now() then
    return json_build_object('ok', false, 'error', 'expired');
  end if;
  if inv.created_by = me then
    return json_build_object('ok', false, 'error', 'self');
  end if;

  select * into inviter from public.profiles where id = inv.created_by;
  select full_name into my_name from public.profiles where id = me;

  if not sw.are_friends(me, inv.created_by) then
    insert into public.friendships (user_a, user_b, created_by)
    values (least(me, inv.created_by), greatest(me, inv.created_by), inv.created_by)
    on conflict do nothing;
  end if;

  if inv.group_id is not null and not sw.is_group_member(inv.group_id, me) then
    insert into public.group_members (group_id, user_id) values (inv.group_id, me)
    on conflict do nothing;
    select name into gname from public.groups where id = inv.group_id;
    joined := true;
  end if;

  -- Tell the inviter it worked, so they are not left wondering.
  insert into public.notifications (user_id, actor_id, type, title, body, group_id)
  values (inv.created_by, me, 'invite_accepted',
          my_name || ' joined from your invite',
          coalesce('Added to ' || gname, 'You are now friends.'), inv.group_id);

  return json_build_object('ok', true,
                           'inviter', inviter.full_name,
                           'group', gname,
                           'joined_group', joined);
end $$;

-- ============================================================================
--  8. EXPENSES
--  Written through an RPC so that the expense row, its splits, and the
--  notification fan-out either all land or none do. p_splits is
--  [{"user_id": "...", "amount": 123.45}, ...] and must sum to p_amount.
-- ============================================================================

-- Adding a parameter changes the signature, and `create or replace` would
-- leave the old one behind as an overload, making every call ambiguous.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'create_expense'
  loop
    execute 'drop function ' || r.sig;
  end loop;
end $$;

create or replace function public.create_expense(
  p_amount       numeric,
  p_description  text,
  p_splits       jsonb,
  p_payer_id     uuid    default null,
  p_group_id     uuid    default null,
  p_emoji        text    default '🧾',
  p_category     text    default 'general',
  p_split_mode   text    default 'equal',
  p_expense_date date    default current_date,
  p_notes        text    default null,
  p_payers       jsonb   default null,
  p_items        jsonb   default null,
  p_id           uuid    default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare
  me          uuid := auth.uid();
  payer       uuid := coalesce(p_payer_id, auth.uid());
  payers      jsonb;
  eid         uuid;
  split_total numeric(12,2);
  payer_total numeric(12,2);
  n_splits    int;
  n_payers    int;
  bad         uuid;
  actor_name  text;
  gname       text;
begin
  if me is null then raise exception 'Not authenticated'; end if;

  -- The app picks p_id, so one sent twice is saved once. This is a repeat of one
  -- that already arrived: nothing is written or announced again.
  if exists (select 1 from public.expenses where id = p_id and created_by = me) then
    return p_id;
  end if;

  -- One payer is just the one-row case of many, so normalise immediately and
  -- keep a single code path from here on.
  payers := coalesce(p_payers, jsonb_build_array(
    jsonb_build_object('user_id', payer, 'amount', round(p_amount, 2))));

  -- ---- shape checks --------------------------------------------------------
  if p_splits is null or jsonb_typeof(p_splits) <> 'array' then
    raise exception 'p_splits must be a JSON array';
  end if;
  if jsonb_typeof(payers) <> 'array' then
    raise exception 'p_payers must be a JSON array';
  end if;

  select count(*), coalesce(sum((s->>'amount')::numeric), 0)
    into n_splits, split_total
    from jsonb_array_elements(p_splits) s;

  select count(*), coalesce(sum((s->>'amount')::numeric), 0)
    into n_payers, payer_total
    from jsonb_array_elements(payers) s;

  if n_splits = 0 then raise exception 'An expense needs at least one split'; end if;
  if n_payers = 0 then raise exception 'An expense needs at least one payer'; end if;

  if n_splits <> (
    select count(distinct (s->>'user_id')::uuid) from jsonb_array_elements(p_splits) s
  ) then
    raise exception 'The same person is listed twice in the split';
  end if;

  if n_payers <> (
    select count(distinct (s->>'user_id')::uuid) from jsonb_array_elements(payers) s
  ) then
    raise exception 'The same person is listed twice as a payer';
  end if;

  if split_total <> round(p_amount, 2) then
    raise exception 'Splits total %, expense is % — they must match',
      split_total, round(p_amount, 2);
  end if;

  if payer_total <> round(p_amount, 2) then
    raise exception 'Payments total %, expense is % — they must match',
      payer_total, round(p_amount, 2);
  end if;

  -- The primary payer, used for "Ali paid ₹1,200" labels, is whoever put in
  -- the most.
  select (s->>'user_id')::uuid into payer
    from jsonb_array_elements(payers) s
    order by (s->>'amount')::numeric desc, (s->>'user_id')
    limit 1;

  -- ---- authorisation -------------------------------------------------------
  if p_group_id is not null then
    if not sw.is_group_member(p_group_id, me) then
      raise exception 'You are not a member of this group';
    end if;
    select u into bad from (
      select (s->>'user_id')::uuid as u from jsonb_array_elements(p_splits) s
      union
      select (s->>'user_id')::uuid from jsonb_array_elements(payers) s
    ) everyone
    where not sw.is_group_member(p_group_id, u)
    limit 1;
    if bad is not null then
      raise exception 'User % is not a member of this group', bad;
    end if;
  else
    select u into bad from (
      select (s->>'user_id')::uuid as u from jsonb_array_elements(p_splits) s
      union
      select (s->>'user_id')::uuid from jsonb_array_elements(payers) s
    ) everyone
    where u <> me and not sw.are_friends(me, u)
    limit 1;
    if bad is not null then
      raise exception 'User % is not one of your friends', bad;
    end if;
  end if;

  -- ---- write ---------------------------------------------------------------
  insert into public.expenses (
    id, group_id, payer_id, amount, description, emoji, category,
    split_mode, expense_date, notes, created_by
  ) values (
    coalesce(p_id, gen_random_uuid()), p_group_id, payer, round(p_amount, 2), trim(p_description),
    coalesce(p_emoji, '🧾'), coalesce(p_category, 'general'),
    coalesce(p_split_mode, 'equal'), coalesce(p_expense_date, current_date),
    nullif(trim(coalesce(p_notes, '')), ''), me
  ) on conflict (id) do nothing returning id into eid;

  -- Both copies came at the same moment, and the other one was first.
  if eid is null then
    if exists (select 1 from public.expenses where id = p_id and created_by = me) then
      return p_id;
    end if;
    raise exception 'Could not save that expense. Try again.';
  end if;

  if p_items is not null and jsonb_array_length(p_items) > 0 then
    update public.expenses set items = p_items where id = eid;
  end if;

  insert into public.expense_splits (expense_id, user_id, amount)
  select eid, (s->>'user_id')::uuid, round((s->>'amount')::numeric, 2)
  from jsonb_array_elements(p_splits) s;

  insert into public.expense_payers (expense_id, user_id, amount)
  select eid, (s->>'user_id')::uuid, round((s->>'amount')::numeric, 2)
  from jsonb_array_elements(payers) s;

  -- ---- notify everyone but the actor --------------------------------------
  select full_name into actor_name from public.profiles where id = me;
  if p_group_id is not null then
    select name into gname from public.groups where id = p_group_id;
  end if;

  -- Everyone on the split, the actor included. Your own row lands read, so
  -- it shows in Activity as a record of what you did without ever putting an
  -- unread badge on the bell for your own action.
  insert into public.notifications
    (user_id, actor_id, type, title, body, group_id, expense_id, is_read)
  select sp.user_id, me, 'expense_added',
         case when sp.user_id = me then 'You added "'
              else actor_name || ' added "' end || trim(p_description) || '"',
         '₹' || to_char(round(p_amount, 2), 'FM999999990.00')
             || coalesce(' in ' || gname, '')
             || ' · your share ₹' || to_char(sp.amount, 'FM999999990.00'),
         p_group_id, eid, sp.user_id = me
  from public.expense_splits sp
  where sp.expense_id = eid;

  -- Paid for it but left yourself off the split: still your expense to see.
  if not exists (select 1 from public.expense_splits
                 where expense_id = eid and user_id = me) then
    insert into public.notifications
      (user_id, actor_id, type, title, body, group_id, expense_id, is_read)
    values (me, me, 'expense_added',
            'You added "' || trim(p_description) || '"',
            '₹' || to_char(round(p_amount, 2), 'FM999999990.00')
                || coalesce(' in ' || gname, '') || ' · none of it yours',
            p_group_id, eid, true);
  end if;

  return eid;
end $$;

-- Edit an expense and swap its splits in one transaction. RLS on expenses
-- decides whether the caller is allowed to touch this row at all.
--
-- p_group_id is always sent by the client and always applied: null means the
-- expense is not in a group. Without it, moving an expense between groups
-- would rewrite the splits to the new members while leaving group_id on the
-- old group — participants who are not in their own expense's group.
--
-- Adding a parameter changes the signature, and `create or replace` would
-- leave the old one behind as an overload, making every RPC call ambiguous.
-- So drop every existing version first.
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'update_expense'
  loop
    execute 'drop function ' || r.sig;
  end loop;
end $$;

create or replace function public.update_expense(
  p_expense_id   uuid,
  p_amount       numeric,
  p_description  text,
  p_splits       jsonb,
  p_payer_id     uuid default null,
  p_group_id     uuid default null,
  p_emoji        text default null,
  p_category     text default null,
  p_split_mode   text default null,
  p_expense_date date default null,
  p_notes        text default null,
  p_payers       jsonb default null,
  p_items        jsonb default null
) returns void language plpgsql security definer set search_path = public as $$
declare
  me          uuid := auth.uid();
  payer       uuid;
  payers      jsonb;
  split_total numeric(12,2);
  payer_total numeric(12,2);
  n_splits    int;
  bad         uuid;
  was_on      uuid[];
  actor_name  text;
  gname       text;
  before_row  public.expenses;
  diff        jsonb := '{}'::jsonb;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  if not sw.can_see_expense(p_expense_id, me) then
    raise exception 'You cannot edit this expense';
  end if;

  select * into before_row from public.expenses where id = p_expense_id;
  if before_row.group_id is not null and not sw.is_group_member(before_row.group_id, me) then
    raise exception 'You are no longer in this group';
  end if;
  payer := coalesce(p_payer_id, before_row.payer_id);

  payers := coalesce(p_payers, jsonb_build_array(
    jsonb_build_object('user_id', payer, 'amount', round(p_amount, 2))));

  -- ---- shape checks --------------------------------------------------------
  if p_splits is null or jsonb_typeof(p_splits) <> 'array' then
    raise exception 'p_splits must be a JSON array';
  end if;

  select count(*), coalesce(sum((s->>'amount')::numeric), 0)
    into n_splits, split_total
    from jsonb_array_elements(p_splits) s;

  select coalesce(sum((s->>'amount')::numeric), 0) into payer_total
    from jsonb_array_elements(payers) s;

  if n_splits = 0 then raise exception 'An expense needs at least one split'; end if;

  if n_splits <> (
    select count(distinct (s->>'user_id')::uuid) from jsonb_array_elements(p_splits) s
  ) then
    raise exception 'The same person is listed twice in the split';
  end if;

  if split_total <> round(p_amount, 2) then
    raise exception 'Splits total %, expense is % — they must match',
      split_total, round(p_amount, 2);
  end if;

  if payer_total <> round(p_amount, 2) then
    raise exception 'Payments total %, expense is % — they must match',
      payer_total, round(p_amount, 2);
  end if;

  select (s->>'user_id')::uuid into payer
    from jsonb_array_elements(payers) s
    order by (s->>'amount')::numeric desc, (s->>'user_id')
    limit 1;

  -- ---- authorisation, same rules as creating one ---------------------------
  if p_group_id is not null then
    if not sw.is_group_member(p_group_id, me) then
      raise exception 'You are not a member of this group';
    end if;
    select u into bad from (
      select (s->>'user_id')::uuid as u from jsonb_array_elements(p_splits) s
      union
      select (s->>'user_id')::uuid from jsonb_array_elements(payers) s
    ) everyone
    where not sw.is_group_member(p_group_id, u)
    limit 1;
    if bad is not null then
      raise exception 'User % is not a member of this group', bad;
    end if;
  else
    select u into bad from (
      select (s->>'user_id')::uuid as u from jsonb_array_elements(p_splits) s
      union
      select (s->>'user_id')::uuid from jsonb_array_elements(payers) s
    ) everyone
    where u <> me and not sw.are_friends(me, u)
    limit 1;
    if bad is not null then
      raise exception 'User % is not one of your friends', bad;
    end if;
  end if;

  -- ---- write ---------------------------------------------------------------
  update public.expenses set
    amount       = round(p_amount, 2),
    description  = trim(p_description),
    payer_id     = payer,
    group_id     = p_group_id,
    emoji        = coalesce(p_emoji, emoji),
    category     = coalesce(p_category, category),
    split_mode   = coalesce(p_split_mode, split_mode),
    expense_date = coalesce(p_expense_date, expense_date),
    notes        = nullif(trim(coalesce(p_notes, '')), ''),
    updated_at   = now()
  where id = p_expense_id;

  -- Capture who was on it before, so people removed by this edit are told
  -- too — otherwise a share silently vanishes from their balance.
  select array_agg(user_id) into was_on
    from public.expense_splits where expense_id = p_expense_id;

  delete from public.expense_splits where expense_id = p_expense_id;
  insert into public.expense_splits (expense_id, user_id, amount)
  select p_expense_id, (s->>'user_id')::uuid, round((s->>'amount')::numeric, 2)
  from jsonb_array_elements(p_splits) s;

  delete from public.expense_payers where expense_id = p_expense_id;
  insert into public.expense_payers (expense_id, user_id, amount)
  select p_expense_id, (s->>'user_id')::uuid, round((s->>'amount')::numeric, 2)
  from jsonb_array_elements(payers) s;

  -- Only the fields that actually moved, so the history reads as a change
  -- rather than a snapshot.
  if before_row.amount <> round(p_amount, 2) then
    diff := diff || jsonb_build_object('amount',
      jsonb_build_object('from', before_row.amount, 'to', round(p_amount, 2)));
  end if;
  if before_row.description <> trim(p_description) then
    diff := diff || jsonb_build_object('description',
      jsonb_build_object('from', before_row.description, 'to', trim(p_description)));
  end if;
  if before_row.payer_id <> payer then
    diff := diff || jsonb_build_object('payer',
      jsonb_build_object('from', before_row.payer_id, 'to', payer));
  end if;
  if coalesce(before_row.group_id::text, '') <> coalesce(p_group_id::text, '') then
    diff := diff || jsonb_build_object('group',
      jsonb_build_object('from', before_row.group_id, 'to', p_group_id));
  end if;
  if before_row.expense_date <> coalesce(p_expense_date, before_row.expense_date) then
    diff := diff || jsonb_build_object('date',
      jsonb_build_object('from', before_row.expense_date,
                         'to', coalesce(p_expense_date, before_row.expense_date)));
  end if;
  if before_row.split_mode <> coalesce(p_split_mode, before_row.split_mode) then
    diff := diff || jsonb_build_object('split',
      jsonb_build_object('from', before_row.split_mode,
                         'to', coalesce(p_split_mode, before_row.split_mode)));
  end if;

  if diff <> '{}'::jsonb then
    insert into public.expense_history (expense_id, actor_id, changes)
    values (p_expense_id, me, diff);
  end if;

  -- Null means "leave the itemisation alone"; an empty array clears it. An
  -- edit that never opened the itemiser must not silently discard it.
  if p_items is not null then
    update public.expenses
       set items = case when jsonb_array_length(p_items) > 0 then p_items else null end
     where id = p_expense_id;
  end if;

  select full_name into actor_name from public.profiles where id = me;
  if p_group_id is not null then
    select name into gname from public.groups where id = p_group_id;
  end if;

  -- Somebody who was not on this expense a moment ago is not being told
  -- that something "changed" — they are being told they are now on it, and
  -- for how much. That is a different message and a different decision to
  -- make about it, so it is a different type with its own switch.
  insert into public.notifications
    (user_id, actor_id, type, title, body, group_id, expense_id, is_read)
  select t.uid, me,
         case when t.was_there or t.uid = me then 'expense_updated'
              else 'added_to_expense' end,
         case
           when t.uid = me then 'You changed "' || trim(p_description) || '"'
           when t.was_there then actor_name || ' changed "' || trim(p_description) || '"'
           else actor_name || ' added you to "' || trim(p_description) || '"'
         end,
         case
           when t.was_there or t.uid = me
             then '₹' || to_char(round(p_amount, 2), 'FM999999990.00')
                      || coalesce(' in ' || gname, '')
           else 'Your share is ₹' ||
                to_char(coalesce((select round((s->>'amount')::numeric, 2)
                                  from jsonb_array_elements(p_splits) s
                                  where (s->>'user_id')::uuid = t.uid), 0),
                        'FM999999990.00')
                || ' of ₹' || to_char(round(p_amount, 2), 'FM999999990.00')
                || coalesce(' in ' || gname, '')
         end,
         p_group_id, p_expense_id, t.uid = me
  from (
    select uid, bool_or(was_there) as was_there
    from (
      select unnest(coalesce(was_on, '{}'::uuid[])) as uid, true as was_there
      union all
      select (s->>'user_id')::uuid, false from jsonb_array_elements(p_splits) s
      union all
      select me, true
    ) all_touched
    group by uid
  ) t;
end $$;

-- ============================================================================
--  8b. RECURRING EXPENSES
-- ============================================================================

-- Advance a date by one cadence step, keeping the intended day of the month.
-- Adding an interval repeatedly would drift: 31 Jan clamps to 28 Feb, and
-- from then on every later month is the 28th.
create or replace function public.next_occurrence(
  p_from     date,
  p_cadence  text,
  p_day      int default null
) returns date language plpgsql immutable set search_path = public as $$
declare
  first_of_next date;
  days_in       int;
begin
  if p_cadence = 'weekly' then return p_from + 7; end if;
  if p_cadence = 'yearly' then return (p_from + interval '1 year')::date; end if;

  first_of_next := (date_trunc('month', p_from) + interval '1 month')::date;
  days_in := extract(day from (date_trunc('month', first_of_next)
                               + interval '1 month - 1 day'))::int;
  return first_of_next
         + (least(coalesce(p_day, extract(day from p_from)::int), days_in) - 1);
end $$;

-- ---------------------------------------------------------------------------
--  Bills whose amount is not known yet
--
--  Electricity is due on the 2nd, but the figure is different every month. A
--  rule with `ask` set does not post an expense on its day. It leaves a blank
--  bill in pending_bills, and the people in `ask` are reminded every morning
--  until one of them adds the amount or skips it.
--
--  A blank bill is not an expense: it has no amount, so it can move nobody's
--  balance. It becomes one when somebody saves the form, through the ordinary
--  create_expense() with the bill's own id as p_id. The trigger below closes
--  the bill in that same transaction, so two people filling it in at once, or
--  one phone sending it twice, still make one expense.
-- ---------------------------------------------------------------------------

-- Who is asked for the amount. Null is an ordinary rule with a fixed amount.
alter table public.recurring_expenses add column if not exists ask uuid[];
-- A bill may have no amount at all. When it has one, it is last time's, and
-- only its proportions are used.
alter table public.recurring_expenses alter column amount drop not null;
alter table public.recurring_expenses drop constraint if exists recurring_amount_or_ask;
alter table public.recurring_expenses add constraint recurring_amount_or_ask
  check (case when ask is null then amount is not null
              else cardinality(ask) between 1 and 20 end);

create table if not exists public.pending_bills (
  -- Becomes the expense's id once it is filled in.
  id           uuid primary key default gen_random_uuid(),
  -- A bill already waiting outlives its rule, as posted expenses do.
  rule_id      uuid references public.recurring_expenses(id) on delete set null,
  group_id     uuid references public.groups(id) on delete cascade,
  payer_id     uuid references public.profiles(id) on delete set null,
  amount       numeric(12,2),
  description  text not null,
  emoji        text not null default '🧾',
  category     text not null default 'general',
  split_mode   text not null default 'equal',
  splits       jsonb not null,
  notes        text,
  due_on       date not null,
  ask          uuid[] not null,
  created_by   uuid not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  -- One of these two, once it is no longer waiting.
  filled_at    timestamptz,
  skipped_at   timestamptz,
  closed_by    uuid references public.profiles(id) on delete set null,
  constraint pending_bills_one_a_day unique (rule_id, due_on)
);
create index if not exists idx_pending_bills_open    on public.pending_bills(due_on)
  where filled_at is null and skipped_at is null;
create index if not exists idx_pending_bills_group   on public.pending_bills(group_id);
create index if not exists idx_pending_bills_creator on public.pending_bills(created_by);
create index if not exists idx_pending_bills_payer   on public.pending_bills(payer_id);
create index if not exists idx_pending_bills_closer  on public.pending_bills(closed_by);

-- Which bill a reminder is about, so tapping it opens the right form.
alter table public.notifications add column if not exists bill_id uuid
  references public.pending_bills(id) on delete cascade;
create index if not exists idx_notifications_bill on public.notifications(bill_id)
  where bill_id is not null;

-- Whether somebody may see a bill and fill it in: its group, or without a
-- group whoever set it up, pays for it or is asked about it.
create or replace function sw.can_see_bill(b public.pending_bills, uid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when b.group_id is not null then sw.is_group_member(b.group_id, uid)
              else uid = b.created_by or uid = b.payer_id or uid = any(b.ask) end;
$$;

-- Whether they could also save it as an expense. Without a group,
-- create_expense() wants a friend of everybody on it, and friends part.
create or replace function sw.can_fill_bill(b public.pending_bills, uid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select sw.can_see_bill(b, uid) and (b.group_id is not null or not exists (
    select 1 from (
      select (x->>'user_id')::uuid as u from jsonb_array_elements(b.splits) x
      union select b.payer_id
      union select b.created_by
    ) everyone
    where u <> uid and not sw.are_friends(uid, u)));
$$;

-- Read only. The jobs, create_expense() and skip_bill() do the writing.
alter table public.pending_bills enable row level security;
revoke all on public.pending_bills from anon, authenticated;
grant select on public.pending_bills to authenticated;
drop policy if exists pending_bills_select on public.pending_bills;
create policy pending_bills_select on public.pending_bills
  for select to authenticated
  using (
    (group_id is not null and sw.is_group_member(group_id, (select auth.uid())))
    or (group_id is null and (select auth.uid()) in (created_by, payer_id))
    or (group_id is null and (select auth.uid()) = any(ask))
  );

create or replace function public.fill_pending_bill()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  b   public.pending_bills;
  me  uuid := auth.uid();
  who text;
begin
  select * into b from public.pending_bills where id = new.id for update;
  if not found then return new; end if;

  if me is null or not sw.can_see_bill(b, me) then
    raise exception 'Could not save that expense. Try again.';
  end if;
  if b.filled_at is not null then
    -- The same phone sending it twice: create_expense() knows what to do.
    if b.closed_by = me then return new; end if;
    select full_name into who from public.profiles where id = b.closed_by;
    raise exception '% already added the amount for "%"', coalesce(who, 'Somebody'), b.description;
  end if;

  update public.pending_bills
  set filled_at = now(), skipped_at = null, closed_by = me where id = b.id;
  -- Nobody needs the reminder now, nor a digest that repeats it.
  delete from public.notifications where bill_id = b.id;
  return new;
end $$;
drop trigger if exists on_expense_fill_bill on public.expenses;
create trigger on_expense_fill_bill
  before insert on public.expenses
  for each row execute function public.fill_pending_bill();

-- No bill this time. The others who were being asked are told who said so.
create or replace function public.skip_bill(p_id uuid)
returns json language plpgsql security definer set search_path = '' as $$
declare
  me    uuid := auth.uid();
  b     public.pending_bills;
  who   text;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  select * into b from public.pending_bills where id = p_id for update;
  if not found or not sw.can_see_bill(b, me)
     or not (me = b.created_by or me = any(b.ask)) then
    raise exception 'Only the people asked about this bill can skip it.';
  end if;
  if b.filled_at is not null or b.skipped_at is not null then
    return json_build_object('ok', true, 'skipped', false);
  end if;

  update public.pending_bills set skipped_at = now(), closed_by = me where id = b.id;
  delete from public.notifications where bill_id = b.id;

  select full_name into who from public.profiles where id = me;
  insert into public.notifications (user_id, actor_id, type, title, body, group_id)
  select p.id, me, 'bill_skipped', who || ' skipped "' || b.description || '"',
         'Due ' || to_char(b.due_on, 'FMDD Mon') || ' · Nothing was added',
         b.group_id
  from public.profiles p
  where (p.id = b.created_by or p.id = any(b.ask)) and p.id <> me
    and sw.can_see_bill(b, p.id);
  return json_build_object('ok', true, 'skipped', true);
end $$;

-- Changing who is asked changes it for a bill already waiting too.
create or replace function public.follow_rule_ask()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.pending_bills set ask = new.ask
  where rule_id = new.id and filled_at is null and skipped_at is null;
  return null;
end $$;
drop trigger if exists on_recurring_ask_changed on public.recurring_expenses;
create trigger on_recurring_ask_changed
  after update on public.recurring_expenses
  for each row when (new.ask is not null and new.ask is distinct from old.ask)
  execute function public.follow_rule_ask();

-- One reminder per person per waiting bill per local day, from nine in the
-- morning: the bill itself appears at midnight, which is no time for a phone
-- to buzz. Yesterday's reminder is replaced, so the bell holds one, not ten.
create or replace function sw.remind_bills(only_user uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  tz     text := coalesce((select value->>'tz' from public.app_settings
                           where key = 'timezone'), 'Asia/Kolkata');
  today  date := sw.local_today();
  r      record;
  late   int;
  made   int := 0;
begin
  if extract(hour from now() at time zone tz)::int < 9 then return 0; end if;

  -- The cron job and somebody opening the app at the same moment must not
  -- both remind them.
  perform pg_advisory_xact_lock(hashtext('splittywise.remind_bills'));

  for r in
    select b.id, b.description, b.due_on, b.group_id, g.name as gname, p.id as uid
    from public.pending_bills b
    left join public.groups g on g.id = b.group_id
    join public.profiles p on p.id = any(b.ask)
      -- Nobody asked can answer any more: its owner is asked instead.
      or (p.id = b.created_by and not exists (
            select 1 from unnest(b.ask) a where sw.can_fill_bill(b, a)))
    where b.filled_at is null and b.skipped_at is null and b.due_on <= today
      and (only_user is null or p.id = only_user)
      and (p.id = b.created_by or sw.can_fill_bill(b, p.id))
      and sw.can_see_bill(b, p.id)
      and not exists (
        select 1 from public.notifications n
        where n.bill_id = b.id and n.user_id = p.id
          and (n.created_at at time zone tz)::date = today)
    -- One being filled in or skipped this moment needs no reminder, and
    -- waiting for it could end in a deadlock.
    for update of b skip locked
  loop
    late := today - r.due_on;
    delete from public.notifications where bill_id = r.id and user_id = r.uid;
    insert into public.notifications (user_id, actor_id, type, title, body, group_id, bill_id)
    values (r.uid, null, 'bill_waiting',
      'How much was "' || r.description || '"?',
      -- The day count also keeps each morning's email different from the last,
      -- or notify-email would drop it as a repeat.
      case when late = 0 then 'Due today'
           else 'Due ' || to_char(r.due_on, 'FMDD Mon') || ', ' ||
                case when late = 1 then 'yesterday' else late || ' days ago' end end ||
        coalesce(' · in ' || r.gname, '') ||
        ' · Add the amount or skip it, and the reminders stop',
      r.group_id, r.id);
    made := made + 1;
  end loop;
  return made;
end $$;

-- ---------------------------------------------------------------------------
--  Posting what has come due
--
--  One function, called two ways — the same pattern as the reminders:
--
--    cron_recurring(), by pg_cron every five minutes, for everybody. This is
--    what posts a rule at midnight on its day with nobody's phone open.
--    Before it, a rule posted only when its owner next opened the app.
--
--    run_due_recurring(), at app launch, for the caller alone — so a project
--    without pg_cron still works, and nothing waits on the next cron tick.
--
--  "Today" is the local date (app_settings.timezone). The database runs on
--  UTC, where it is still yesterday until 05:30 in India: comparing against
--  current_date held a rule due on the 30th until 05:30 on the 30th, however
--  early the app was opened.
--
--  Each due rule is posted as whoever set it up. create_expense() takes its
--  author from auth.uid(), and a cron job has no user, so for the cron path
--  the request's claims name the rule's owner while that rule is posted.
--
--  Each rule is its own subtransaction. One that fails — somebody on it has
--  left the group since — is rolled back alone, keeps the reason on the rule,
--  and tells its owner once; every other rule still posts. Before this one
--  bad rule raised out of the loop and nothing posted for that person at all.
--
--  Rules are locked as they are taken (skip locked), so the cron job and a
--  launch in the same moment cannot post one rule twice. Idempotent besides:
--  next_run only ever moves forward.
-- ---------------------------------------------------------------------------

-- Why the last attempt failed, or null. Cleared by the next success and by
-- any edit to the rule.
alter table public.recurring_expenses add column if not exists last_error text;

-- The date where the people are. plpgsql rather than sql so it is not
-- checked at creation: app_settings is created further down this file.
create or replace function sw.local_today()
returns date language plpgsql stable set search_path = public as $$
begin
  return (now() at time zone coalesce(
    (select value->>'tz' from public.app_settings where key = 'timezone'),
    'Asia/Kolkata'))::date;
end $$;

create or replace function sw.post_due_recurring(only_user uuid default null)
returns json language plpgsql security definer set search_path = public as $$
declare
  today     date := sw.local_today();
  claims    text := current_setting('request.jwt.claims', true);
  claim_sub text := current_setting('request.jwt.claim.sub', true);
  r         public.recurring_expenses;
  posted    int := 0;
  failed    int := 0;
  blank     int := 0;
  made      int;
  guard     int;
  due_on    date;
  shift_by  int;
  eid       uuid;
  posted_as text;
  share     numeric;
  gname     text;
  was_desc  text;
  was_due   date;
  err       text;
begin
  for r in
    select * from public.recurring_expenses
    where active and next_run <= today
      and (only_user is null or created_by = only_user)
    order by next_run
    for update skip locked
  loop
    -- Plpgsql variables are not rolled back with a failed block, so what
    -- the failure notice names is kept from before the attempt.
    was_desc := r.description;
    was_due := r.next_run;

    begin
      if only_user is null then
        perform set_config('request.jwt.claims',
          json_build_object('sub', r.created_by, 'role', 'authenticated')::text, true);
        perform set_config('request.jwt.claim.sub', r.created_by::text, true);
      end if;

      -- A rule dormant for months would otherwise post a burst of back-dated
      -- expenses; cap the catch-up at a year's worth per launch.
      guard := 0;
      made := 0;
      while r.next_run <= today and guard < 60 loop
        if r.ask is not null then
          -- No amount yet: leave it blank for the people asked to fill in.
          if r.group_id is not null and not sw.is_group_member(r.group_id, r.created_by) then
            raise exception 'You are not a member of this group';
          end if;
          -- create_expense() stops an ordinary rule once friends part. Nobody
          -- is to be reminded by somebody they are no longer friends with.
          if r.group_id is null and exists (
            select 1 from (
              select (x->>'user_id')::uuid as u from jsonb_array_elements(r.splits) x
              union select r.payer_id
              union select unnest(r.ask)
            ) everyone
            where u <> r.created_by and not sw.are_friends(r.created_by, u)
          ) then
            raise exception 'Somebody on this bill is no longer one of your friends';
          end if;
          insert into public.pending_bills
            (rule_id, group_id, payer_id, amount, description, emoji, category,
             split_mode, splits, notes, due_on, ask, created_by)
          values (r.id, r.group_id, r.payer_id, r.amount, trim(r.description), r.emoji, r.category,
             r.split_mode, r.splits, r.notes, r.next_run, r.ask, r.created_by)
          on conflict on constraint pending_bills_one_a_day do nothing;
          if found then made := made + 1; end if;
        else
          eid := public.create_expense(
            p_amount       => r.amount,
            p_description  => r.description,
            p_splits       => r.splits,
            p_payer_id     => r.payer_id,
            p_group_id     => r.group_id,
            p_emoji        => r.emoji,
            p_category     => r.category,
            p_split_mode   => r.split_mode,
            p_expense_date => r.next_run,
            p_notes        => r.notes,
            p_payers       => r.payers
          );
        end if;
        guard := guard + 1;
        posted_as := r.description;

        due_on := r.next_run;
        r.next_run := public.next_occurrence(r.next_run, r.cadence, r.day_of_month);

        -- "Rent August" becomes "Rent September" for the next posting. Shifted
        -- by the months actually between the two dates rather than by the
        -- cadence: monthly gives 1, yearly 12, and weekly usually 0 — so a
        -- weekly rule's title is left alone except when the week crosses into
        -- a new month, where moving it is the right answer anyway.
        --
        -- The rule's own description is what moves, so each posting starts
        -- from the last one and nothing can drift. A title with no month in it
        -- comes back untouched.
        shift_by := (extract(year from r.next_run)::int * 12
                     + extract(month from r.next_run)::int)
                  - (extract(year from due_on)::int * 12
                     + extract(month from due_on)::int);
        if shift_by <> 0 then
          r.description := sw.shift_month_words(r.description, shift_by);
        end if;

        -- A blank bill is announced by its first reminder, in the morning.
        continue when r.ask is not null;

        -- Its owner hears about it. create_expense() wrote their own copy
        -- already read — by its lights they had just done this themselves,
        -- and the phone and email skip read rows. They had not; the rule
        -- did, perhaps at midnight. So that copy is swapped for one that
        -- arrives unread, which the bell, the phone and email all act on.
        delete from public.notifications
        where expense_id = eid and user_id = r.created_by and type = 'expense_added';

        select amount into share from public.expense_splits
        where expense_id = eid and user_id = r.created_by;
        gname := (select name from public.groups where id = r.group_id);

        insert into public.notifications
          (user_id, actor_id, type, title, body, group_id, expense_id)
        values (r.created_by, null, 'recurring_posted',
          'Added for you: "' || trim(posted_as) || '"',
          sw.money(round(r.amount, 2)) || coalesce(' in ' || gname, '') ||
            case when share is null then ' · none of it yours'
                 else ' · your share ' || sw.money(share) end ||
            ' · next on ' || to_char(r.next_run, 'FMDD Mon'),
          r.group_id, eid);
      end loop;

      update public.recurring_expenses
      set next_run = r.next_run,
          description = r.description,
          last_run = today,
          runs = runs + guard,
          last_error = null
      where id = r.id;
      if r.ask is null then posted := posted + guard; else blank := blank + made; end if;

    exception when others then
      err := sqlerrm;
      failed := failed + 1;
      update public.recurring_expenses set last_error = err where id = r.id;

      -- Once per distinct problem, not every five minutes until it is fixed.
      if r.last_error is distinct from err then
        insert into public.notifications (user_id, actor_id, type, title, body, group_id)
        values (r.created_by, null, 'recurring_failed',
          'Could not add "' || trim(was_desc) || '"',
          'It was due on ' || to_char(was_due, 'FMDD Mon') ||
            ' · Open Account → Repeating expenses to see why and fix it' ||
            ' · It tries again by itself',
          r.group_id);
      end if;
    end;
  end loop;

  if only_user is null then
    perform set_config('request.jwt.claims', coalesce(claims, ''), true);
    perform set_config('request.jwt.claim.sub', coalesce(claim_sub, ''), true);
  end if;

  return json_build_object('ok', true, 'posted', posted, 'failed', failed, 'blank', blank);
end $$;

-- At launch: the caller's own rules only, so opening the app cannot post
-- anybody else's.
create or replace function public.run_due_recurring()
returns json language plpgsql security definer set search_path = public as $$
declare
  me  uuid := auth.uid();
  res json;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  res := sw.post_due_recurring(me);
  perform sw.remind_bills(me);
  return res;
end $$;

-- What pg_cron calls, for everybody. Granted to nobody: see section 13.
create or replace function public.cron_recurring()
returns int language plpgsql security definer set search_path = public as $$
declare n int := (sw.post_due_recurring(null)->>'posted')::int;
begin
  perform sw.remind_bills(null);
  return n;
end $$;

-- ============================================================================
--  9. SETTLEMENTS
-- ============================================================================

--
-- Once per statement, not per row. Settling everything with somebody writes
-- one payment per group in a single insert, and that is one event: one
-- notification with the total, and what went to each group in the body.
create or replace function public.notify_settlement()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  r           record;
  other       uuid;
  actor_name  text;
  other_name  text;
  facts       text;
begin
  for r in
    select f.created_by as actor, f.from_user, f.to_user,
           sum(f.amount) as total, count(*) as n,
           min(nullif(f.note, '')) as note,
           min(g.name) as gname,
           min(f.group_id::text)::uuid as gid,
           bool_and(f.confirmed_at is not null) as confirmed,
           string_agg(coalesce(g.name, 'Not in a group') || ' ' || sw.money(f.amount),
                      ' · ' order by f.amount desc) as parts
    from fresh f left join public.groups g on g.id = f.group_id
    group by f.created_by, f.from_user, f.to_user
  loop
    other := case when r.actor = r.from_user then r.to_user else r.from_user end;
    select full_name into actor_name from public.profiles where id = r.actor;
    select full_name into other_name from public.profiles where id = other;
    facts := case when r.n > 1 then r.parts else concat_ws(' · ', r.note, r.gname) end;

    insert into public.notifications
      (user_id, actor_id, type, title, body, group_id, is_read)
    values (
      other, r.actor, 'settlement',
      actor_name || case when r.actor = r.from_user
                         then ' paid you ₹' else ' recorded your payment of ₹' end
        || to_char(r.total, 'FM999999990.00'),
      concat_ws(' · ', case when not r.confirmed then 'Confirm that you got it' end,
                nullif(facts, '')),
      case when r.n = 1 then r.gid end, false
    ), (
      r.actor, r.actor, 'settlement',
      case when r.actor = r.from_user
           then 'You paid ' else 'You recorded a payment from ' end
        || coalesce(other_name, 'someone')
        || ' ₹' || to_char(r.total, 'FM999999990.00'),
      concat_ws(' · ', case when not r.confirmed then 'Waiting for them to confirm' end,
                nullif(facts, '')),
      case when r.n = 1 then r.gid end, true
    );
  end loop;
  return null;
end $$;

-- Fires BEFORE the row goes, so the splits are still there to tell.
--
-- Neither expense_id nor group_id is set on the notification. Both columns
-- cascade, so a notification about a deletion would either delete itself or,
-- when a whole group goes, reference a group row that is being removed in
-- the same statement — which is a foreign key violation and surfaces as a
-- 409 from the API. The group's name is in the body text instead.
create or replace function public.notify_expense_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me          uuid := auth.uid();
  deleting    text := coalesce(current_setting('splittywise.deleting_user', true), '');
  actor_name  text;
  gname       text;
begin
  if me is null then return old; end if;

  -- Deleting a group cascades to every expense in it. One notification per
  -- expense would be noise, and notify_group_deleted has already said the
  -- group is gone, so stay quiet for those.
  if old.group_id is not null
     and coalesce(current_setting('splittywise.deleting_group', true), '')
         = old.group_id::text
  then
    return old;
  end if;

  -- A whole account is going. Every recipient may be about to disappear
  -- with it, and an announcement about it could not be delivered anyway.
  if deleting <> '' then return old; end if;

  select full_name into actor_name from public.profiles where id = me;
  if old.group_id is not null then
    select name into gname from public.groups where id = old.group_id;
  end if;

  insert into public.notifications (user_id, actor_id, type, title, body, is_read)
  select uid, me, 'expense_deleted',
         case when uid = me then 'You deleted "'
              else coalesce(actor_name, 'Someone') || ' deleted "' end
           || old.description || '"',
         '₹' || to_char(old.amount, 'FM999999990.00') || coalesce(' in ' || gname, ''),
         uid = me
  from (
    select user_id as uid from public.expense_splits where expense_id = old.id
    union
    select me
  ) touched
  where uid is not null;

  return old;
end $$;

drop trigger if exists on_expense_deleted on public.expenses;
create trigger on_expense_deleted
  before delete on public.expenses
  for each row execute function public.notify_expense_deleted();

-- "You created the group X" in your own activity feed.
create or replace function public.notify_group_created()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.notifications (user_id, actor_id, type, title, body, group_id)
  values (new.created_by, new.created_by, 'group_created',
          'You created ' || new.name, 'Add people to start splitting.', new.id);
  return new;
end $$;

drop trigger if exists on_group_created on public.groups;
create trigger on_group_created
  after insert on public.groups
  for each row execute function public.notify_group_created();

-- Again BEFORE, so the membership rows still exist, and with group_id left
-- null so the notification does not cascade away with the group.
create or replace function public.notify_group_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  me          uuid := auth.uid();
  actor_name  text;
begin
  -- Transaction-local, and read by notify_expense_deleted so the cascade
  -- does not emit one notification per expense in the group.
  perform set_config('splittywise.deleting_group', old.id::text, true);

  -- The group is going because its owner is being deleted, so the members
  -- list may include profiles that are disappearing too — and one of them
  -- is certainly the person whose account this was.
  if coalesce(current_setting('splittywise.deleting_user', true), '') <> '' then
    return old;
  end if;

  select full_name into actor_name from public.profiles where id = me;

  insert into public.notifications (user_id, actor_id, type, title, body)
  select gm.user_id, me, 'group_deleted',
         case when gm.user_id = me then 'You deleted ' || old.name
              else coalesce(actor_name, 'Someone') || ' deleted ' || old.name end,
         'Its expenses went with it.'
  from public.group_members gm
  where gm.group_id = old.id;

  return old;
end $$;

drop trigger if exists on_group_deleted on public.groups;
create trigger on_group_deleted
  before delete on public.groups
  for each row execute function public.notify_group_deleted();

create or replace function public.notify_comment()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  actor_name  text;
  descr       text;
  gid         uuid;
begin
  select full_name into actor_name from public.profiles where id = new.author_id;
  select description, group_id into descr, gid
    from public.expenses where id = new.expense_id;

  insert into public.notifications
    (user_id, actor_id, type, title, body, group_id, expense_id, is_read)
  select distinct uid, new.author_id, 'comment',
         case when uid = new.author_id then 'You commented on "'
              else actor_name || ' commented on "' end || descr || '"',
         left(new.body, 120), gid, new.expense_id, uid = new.author_id
  from (
    select user_id as uid from public.expense_splits where expense_id = new.expense_id
    union
    select user_id from public.expense_payers where expense_id = new.expense_id
    union
    select author_id from public.expense_comments where expense_id = new.expense_id
    union
    select new.author_id
  ) everyone;

  return new;
end $$;

drop trigger if exists on_comment_created on public.expense_comments;
create trigger on_comment_created
  after insert on public.expense_comments
  for each row execute function public.notify_comment();

drop trigger if exists on_settlement_created on public.settlements;
create trigger on_settlement_created
  after insert on public.settlements
  referencing new table as fresh
  for each statement execute function public.notify_settlement();

-- Whether a payment counts yet is decided here, never by the client: the
-- person who received the money recording it is their confirmation, and
-- anybody else's word for it has to wait for theirs.
create or replace function sw.settlement_starts_waiting()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.confirmed_at := case when new.created_by = new.to_user then now() end;
  new.deleted_at := null;
  new.created_at := now();
  new.updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists on_settlement_starting on public.settlements;
create trigger on_settlement_starting
  before insert on public.settlements
  for each row execute function sw.settlement_starts_waiting();

-- ---------------------------------------------------------------------------
--  updated_at, which sync_ledger() leans on
--
--  A phone asks for what changed since it last looked, so every change has to
--  move this, including one that only rewrites the splits or the payers.
--  Triggers rather than a line in each function: the one that forgot would
--  leave a stale balance on somebody's screen.
-- ---------------------------------------------------------------------------
create or replace function sw.touch_row()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;

drop trigger if exists on_expense_touched on public.expenses;
create trigger on_expense_touched
  before update on public.expenses
  for each row execute function sw.touch_row();
drop trigger if exists on_settlement_touched on public.settlements;
create trigger on_settlement_touched
  before update on public.settlements
  for each row execute function sw.touch_row();

create or replace function sw.touch_parent_expense()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.expenses set updated_at = clock_timestamp()
   where id in (select expense_id from changed);
  return null;
end $$;

drop trigger if exists on_splits_added on public.expense_splits;
create trigger on_splits_added after insert on public.expense_splits
  referencing new table as changed
  for each statement execute function sw.touch_parent_expense();
drop trigger if exists on_splits_changed on public.expense_splits;
create trigger on_splits_changed after update on public.expense_splits
  referencing new table as changed
  for each statement execute function sw.touch_parent_expense();
drop trigger if exists on_splits_removed on public.expense_splits;
create trigger on_splits_removed after delete on public.expense_splits
  referencing old table as changed
  for each statement execute function sw.touch_parent_expense();
drop trigger if exists on_payers_added on public.expense_payers;
create trigger on_payers_added after insert on public.expense_payers
  referencing new table as changed
  for each statement execute function sw.touch_parent_expense();
drop trigger if exists on_payers_changed on public.expense_payers;
create trigger on_payers_changed after update on public.expense_payers
  referencing new table as changed
  for each statement execute function sw.touch_parent_expense();
drop trigger if exists on_payers_removed on public.expense_payers;
create trigger on_payers_removed after delete on public.expense_payers
  referencing old table as changed
  for each statement execute function sw.touch_parent_expense();

-- Nudge someone who owes you. Rate limited to once every twelve hours per
-- person, because a reminder button with no limit is a way to harass people.
create or replace function public.nudge(
  p_user_id  uuid,
  p_group_id uuid default null,
  p_amount   numeric default null
) returns json language plpgsql security definer set search_path = public as $$
declare
  me       uuid := auth.uid();
  my_name  text;
  gname    text;
  recent   timestamptz;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  if p_user_id = me then
    return json_build_object('ok', false, 'error', 'self');
  end if;
  if not (sw.are_friends(me, p_user_id)
          or exists (select 1 from sw.group_peers(me) g where g = p_user_id)) then
    return json_build_object('ok', false, 'error', 'stranger');
  end if;

  select max(created_at) into recent
    from public.notifications
    where user_id = p_user_id and actor_id = me and type = 'nudge';

  if recent is not null and recent > now() - interval '12 hours' then
    return json_build_object('ok', false, 'error', 'too_soon');
  end if;

  select full_name into my_name from public.profiles where id = me;
  if p_group_id is not null and not sw.is_group_member(p_group_id, me) then
    p_group_id := null;
  end if;
  if p_group_id is not null then
    select name into gname from public.groups where id = p_group_id;
  end if;

  insert into public.notifications (user_id, actor_id, type, title, body, group_id)
  values (p_user_id, me, 'nudge',
          my_name || ' sent you a reminder',
          coalesce('You owe ₹' || to_char(p_amount, 'FM999999990.00'), 'You have a balance outstanding')
            || coalesce(' in ' || gname, ''),
          p_group_id);

  return json_build_object('ok', true);
end $$;

-- Deleting is now a soft delete, so the BEFORE DELETE trigger no longer
-- fires on the way out. This does the same job, and is also what restores.
create or replace function public.set_expense_deleted(
  p_expense_id uuid,
  p_deleted    boolean
) returns void language plpgsql security definer set search_path = public as $$
declare
  me          uuid := auth.uid();
  row_before  public.expenses;
  actor_name  text;
  gname       text;
begin
  if me is null then raise exception 'Not authenticated'; end if;
  if not sw.can_see_expense(p_expense_id, me) then
    raise exception 'You cannot change this expense';
  end if;

  select * into row_before from public.expenses where id = p_expense_id;
  if row_before.id is null then return; end if;
  if row_before.group_id is not null and not sw.is_group_member(row_before.group_id, me) then
    raise exception 'You are no longer in this group';
  end if;

  update public.expenses
  set deleted_at = case when p_deleted then now() else null end,
      updated_at = now()
  where id = p_expense_id;

  select full_name into actor_name from public.profiles where id = me;
  if row_before.group_id is not null then
    select name into gname from public.groups where id = row_before.group_id;
  end if;

  insert into public.notifications
    (user_id, actor_id, type, title, body, group_id, is_read)
  select uid, me,
         case when p_deleted then 'expense_deleted' else 'expense_restored' end,
         case when uid = me
              then (case when p_deleted then 'You deleted "' else 'You restored "' end)
              else actor_name || case when p_deleted then ' deleted "'
                                      else ' restored "' end end
           || row_before.description || '"',
         '₹' || to_char(row_before.amount, 'FM999999990.00')
             || coalesce(' in ' || gname, ''),
         row_before.group_id, uid = me
  from (
    select user_id as uid from public.expense_splits where expense_id = p_expense_id
    union
    select me
  ) touched;
end $$;

-- ---------------------------------------------------------------------------
--  One member's position in one group, in SQL
--
--  Balances are otherwise derived on the device, which is deliberate — but a
--  reminder sent at midnight has nobody's device to ask. This mirrors
--  SW.groupMemberNets() exactly, including its fallback: when an expense has
--  no expense_payers rows, the whole amount is attributed to payer_id.
--  Getting that wrong would make the email disagree with the app, which is
--  worse than sending no email. `./scripts/db nets` compares the two on real
--  data.
--
--  Positive means they are owed; negative means they owe. A settlement
--  behaves like having paid that much more, which is why from_user adds to
--  the paid side and to_user to the owed side.
-- ---------------------------------------------------------------------------
create or replace function sw.group_member_net(gid uuid, uid uuid)
returns numeric language sql stable security definer set search_path = '' as $$
  select
      -- what they paid towards the group's expenses
      coalesce((
        select sum(
          case
            when exists (select 1 from public.expense_payers ep
                         where ep.expense_id = e.id)
            then coalesce((select sum(ep.amount) from public.expense_payers ep
                           where ep.expense_id = e.id and ep.user_id = uid), 0)
            else case when e.payer_id = uid then e.amount else 0 end
          end)
        from public.expenses e
        where e.group_id = gid and e.deleted_at is null
      ), 0)
      -- plus what they have since handed over
    + coalesce((select sum(s.amount) from public.settlements s
                where s.group_id = gid and s.deleted_at is null
                  and s.confirmed_at is not null and s.from_user = uid), 0)
      -- minus their own share of those expenses
    - coalesce((select sum(es.amount) from public.expense_splits es
                join public.expenses e on e.id = es.expense_id
                where e.group_id = gid and e.deleted_at is null
                  and es.user_id = uid), 0)
      -- minus what they have been paid
    - coalesce((select sum(s.amount) from public.settlements s
                where s.group_id = gid and s.deleted_at is null
                  and s.confirmed_at is not null and s.to_user = uid), 0);
$$;

-- ₹1,240 rather than ₹1240.00, and ₹450 rather than ₹450.00 — paise only
-- when there are paise.
create or replace function sw.money(v numeric)
returns text language sql immutable set search_path = '' as $$
  select '₹' || trim(to_char(v, case when v = round(v) then 'FM999,999,990'
                                     else 'FM999,999,990.00' end));
$$;

-- What a reminder should actually say: the person's own position, and every
-- other member who is not square, so the mail answers "settle what, with
-- whom" rather than only "it is the 2nd".
create or replace function sw.settle_summary(gid uuid, uid uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  mine    numeric := sw.group_member_net(gid, uid);
  others  jsonb := '[]'::jsonb;
  r       record;
  n       numeric;
  spend   numeric;
  cnt     int;
begin
  for r in
    select gm.user_id, p.full_name
    from public.group_members gm
    join public.profiles p on p.id = gm.user_id
    where gm.group_id = gid and gm.user_id <> uid
    order by p.full_name
  loop
    n := sw.group_member_net(gid, r.user_id);
    if round(n, 2) <> 0 then
      others := others || jsonb_build_object(
        'name', r.full_name, 'net', round(n, 2));
    end if;
  end loop;

  -- Since the last time this person squared up here, which is the period
  -- the reminder is really about.
  select coalesce(sum(es.amount), 0), count(*)
    into spend, cnt
  from public.expense_splits es
  join public.expenses e on e.id = es.expense_id
  where e.group_id = gid and e.deleted_at is null and es.user_id = uid
    and e.expense_date > coalesce((
      select max(s.settled_on) from public.settlements s
      where s.group_id = gid and s.deleted_at is null
        and s.confirmed_at is not null and uid in (s.from_user, s.to_user)), '-infinity'::date);

  return jsonb_build_object(
    'net', round(mine, 2),
    'others', others,
    'since_amount', round(spend, 2),
    'since_count', cnt);
end $$;

-- The body of a reminder: what this person owes or is owed here, who else
-- is not square, and what has piled up since they last settled. Returns
-- null when there is nothing to settle, which is how both callers below
-- decide to stay quiet.
create or replace function sw.settle_reminder_body(gid uuid, uid uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  s       jsonb := sw.settle_summary(gid, uid);
  mine    numeric := (s->>'net')::numeric;
  parts   text[] := '{}';
  others  text[] := '{}';
  o       jsonb;
  n       numeric;
begin
  -- Nothing outstanding for this person: no reminder. "It is the 2nd" on its
  -- own is an alert people learn to ignore.
  if round(mine, 2) = 0 then return null; end if;

  parts := parts || (case when mine < 0
    then 'You owe ' || sw.money(-mine)
    else 'You are owed ' || sw.money(mine) end);

  for o in select * from jsonb_array_elements(s->'others') loop
    n := (o->>'net')::numeric;
    others := others || ((o->>'name') || ' ' ||
      case when n < 0 then 'owes ' || sw.money(-n)
           else 'is owed ' || sw.money(n) end);
  end loop;

  if array_length(others, 1) > 0 then
    parts := parts || array_to_string(others, ', ');
  end if;

  if (s->>'since_count')::int > 0 then
    parts := parts || ((s->>'since_count') ||
      case when (s->>'since_count')::int = 1 then ' expense' else ' expenses' end ||
      ' since you last settled here, your share ' ||
      sw.money((s->>'since_amount')::numeric));
  end if;

  return array_to_string(parts, ' · ');
end $$;

-- Monthly settle-up reminders.
--
-- A group's settle_up_day is a day of the month, not a fixed date, so the
-- reminder comes round every month rather than passing once and going stale.
-- Called at launch alongside run_due_recurring(), and it only ever writes to
-- the caller's own feed: each member's own launch raises their own reminder,
-- so nobody's device can spam anybody else's bell.
--
-- Dedupe is per calendar month, so opening the app five times on the 5th
-- gives one reminder, and a month that is missed entirely is simply missed
-- rather than caught up on.
create or replace function public.run_due_settle_reminders()
returns int language plpgsql security definer set search_path = public as $$
declare
  me    uuid := auth.uid();
  made  int := 0;
begin
  if me is null then return 0; end if;
  return sw.raise_settle_reminders(me);
end $$;

-- The work, for one person or for everybody.
--
-- Called two ways. pg_cron calls it for everyone at local midnight, which is
-- what makes a reminder arrive on the day rather than whenever the app next
-- happens to be opened. The launch path calls it for the caller alone, so a
-- project with no cron enabled still works — and so somebody who opens the
-- app before the cron has run does not have to wait for it.
--
-- Dedupe is per calendar month per group, so being called both ways, or
-- hourly, produces one reminder.
create or replace function sw.raise_settle_reminders(only_user uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  r     record;
  body  text;
  made  int := 0;
begin
  for r in
    select g.id as gid, g.name, g.settle_up_day, gm.user_id
    from public.groups g
    join public.group_members gm on gm.group_id = g.id
    where g.settle_up_day is not null
      and (only_user is null or gm.user_id = only_user)
      -- Today has reached the day. A 31 in a shorter month lands on its last
      -- day, so a short month still gets its reminder instead of skipping.
      and extract(day from (current_date))::int >= least(
            g.settle_up_day,
            extract(day from (date_trunc('month', current_date)
                              + interval '1 month' - interval '1 day'))::int)
      and not exists (
        select 1 from public.notifications n
        where n.user_id = gm.user_id
          and n.group_id = g.id
          and n.type = 'settle_reminder'
          and n.created_at >= date_trunc('month', current_date)
      )
  loop
    -- Null means this person has nothing outstanding here, so there is
    -- nothing to remind them about. Checked per person: one member being
    -- square while others are not is the normal case.
    body := sw.settle_reminder_body(r.gid, r.user_id);
    if body is null then continue; end if;

    insert into public.notifications (user_id, actor_id, type, title, body, group_id)
    values (r.user_id, null, 'settle_reminder',
            'Settle up in ' || r.name, body, r.gid);
    made := made + 1;
  end loop;

  return made;
end $$;

-- ---------------------------------------------------------------------------
--  Midnight, in the right timezone
--
--  Called hourly by pg_cron and acts only when it is midnight where the
--  people are. Deciding it here rather than in the cron expression means the
--  schedule does not have to be recomputed for a timezone or for daylight
--  saving — the database is UTC, and this is the only place that has to know
--  it is not.
-- ---------------------------------------------------------------------------
insert into public.app_settings (key, value) values
  ('timezone', '{"tz": "Asia/Kolkata"}'::jsonb)
on conflict (key) do nothing;

create or replace function public.cron_settle_reminders()
returns int language plpgsql security definer set search_path = public as $$
declare
  tz    text := coalesce((select value->>'tz' from public.app_settings
                          where key = 'timezone'), 'Asia/Kolkata');
  local timestamp;
begin
  local := (now() at time zone tz);

  -- Only the midnight hour. Called hourly, so this fires once a day.
  if extract(hour from local)::int <> 0 then return 0; end if;

  -- current_date inside raise_settle_reminders is the database's UTC date,
  -- which is a different day from local time for part of every day. Pinning
  -- the session's timezone makes current_date mean the local date, which is
  -- the date the settle-up day refers to.
  perform set_config('TimeZone', tz, true);

  return sw.raise_settle_reminders(null);
end $$;

-- pg_cron is enabled here rather than in the dashboard so a fresh project
-- gets it from schema.sql alone. Wrapped, because a role without permission
-- to create extensions must not stop the rest of the schema applying — the
-- launch path still works without it, just later in the day.
-- Three separate blocks on purpose. The first version put the extension and
-- an unschedule in one block, and unschedule raises when the job does not
-- exist yet — which rolled the whole block back, extension included, so
-- pg_cron silently never installed on a fresh project.
do $$
begin
  create extension if not exists pg_cron;
exception
  when others then
    raise notice 'pg_cron not available or not permitted (%). Settle-up '
      'reminders will still be raised when somebody opens the app, just '
      'later in the day.', sqlerrm;
end $$;

do $$
begin
  -- Only if it is there: unschedule raises on a name it does not know.
  if exists (select 1 from cron.job where jobname = 'splittywise-settle-reminders') then
    perform cron.unschedule('splittywise-settle-reminders');
  end if;
exception
  when others then null;   -- no cron, nothing to clear
end $$;

do $$
begin
  perform cron.schedule('splittywise-settle-reminders', '0 * * * *',
                        'select public.cron_settle_reminders()');
  raise notice 'settle-up reminders scheduled hourly; each run acts only at '
    'local midnight';
exception
  when others then
    raise notice 'could not schedule settle-up reminders (%)', sqlerrm;
end $$;



-- Somebody's whole position, groups and friend-only expenses together —
-- what the app puts at the top of the groups screen. sw.group_member_net()
-- cannot answer this: it takes a group id, and an expense split with a
-- friend outside any group has none, so summing group positions reported
-- "square overall" to somebody who owed ₹208. Same arithmetic, no group
-- filter: what they put in, less their share, plus what they have handed
-- over, less what they have been paid.
--
-- Mirrors SW.overallNet(SW.friendBalances()) in js/balances.js, which sums
-- the same differences edge by edge. ./scripts/db nets compares them.
create or replace function sw.user_net(uid uuid)
returns numeric language sql stable security definer set search_path = '' as $$
  select
      coalesce((
        select sum(
          case
            when exists (select 1 from public.expense_payers ep
                         where ep.expense_id = e.id)
            then coalesce((select sum(ep.amount) from public.expense_payers ep
                           where ep.expense_id = e.id and ep.user_id = uid), 0)
            else case when e.payer_id = uid then e.amount else 0 end
          end)
        from public.expenses e
        where e.deleted_at is null
      ), 0)
    + coalesce((select sum(s.amount) from public.settlements s
                where s.deleted_at is null and s.confirmed_at is not null
                  and s.from_user = uid), 0)
    - coalesce((select sum(es.amount) from public.expense_splits es
                join public.expenses e on e.id = es.expense_id
                where e.deleted_at is null and es.user_id = uid), 0)
    - coalesce((select sum(s.amount) from public.settlements s
                where s.deleted_at is null and s.confirmed_at is not null
                  and s.to_user = uid), 0);
$$;

-- ---------------------------------------------------------------------------
--  The month that just ended
--
--  One email on the 1st: where you stand overall, where you stand in each
--  group that is not square, the biggest few expenses and which way they
--  went for you, and what the month came to. Built out of the same
--  sw.group_member_net() the app and the settle-up reminder use, so the
--  three cannot disagree.
--
--  Returned as facts joined by " · ", the shape the notification body
--  already has and the email function already lays out as rows. Null when
--  the month was empty and nothing is outstanding: a summary of a month
--  somebody did not use the app is not worth an email.
-- ---------------------------------------------------------------------------
create or replace function sw.month_summary(uid uuid, m date)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  from_d   date := date_trunc('month', m)::date;
  to_d     date := (date_trunc('month', m) + interval '1 month')::date;
  overall  numeric := sw.user_net(uid);
  ingroups numeric := 0;
  loose    numeric;
  parts    text[] := '{}';
  gparts   text[] := '{}';
  g        record;
  e        record;
  cnt      int := 0;
  share    numeric := 0;
begin
  -- Their position in each group, and the sum of those positions, which is
  -- the same overall figure the app shows on the groups screen.
  for g in
    select gr.name, sw.group_member_net(gr.id, uid) as net
    from public.groups gr
    join public.group_members gm on gm.group_id = gr.id and gm.user_id = uid
    order by abs(sw.group_member_net(gr.id, uid)) desc, gr.name
  loop
    ingroups := ingroups + g.net;
    if round(g.net, 2) <> 0 then
      gparts := gparts || (replace(g.name, ' · ', ' - ') || ' — ' ||
        case when g.net < 0 then 'you owe ' || sw.money(-g.net)
             else 'you are owed ' || sw.money(g.net) end);
    end if;
  end loop;

  -- Every expense they were part of, paying or owing. Counting only the ones
  -- they had a split on dropped the month entirely for somebody who paid for
  -- a friend and took no share of it.
  select count(*),
         coalesce(sum(coalesce((select sum(es.amount) from public.expense_splits es
                                where es.expense_id = ex.id and es.user_id = uid), 0)), 0)
    into cnt, share
  from public.expenses ex
  where ex.deleted_at is null
    and ex.expense_date >= from_d and ex.expense_date < to_d
    and (ex.payer_id = uid
         or exists (select 1 from public.expense_splits es4
                    where es4.expense_id = ex.id and es4.user_id = uid)
         or exists (select 1 from public.expense_payers ep3
                    where ep3.expense_id = ex.id and ep3.user_id = uid));

  if cnt = 0 and round(overall, 2) = 0 then return null; end if;

  parts := parts || (case
    when round(overall, 2) = 0 then 'You are square overall'
    when overall < 0 then 'You owe ' || sw.money(-overall)
    else 'You are owed ' || sw.money(overall) end);

  -- Four groups at most. A list long enough to scroll is not a summary.
  parts := parts || gparts[1:4];

  -- Whatever is left once the groups are accounted for is owed to or by a
  -- friend directly, with no group involved. Without this line the rows
  -- would not add up to the figure above them.
  loose := overall - ingroups;
  if round(loose, 2) <> 0 then
    parts := parts || ('Outside any group — ' ||
      case when loose < 0 then 'you owe ' || sw.money(-loose)
           else 'you are owed ' || sw.money(loose) end);
  end if;

  -- The biggest three, and which way each went for this person: what they
  -- put in, less their own share. Mirrors the payer_id fallback in
  -- sw.group_member_net() — an expense with no payer rows is the one payer's.
  for e in
    select ex.description, ex.expense_date,
           (case
              when exists (select 1 from public.expense_payers ep
                           where ep.expense_id = ex.id)
              then coalesce((select sum(ep.amount) from public.expense_payers ep
                             where ep.expense_id = ex.id and ep.user_id = uid), 0)
              else case when ex.payer_id = uid then ex.amount else 0 end
            end)
           - coalesce((select sum(es2.amount) from public.expense_splits es2
                       where es2.expense_id = ex.id and es2.user_id = uid), 0) as mine
    from public.expenses ex
    where ex.deleted_at is null
      and ex.expense_date >= from_d and ex.expense_date < to_d
      and (ex.payer_id = uid
           or exists (select 1 from public.expense_splits es3
                      where es3.expense_id = ex.id and es3.user_id = uid)
           or exists (select 1 from public.expense_payers ep2
                      where ep2.expense_id = ex.id and ep2.user_id = uid))
    order by ex.amount desc, ex.expense_date desc
    limit 3
  loop
    parts := parts || (replace(e.description, ' · ', ' - ') || ' (' ||
      to_char(e.expense_date, 'FMMon FMDD') || ') — ' ||
      case when round(e.mine, 2) > 0 then 'you lent ' || sw.money(e.mine)
           when round(e.mine, 2) < 0 then 'you borrowed ' || sw.money(-e.mine)
           else 'square for you' end);
  end loop;

  if cnt > 0 then
    parts := parts || (cnt ||
      case when cnt = 1 then ' expense' else ' expenses' end ||
      ' this month — your share ' || sw.money(share));
  end if;

  return array_to_string(parts, ' · ');
end $$;

-- Dedupe is per calendar month, so being called hourly by cron and again at
-- launch produces one summary, and a month that is missed is missed rather
-- than caught up on.
create or replace function sw.raise_month_summaries(only_user uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  r     record;
  body  text;
  last  date := (date_trunc('month', current_date) - interval '1 month')::date;
  made  int := 0;
begin
  -- Before the 1st there is no finished month to report on. current_date is
  -- the local date here: cron_month_summaries() pins the session's timezone
  -- before calling, exactly as the settle-up reminders do.
  for r in
    select p.id from public.profiles p
    where (only_user is null or p.id = only_user)
      and not exists (
        select 1 from public.notifications n
        where n.user_id = p.id
          and n.type = 'month_summary'
          and n.created_at >= date_trunc('month', current_date)
      )
  loop
    body := sw.month_summary(r.id, last);
    if body is null then continue; end if;

    insert into public.notifications (user_id, actor_id, type, title, body)
    values (r.id, null, 'month_summary',
            to_char(last, 'FMMonth') || ' is over — here is where you stand',
            body);
    made := made + 1;
  end loop;

  return made;
end $$;

-- The launch path, for a project where pg_cron could not be enabled. Only
-- ever writes to the caller's own feed, so no device can post into anybody
-- else's bell.
create or replace function public.run_due_month_summary()
returns int language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return 0; end if;
  return sw.raise_month_summaries(auth.uid());
end $$;

create or replace function public.cron_month_summaries()
returns int language plpgsql security definer set search_path = public as $$
declare
  tz    text := coalesce((select value->>'tz' from public.app_settings
                          where key = 'timezone'), 'Asia/Kolkata');
  local timestamp;
begin
  local := (now() at time zone tz);
  if extract(hour from local)::int <> 0 then return 0; end if;

  -- Pinned before the day is read: the database's UTC date is a different
  -- day from local time for part of every day, and "the 1st" means the 1st
  -- where the people are.
  perform set_config('TimeZone', tz, true);
  if extract(day from current_date)::int <> 1 then return 0; end if;

  return sw.raise_month_summaries(null);
end $$;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'splittywise-month-summaries') then
    perform cron.unschedule('splittywise-month-summaries');
  end if;
exception
  when others then null;
end $$;

do $$
begin
  perform cron.schedule('splittywise-month-summaries', '0 * * * *',
                        'select public.cron_month_summaries()');
  raise notice 'month summaries scheduled hourly; each run acts only at local '
    'midnight on the 1st';
exception
  when others then
    raise notice 'could not schedule month summaries (%)', sqlerrm;
end $$;

-- Repeating expenses, every five minutes rather than hourly. pg_cron reads
-- its schedule in UTC, and India is UTC+5:30, so an hourly job lands at half
-- past local; every five minutes lands on local midnight itself. Each run is
-- one indexed lookup of rules due today, and does nothing when none are.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'splittywise-recurring') then
    perform cron.unschedule('splittywise-recurring');
  end if;
exception
  when others then null;
end $$;

do $$
begin
  perform cron.schedule('splittywise-recurring', '*/5 * * * *',
                        'select public.cron_recurring()');
  raise notice 'repeating expenses scheduled every five minutes';
exception
  when others then
    raise notice 'could not schedule repeating expenses (%) — they will post '
      'when their owner opens the app instead', sqlerrm;
end $$;


-- Anything in your trash for more than thirty days goes for good. Called at
-- launch, so the bin empties itself without a scheduler.
create or replace function public.purge_trash()
returns json language plpgsql security definer set search_path = public as $$
declare
  me      uuid := auth.uid();
  gone_e  int;
  gone_s  int;
begin
  if me is null then raise exception 'Not authenticated'; end if;

  with removed as (
    delete from public.expenses
    where created_by = me
      and deleted_at is not null
      and deleted_at < now() - interval '30 days'
    returning 1
  ) select count(*) into gone_e from removed;

  with removed as (
    delete from public.settlements
    where created_by = me
      and deleted_at is not null
      and deleted_at < now() - interval '30 days'
    returning 1
  ) select count(*) into gone_s from removed;

  -- ---- retention, so the diagnostic tables cannot grow without limit ----
  --
  -- admin_audit is tiny: one row per administrative action, and those are
  -- rare — a few hundred bytes each, a few dozen a year for one owner. A
  -- year is kept because the point of an audit trail is being able to look
  -- back at something that surfaced later.
  --
  -- error_reports is the one that can actually run away: it is written by
  -- every device that throws. It is capped at 50 per person per hour by
  -- cap_error_reports(), and thirty days is far longer than a bug report
  -- stays useful.
  --
  -- Both run for everybody rather than per-caller, because they are not
  -- anybody's data — and this function is already called once a day, by
  -- whoever opens the app first.
  delete from public.error_reports where at < now() - interval '30 days';
  delete from public.admin_audit   where at < now() - interval '365 days';

  -- A read notification nobody will ever scroll back to is also just weight.
  delete from public.notifications
   where is_read and created_at < now() - interval '90 days';

  return json_build_object('ok', true, 'expenses', gone_e, 'settlements', gone_s);
end $$;

-- ============================================================================
--  10. NOTIFICATIONS — bulk helpers
-- ============================================================================

create or replace function public.mark_all_notifications_read()
returns void language sql security definer set search_path = public as $$
  update public.notifications
  set is_read = true
  where user_id = auth.uid() and is_read = false;
$$;

-- ---- phone notifications: registering a device ------------------------------
-- The endpoint is the key. It is an unguessable URL the browser hands out
-- per device, so whoever presents it is on that device — which is why a
-- second person signing in on the same phone simply takes the row over,
-- rather than both of them getting each other's notifications.
create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_ua text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if p_endpoint is null or p_endpoint !~ '^https://' or length(p_endpoint) > 1000
     or coalesce(p_p256dh, '') = '' or length(p_p256dh) > 200
     or coalesce(p_auth, '') = ''   or length(p_auth) > 100 then
    raise exception 'That is not a valid push subscription';
  end if;

  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, ua)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(coalesce(p_ua, ''), 200))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh,
        auth = excluded.auth, ua = excluded.ua, updated_at = now();

  -- A browser that keeps rotating its subscription without the old one ever
  -- being reported gone would otherwise grow this without bound.
  delete from public.push_subscriptions
  where user_id = auth.uid()
    and endpoint not in (select endpoint from public.push_subscriptions
                         where user_id = auth.uid()
                         order by updated_at desc limit 10);
end $$;

create or replace function public.remove_push_subscription(p_endpoint text)
returns void language sql security definer set search_path = public as $$
  delete from public.push_subscriptions
  where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- ============================================================================
--  11. STORAGE — avatars and group covers
--
--  Receipts are deliberately absent: a scan happens on the device and the
--  image is thrown away, so nothing piles up. What is stored is one small
--  picture per person and one per group, each capped at 100 KB by the
--  client, which keeps the whole bucket in the tens of megabytes.
-- ============================================================================

-- The old receipts bucket has to go through the dashboard: Supabase blocks
-- deleting from storage.objects and storage.buckets in SQL, to stop a bucket
-- being orphaned from its files. Its policies are ours, so those go here.
drop policy if exists receipts_insert on storage.objects;
drop policy if exists receipts_select on storage.objects;
drop policy if exists receipts_delete on storage.objects;

do $$
begin
  if exists (select 1 from storage.buckets where id = 'receipts') then
    raise notice 'A `receipts` bucket still exists. Nothing writes to it any '
                 'more. Delete it under Storage in the dashboard to reclaim '
                 'the space — see README section 2.5.';
  end if;
end $$;

-- Creating a bucket needs storage privileges the SQL editor usually has but
-- a restricted role may not. Wrapped so a refusal reports itself instead of
-- taking the rest of the schema down with it.
do $$
begin
  insert into storage.buckets (id, name, public)
  values ('avatars', 'avatars', false)
  on conflict (id) do nothing;
exception when insufficient_privilege or undefined_table then
  raise notice 'Could not create the `avatars` bucket from SQL. Create it '
               'under Storage in the dashboard, private, then re-run.';
end $$;

-- Upload only under your own uid/ prefix. Served through short-lived signed
-- URLs rather than publicly.
--
-- Read: your own, and the photo a profile you can already see is using —
-- which is exactly whoever you split with. It used to be "anyone signed in",
-- and because every object sits under its owner's uid, listing the bucket
-- handed out the id of every person with a photo. Combined with a direct
-- insert into friendships, that was a dump of every user's email.
drop policy if exists avatars_insert on storage.objects;
create policy avatars_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists avatars_select on storage.objects;
create policy avatars_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'avatars'
    and (
      (storage.foldername(objects.name))[1] = (select auth.uid())::text
      -- profiles RLS applies inside this, so only profiles you may read.
      -- The path must also sit under that profile's own uid, so pointing
      -- your avatar_path at somebody else's photo does not unlock it.
      or exists (
        select 1 from public.profiles p
        where p.avatar_path = objects.name
          and p.id::text = (storage.foldername(objects.name))[1]
      )
      or sw.is_admin((select auth.uid()))
    )
  );

drop policy if exists avatars_delete on storage.objects;
create policy avatars_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

do $$
begin
  insert into storage.buckets (id, name, public)
  values ('covers', 'covers', false)
  on conflict (id) do nothing;
exception when insufficient_privilege or undefined_table then
  raise notice 'Could not create the `covers` bucket from SQL. Create it '
               'under Storage in the dashboard, private, then re-run.';
end $$;

drop policy if exists covers_insert on storage.objects;
create policy covers_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'covers'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Read: your own uploads, and the cover of a group you can see. Same
-- reasoning as avatars; a cover's name also carries its group's id, so an
-- open list gave out every group id as well.
drop policy if exists covers_select on storage.objects;
create policy covers_select on storage.objects
  for select to authenticated
  using (
    bucket_id = 'covers'
    and (
      (storage.foldername(objects.name))[1] = (select auth.uid())::text
      -- groups RLS applies inside this, so only groups you are in. The name
      -- must be that group's own (uid/<group id>-<time>.jpg).
      or exists (
        select 1 from public.groups g
        where g.cover_path = objects.name
          and objects.name like '%/' || g.id::text || '-%'
      )
      or sw.is_admin((select auth.uid()))
    )
  );

-- The 100 KB cap above is the client's; the server enforced nothing, so the
-- buckets would take any file of any size and type — an HTML page included,
-- served from supabase.co. Pictures only, and a megabyte at most. Wrapped
-- like the bucket creation, so a role that cannot touch storage.buckets
-- says so instead of failing the whole file.
do $$
begin
  update storage.buckets
     set file_size_limit = 1048576,
         allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
   where id in ('avatars', 'covers');
exception when others then
  raise notice 'Could not limit the avatars and covers buckets from SQL. Under '
               'Storage in the dashboard, set each to 1 MB and image/jpeg, '
               'image/png, image/webp.';
end $$;

drop policy if exists covers_delete on storage.objects;
create policy covers_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'covers'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ---------------------------------------------------------------------------
--  Rolling the month named in a recurring expense
--
--  "Rent August" posted again in September should read "Rent September".
--  Only the month word moves; everything else is left exactly as written.
--
--  Done as a single pass over the text, walking letter-runs and copying
--  everything else through. Replacing month names one after another would
--  cascade — August becomes September, and then that September becomes
--  October in the same pass.
--
--  The original casing survives: AUGUST stays shouting, august stays quiet,
--  August stays capitalised, and an abbreviation stays abbreviated.
-- ---------------------------------------------------------------------------
create or replace function sw.shift_month_words(src text, shift int)
returns text language plpgsql immutable set search_path = '' as $$
declare
  full_names text[] := array['january','february','march','april','may','june',
                             'july','august','september','october','november',
                             'december'];
  abbrs      text[] := array['jan','feb','mar','apr','may','jun',
                             'jul','aug','sep','oct','nov','dec'];
  out        text := '';
  rest       text := src;
  chunk      text;
  tok        text;
  low        text;
  idx        int;
  is_abbr    boolean;
  zero_based int;
  carry      int := 0;
  newname    text;
begin
  if src is null or shift = 0 then return src; end if;

  -- ---- pass one: the year carry, from the first month named -------------
  declare
    probe text := src;
    p_tok text;
    p_idx int;
  begin
    while probe <> '' loop
      chunk := (regexp_match(probe, '^[^A-Za-z]+'))[1];
      if chunk is not null then
        probe := substr(probe, length(chunk) + 1);
        continue;
      end if;
      p_tok := lower((regexp_match(probe, '^[A-Za-z]+'))[1]);
      probe := substr(probe, length(p_tok) + 1);

      p_idx := array_position(full_names, p_tok);
      if p_idx is null then
        if p_tok = 'sept' then p_idx := 9;
        else p_idx := array_position(abbrs, p_tok);
        end if;
      end if;

      if p_idx is not null then
        zero_based := (p_idx - 1) + shift;
        carry := (zero_based - ((zero_based % 12 + 12) % 12)) / 12;
        exit;
      end if;
    end loop;
  end;

  -- ---- pass two: rebuild ------------------------------------------------
  while rest <> '' loop
    -- The text is three kinds of run: letters, digits, and everything else.
    -- Digits have to be their own kind. Lumping them in with "not a letter"
    -- meant " 2026" was copied through as one chunk and the year branch
    -- below never saw it — so a year *after* the month never moved, while a
    -- year before it did.
    chunk := (regexp_match(rest, '^[^A-Za-z0-9]+'))[1];
    if chunk is not null then
      out := out || chunk;
      rest := substr(rest, length(chunk) + 1);
      continue;
    end if;

    -- A run of digits exactly four long starting 19 or 20 is a year, and
    -- follows the month across a boundary. Every other number — an amount, a
    -- flat number, 1200 — passes through as written.
    --
    -- Done here rather than by one regexp_replace over the finished string:
    -- that version computed a single replacement from the first match, which
    -- was NULL when there was no year at all, and a NULL replacement makes
    -- regexp_replace return NULL for the whole description. `description` is
    -- `not null`, so "Rent December 1200" would have failed the entire
    -- recurring run.
    chunk := (regexp_match(rest, '^[0-9]+'))[1];
    if chunk is not null then
      if carry <> 0 and length(chunk) = 4 and left(chunk, 2) in ('19', '20') then
        out := out || to_char(chunk::int + carry, 'FM0000');
      else
        out := out || chunk;
      end if;
      rest := substr(rest, length(chunk) + 1);
      continue;
    end if;

    tok := (regexp_match(rest, '^[A-Za-z]+'))[1];
    rest := substr(rest, length(tok) + 1);
    low := lower(tok);

    idx := array_position(full_names, low);
    is_abbr := false;
    if idx is null then
      -- "Sept" is the one four-letter abbreviation people actually write.
      if low = 'sept' then
        idx := 9; is_abbr := true;
      else
        idx := array_position(abbrs, low);
        if idx is not null then is_abbr := true; end if;
      end if;
    end if;

    if idx is null then
      out := out || tok;
      continue;
    end if;

    zero_based := (idx - 1) + shift;
    -- How many whole years this crossed, so an adjacent year can follow.
    -- Taken from the first month found; a title with two months a year
    -- apart is not a thing worth guessing about.
    if carry = 0 then
      carry := (zero_based - ((zero_based % 12 + 12) % 12)) / 12;
    end if;
    zero_based := (zero_based % 12 + 12) % 12;

    newname := case when is_abbr then abbrs[zero_based + 1]
                    else full_names[zero_based + 1] end;

    if tok = upper(tok) and tok <> lower(tok) then
      newname := upper(newname);
    elsif tok = initcap(low) then
      newname := initcap(newname);
    end if;

    out := out || newname;
  end loop;

  return out;
end $$;

-- Renaming a category.
--
-- Expenses store their category as plain text, which is what lets a category
-- be deleted without migrating anything — but it also means a rename would
-- leave every existing expense pointing at a name that no longer exists.
-- Their charts would quietly split in two: some spending under the old name,
-- the rest under the new one.
--
-- So the rename carries them. Scoped to expenses the caller created, because
-- expenses.category is one shared column: renaming your own "Groceries" to
-- "Food" must not relabel an expense somebody else entered.
create or replace function public.rename_category(p_old text, p_new text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me      uuid := auth.uid();
  old_nm  text := trim(p_old);
  new_nm  text := trim(p_new);
  moved   int;
begin
  if me is null then raise exception 'Not signed in.'; end if;
  if new_nm = '' then raise exception 'A category needs a name.'; end if;
  if old_nm = new_nm then return jsonb_build_object('ok', true, 'expenses', 0); end if;

  if exists (select 1 from public.user_categories
             where user_id = me and lower(name) = lower(new_nm)
               and lower(name) <> lower(old_nm)) then
    raise exception 'You already have a category called %.', new_nm;
  end if;

  update public.user_categories
     set name = new_nm
   where user_id = me and name = old_nm;

  if not found then raise exception 'No category called %.', old_nm; end if;

  update public.expenses
     set category = new_nm, updated_at = now()
   where created_by = me and category = old_nm and deleted_at is null;
  get diagnostics moved = row_count;

  -- Any budget on the old name follows it, and recurring rules too.
  update public.recurring_expenses
     set category = new_nm
   where created_by = me and category = old_nm;
  update public.pending_bills
     set category = new_nm
   where created_by = me and category = old_nm and filled_at is null;

  return jsonb_build_object('ok', true, 'expenses', moved, 'name', new_nm);
end $$;

-- ============================================================================
--  11b. UNDOING A PAYMENT
--
--  Settlements are never edited and never hard-deleted, because balances are
--  derived from (expenses - settlements) and rewriting history would move
--  figures nobody agreed to move. Undo is therefore a soft delete, and the
--  balance simply stops subtracting it.
--
--  Only the most recent payment in its own scope may be undone. Undoing an
--  older one would leave the newer ones sitting on top of a balance that no
--  longer explains them — "you paid the remaining 400" is nonsense once the
--  600 beneath it has gone. Scope is the pair *and* the group, because that
--  is what the screen showing the Undo button is listing.
--
--  Worth stating plainly, because it is the case the owner asked about:
--  settling 500 and then amending the expense down to 450 leaves a net of
--  -50, i.e. they now owe you 50. That is correct and needs no undo — the
--  balance is derived, so it self-corrects, and the 50 carries into the next
--  expense between you. Undo is for a payment recorded *in error*, not for a
--  payment whose expense later changed.
-- ============================================================================

create or replace function public.undo_settlement(p_settlement uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me       uuid := auth.uid();
  row_s    public.settlements;
  newest   uuid;
  other    uuid;
  my_name  text;
  gname    text;
begin
  if me is null then raise exception 'Not signed in.'; end if;

  select * into row_s from public.settlements where id = p_settlement;
  if row_s.id is null then raise exception 'No such payment.'; end if;
  if row_s.deleted_at is not null then
    raise exception 'That payment has already been undone.';
  end if;

  -- Only someone the money moved between, or whoever recorded it.
  if me not in (row_s.from_user, row_s.to_user, row_s.created_by) then
    raise exception 'That is not your payment to undo.';
  end if;

  -- A payment nobody has confirmed never counted, so taking it back cannot
  -- leave a later one explaining a balance that no longer exists.
  if row_s.confirmed_at is null then
    newest := p_settlement;
  else
  -- The newest live payment between these two, in this same group scope.
  select id into newest
    from public.settlements
   where deleted_at is null
     and confirmed_at is not null
     and (group_id is null) = (row_s.group_id is null)
     and coalesce(group_id, '00000000-0000-0000-0000-000000000000'::uuid)
       = coalesce(row_s.group_id, '00000000-0000-0000-0000-000000000000'::uuid)
     and least(from_user, to_user) = least(row_s.from_user, row_s.to_user)
     and greatest(from_user, to_user) = greatest(row_s.from_user, row_s.to_user)
   order by settled_on desc, created_at desc
   limit 1;
  end if;

  if newest is distinct from p_settlement then
    raise exception 'Only the most recent payment can be undone. Undo the later one first.';
  end if;

  update public.settlements
     set deleted_at = now()
   where id = p_settlement;

  other := case when me = row_s.from_user then row_s.to_user else row_s.from_user end;
  select full_name into my_name from public.profiles where id = me;
  if row_s.group_id is not null then
    select name into gname from public.groups where id = row_s.group_id;
  end if;

  -- Both sides hear about it, including whoever did it — a payment being
  -- un-recorded moves somebody's balance, so silence is not an option.
  insert into public.notifications
    (user_id, actor_id, type, title, body, group_id, is_read)
  select uid, me, 'settlement_undone',
         case when uid = me then 'You undid a payment of ₹'
              else coalesce(my_name, 'Someone') || ' undid a payment of ₹' end
           || to_char(row_s.amount, 'FM999999990.00'),
         case when row_s.confirmed_at is null
              then 'It had not been confirmed, so no balance changed'
              else 'The balance is back to what it was' end
           || coalesce(' · ' || gname, '')
           || coalesce(' · ' || row_s.note, ''),
         row_s.group_id, uid = me
  from (select me as uid union select other) sides   --  is reserved
  where uid is not null;

  return jsonb_build_object(
    'id', p_settlement,
    'amount', row_s.amount,
    'other', other);
end $$;

-- ---------------------------------------------------------------------------
--  Saying yes, or no, to a payment
--
--  Only the person the money went to may answer, and only while it is
--  waiting. Several at once, because settling everything with somebody is one
--  payment per group and should be one tap. Declining keeps the row, marked
--  deleted, exactly as undoing does.
-- ---------------------------------------------------------------------------
create or replace function public.respond_settlements(p_ids uuid[], p_accept boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  me       uuid := auth.uid();
  my_name  text;
  done     uuid[];
  r        record;
begin
  if me is null then raise exception 'Not signed in.'; end if;
  if p_accept is null then raise exception 'Say yes or no.'; end if;

  with answered as (
    update public.settlements
       set confirmed_at = case when p_accept then now() end,
           deleted_at   = case when p_accept then null else now() end
     where id = any(p_ids) and to_user = me
       and confirmed_at is null and deleted_at is null
    returning id
  ) select array_agg(id) into done from answered;

  if done is null then
    raise exception 'That payment is not waiting for you to confirm.';
  end if;

  select full_name into my_name from public.profiles where id = me;
  for r in
    select s.from_user, sum(s.amount) as total, count(*) as n,
           min(s.group_id::text)::uuid as gid,
           string_agg(coalesce(g.name, 'Not in a group') || ' ' || sw.money(s.amount),
                      ' · ' order by s.amount desc) as parts
    from public.settlements s left join public.groups g on g.id = s.group_id
    where s.id = any(done)
    group by s.from_user
  loop
    insert into public.notifications
      (user_id, actor_id, type, title, body, group_id, is_read)
    select uid, me,
           case when p_accept then 'settlement_confirmed' else 'settlement_declined' end,
           case when uid = me then 'You' else coalesce(my_name, 'Someone') end
             || case when p_accept then ' confirmed a payment of ₹'
                     else ' did not receive a payment of ₹' end
             || to_char(r.total, 'FM999999990.00'),
           case when p_accept then 'It counts now' else 'It does not count' end
             || ' · ' || r.parts,
           case when r.n = 1 then r.gid end, uid = me
    from (select me as uid union select r.from_user) sides;
  end loop;

  return jsonb_build_object('ok', true, 'answered', cardinality(done));
end $$;

-- ---------------------------------------------------------------------------
--  What changed since this phone last looked
--
--  p_since null sends every live expense and payment the caller may see.
--  Otherwise only the rows touched since then, deleted ones included so that
--  the phone can drop them.
--
--  `check` is what makes the short answer safe. Balances are built on the
--  phone from every row, so one missing row is a wrong balance with nothing
--  to show for it. It holds the count of live rows and a sum over their ids
--  and versions; when the phone's own copy does not add up to the same, it
--  asks again for everything. That covers whatever a timestamp cannot: rows
--  deleted outright, joining or leaving a group, and a slow transaction that
--  commits after a later one was already read.
--
--  security invoker on purpose: row level security decides what comes back.
--  One jsonb value, so the API's cap on rows per response cannot shorten it.
-- ---------------------------------------------------------------------------
create or replace function sw.row_version(at timestamptz)
returns bigint language sql stable set search_path = '' as $$
  select floor(extract(epoch from at) * 1000)::bigint;
$$;

create or replace function sw.row_check(id uuid, at timestamptz)
returns bigint language sql stable set search_path = '' as $$
  select ('x' || left(id::text, 8))::bit(32)::bigint
       + floor(extract(epoch from at) * 1000)::bigint % 1000000000;
$$;

create or replace function public.sync_ledger(p_since timestamptz default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with e as materialized (
    select * from public.expenses
  ), s as materialized (
    select * from public.settlements
  )
  select jsonb_build_object(
    'at', now(),
    'full', p_since is null,
    'expenses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', e.id, 'v', sw.row_version(e.updated_at),
        'group_id', e.group_id, 'payer_id', e.payer_id, 'amount', e.amount,
        'description', e.description, 'emoji', e.emoji, 'category', e.category,
        'split_mode', e.split_mode, 'notes', e.notes, 'items', e.items,
        'expense_date', e.expense_date, 'created_at', e.created_at,
        'created_by', e.created_by, 'deleted_at', e.deleted_at,
        'expense_splits', (select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', x.user_id, 'amount', x.amount)), '[]'::jsonb)
           from public.expense_splits x where x.expense_id = e.id),
        'expense_payers', (select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', x.user_id, 'amount', x.amount)), '[]'::jsonb)
           from public.expense_payers x where x.expense_id = e.id)
      )), '[]'::jsonb)
      from e
      where case when p_since is null then e.deleted_at is null
                 else e.updated_at >= p_since - interval '2 minutes' end),
    'settlements', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'v', sw.row_version(s.updated_at),
        'group_id', s.group_id, 'from_user', s.from_user, 'to_user', s.to_user,
        'amount', s.amount, 'note', s.note, 'settled_on', s.settled_on,
        'created_by', s.created_by, 'created_at', s.created_at,
        'confirmed_at', s.confirmed_at, 'deleted_at', s.deleted_at
      )), '[]'::jsonb)
      from s
      where case when p_since is null then s.deleted_at is null
                 else s.updated_at >= p_since - interval '2 minutes' end),
    'check', jsonb_build_object(
      'expenses', (select jsonb_build_array(count(*),
                     coalesce(sum(sw.row_check(e.id, e.updated_at)), 0))
                   from e where e.deleted_at is null),
      'settlements', (select jsonb_build_array(count(*),
                     coalesce(sum(sw.row_check(s.id, s.updated_at)), 0))
                   from s where s.deleted_at is null)));
$$;

-- ============================================================================
--  11c. DELETING A PERSON HAS TO ACTUALLY WORK
--
--  Fifteen foreign keys to profiles cascade. Six did not, and every one of
--  them is a table somebody fills up by using the app — so "Delete account"
--  in the admin console failed for anyone who had entered an expense, paid
--  for one, or settled up. It appeared to work only when the groups happened
--  to be deleted first, which cascaded the rows out of the way by accident.
--
--  Cascade is the only coherent option: from_user, to_user, created_by and
--  payer_id are all `not null`, so there is nothing to set them to. Deleting
--  a person therefore removes shared history and moves other people's
--  balances, which is why the console says so in as many words and why
--  blocking is offered as the thing to do instead.
-- ============================================================================

-- Spelled out one by one rather than looped: a record[] literal has no field
-- names to unpack portably, and six explicit statements are clearer than a
-- clever loop that has to be re-read every time.
alter table public.expenses drop constraint if exists expenses_payer_id_fkey;
alter table public.expenses add constraint expenses_payer_id_fkey
  foreign key (payer_id) references public.profiles(id) on delete cascade;

alter table public.expenses drop constraint if exists expenses_created_by_fkey;
alter table public.expenses add constraint expenses_created_by_fkey
  foreign key (created_by) references public.profiles(id) on delete cascade;

alter table public.settlements drop constraint if exists settlements_from_user_fkey;
alter table public.settlements add constraint settlements_from_user_fkey
  foreign key (from_user) references public.profiles(id) on delete cascade;

alter table public.settlements drop constraint if exists settlements_to_user_fkey;
alter table public.settlements add constraint settlements_to_user_fkey
  foreign key (to_user) references public.profiles(id) on delete cascade;

alter table public.settlements drop constraint if exists settlements_created_by_fkey;
alter table public.settlements add constraint settlements_created_by_fkey
  foreign key (created_by) references public.profiles(id) on delete cascade;

alter table public.recurring_expenses drop constraint if exists recurring_expenses_payer_id_fkey;
alter table public.recurring_expenses add constraint recurring_expenses_payer_id_fkey
  foreign key (payer_id) references public.profiles(id) on delete cascade;

-- ---------------------------------------------------------------------------
--  Deleting a person must not try to notify them about it
--
--  Removing a profile cascades to their expenses, and the BEFORE DELETE
--  trigger on expenses writes a notification for everyone on the split —
--  including, since notifications started covering your own actions, the
--  person being deleted. Their profile row is already gone by then, so the
--  insert fails a foreign key and the whole delete aborts with 23503. The
--  admin console's "Delete account" simply did not work.
--
--  This is the same shape as the group-delete 409: a cascade announcing
--  something about a row that is disappearing in the same statement. Same
--  remedy — a transaction-local flag, set before the cascade starts, that
--  tells the notification triggers to stay quiet. Checking whether the
--  profile still exists would not do: inside one statement the snapshot
--  still shows the row the foreign key has already accounted for.
-- ---------------------------------------------------------------------------
create or replace function public.mark_user_deleting()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('splittywise.deleting_user', old.id::text, true);
  return old;
end $$;

drop trigger if exists on_profile_deleting on public.profiles;
create trigger on_profile_deleting
  before delete on public.profiles
  for each row execute function public.mark_user_deleting();

-- ============================================================================
--  12. ADMINISTRATION
--
--  There is deliberately no separate "admin" account with a shared password.
--  This is a static site: js/config.js is delivered to the browser, so any
--  credential the page could check is a credential the visitor already has.
--  Admin is instead a flag on a real account, which means it inherits that
--  account's password rules, email confirmation and MFA.
--
--  Bootstrap the first one by hand, once:
--
--    update public.profiles set is_admin = true where email = 'you@example.com';
--
--  Everything below is gated on that flag inside the function body, not by
--  RLS on the caller. These functions are security definer because their
--  whole job is to see past RLS — so each one re-checks the caller on its
--  first line, and refusing is an exception, never an empty result.
-- ============================================================================


-- Global switches. One row per setting, so a new one does not need a
-- migration. Read only through the functions below.

insert into public.app_settings (key, value) values
  ('signups_enabled', '{"enabled": true}'::jsonb),
  ('invite_only',     '{"enabled": false}'::jsonb)
on conflict (key) do nothing;

-- Blocking an address does two things: it stops a new account being created
-- with it (the trigger below), and the admin API sets banned_until on any
-- existing account, which is what stops them logging in.
create table if not exists public.banned_emails (
  email      text primary key check (email = lower(email)),
  reason     text,
  banned_at  timestamptz not null default now(),
  banned_by  uuid references public.profiles(id) on delete set null
);

-- Who may create an account while invite_only is on. The admin's own
-- "create user" path writes here first, so it is not blocked by its own rule.
create table if not exists public.allowed_emails (
  email      text primary key check (email = lower(email)),
  note       text,
  added_at   timestamptz not null default now(),
  added_by   uuid references public.profiles(id) on delete set null
);

-- Every admin action, append-only. An admin panel without this is a panel
-- where nobody can say afterwards what was done or by whom.
-- A pass for one of ./scripts/db e2e's throwaway accounts, so the suite
-- still runs while Access has new accounts closed or invite-only. The suite
-- writes one with the service key just before it creates each account and
-- deletes them all when it ends. handle_new_user() honours a pass only for a
-- reserved test address (sw.is_test_address) and only until it expires, so
-- no pass can ever let a real person in. Clients cannot write here at all.
--
-- A table rather than a flag in the account's app_metadata: the Auth admin
-- API writes app_metadata in an update after the insert, and the gate runs
-- on the insert, so it would never see the flag.
create table if not exists public.test_signup_passes (
  email       text primary key check (email = lower(email)),
  expires_at  timestamptz not null default now() + interval '15 minutes'
);

create table if not exists public.admin_audit (
  id            uuid primary key default gen_random_uuid(),
  actor_id      uuid references public.profiles(id) on delete set null,
  actor_email   text not null default '',
  action        text not null,
  target_email  text,
  target_id     uuid,
  detail        jsonb not null default '{}'::jsonb,
  at            timestamptz not null default now()
);

-- Client-side failures, so "any failures i can see" is answerable. The app
-- already surfaces an error as a toast; this keeps it after the toast is gone.
create table if not exists public.error_reports (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references public.profiles(id) on delete set null,
  message    text not null,
  source     text,
  line       int,
  col        int,
  stack      text,
  url        text,
  ua         text,
  at         timestamptz not null default now()
);

create index if not exists idx_admin_audit_at    on public.admin_audit (at desc);
create index if not exists idx_error_reports_at  on public.error_reports (at desc);
create index if not exists idx_error_reports_msg on public.error_reports (message);
create index if not exists idx_profiles_created  on public.profiles (created_at desc);

alter table public.app_settings   enable row level security;
alter table public.banned_emails  enable row level security;
alter table public.allowed_emails enable row level security;
alter table public.test_signup_passes enable row level security;
revoke all on public.test_signup_passes from anon, authenticated;
alter table public.admin_audit    enable row level security;
alter table public.error_reports  enable row level security;

-- ---------------------------------------------------------------------------
--  Is the caller an admin? In `sw`, because policies call it and the REST
--  API must not expose it.
-- ---------------------------------------------------------------------------

-- These four tables are admin-only, and reachable only through the security
-- definer functions below. The policies exist so that a direct REST call with
-- an admin's own token can read them too, and so nothing is RLS-enabled with
-- no policy at all.
drop policy if exists app_settings_admin on public.app_settings;
create policy app_settings_admin on public.app_settings
  for select using (sw.is_admin((select auth.uid())));

drop policy if exists banned_emails_admin on public.banned_emails;
create policy banned_emails_admin on public.banned_emails
  for select using (sw.is_admin((select auth.uid())));

drop policy if exists allowed_emails_admin on public.allowed_emails;
create policy allowed_emails_admin on public.allowed_emails
  for select using (sw.is_admin((select auth.uid())));

drop policy if exists test_signup_passes_admin on public.test_signup_passes;
create policy test_signup_passes_admin on public.test_signup_passes
  for select using (sw.is_admin((select auth.uid())));

drop policy if exists admin_audit_admin on public.admin_audit;
create policy admin_audit_admin on public.admin_audit
  for select using (sw.is_admin((select auth.uid())));

-- Anyone may report their own failure; only an admin may read them. Writing
-- one for somebody else is pointless and would let a client forge blame.
drop policy if exists error_reports_own_insert on public.error_reports;
create policy error_reports_own_insert on public.error_reports
  for insert with check (user_id = (select auth.uid()));

drop policy if exists error_reports_admin_read on public.error_reports;
create policy error_reports_admin_read on public.error_reports
  for select using (sw.is_admin((select auth.uid())));

-- A loop that throws on every frame would otherwise write thousands of rows.
-- Dropping the row silently is right here: the report is a courtesy, and
-- failing the client's insert would turn one bug into two.
create or replace function public.cap_error_reports()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.error_reports
      where user_id = new.user_id and at > now() - interval '1 hour') >= 50 then
    return null;
  end if;
  return new;
end $$;

drop trigger if exists on_error_report on public.error_reports;
create trigger on_error_report
  before insert on public.error_reports
  for each row execute function public.cap_error_reports();

-- An address that can never belong to a real person.
--
-- RFC 2606 sets example.com/net/org aside, and the .test, .example, .invalid
-- and .localhost top-level domains, precisely so they can never be resolved
-- or delivered to. ./scripts/db e2e signs up a throwaway account on one of
-- them every time it runs, and every one of those put a "somebody created an
-- account" notification on every admin's phone — for a person who does not
-- exist and is deleted again seconds later.
--
-- Only the admin announcement is suppressed. The account is still created,
-- still appears in the console's People list, and a real failure is still
-- reported: this is about not paging somebody over a test fixture.
create or replace function sw.is_test_address(addr text)
returns boolean language sql immutable set search_path = '' as $$
  select lower(coalesce(addr, '')) ~
    '@(([^@]*\.)?example\.(com|net|org)|([^@]*\.)?(test|example|invalid|localhost))$';
$$;

-- And clear the ones already sent. Seventy-six of the seventy-seven
-- announcements on this project were throwaway accounts from ./scripts/db
-- e2e, for people who never existed and were deleted seconds later. Safe to
-- re-run, and it only ever touches announcements about reserved addresses.
delete from public.notifications
 where type = 'account_created' and sw.is_test_address(body);

-- ---------------------------------------------------------------------------
--  Signup gate
--
--  Authoritative, because it runs inside the transaction that creates the
--  user: raising here means no auth.users row and no profile. The client
--  asks netlify/functions/signup-check first only so it can say *why*.
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  addr text := lower(new.email);
  -- One of ./scripts/db e2e's own throwaway accounts: see test_signup_passes.
  -- Passes the closed and invite-only gates, never the ban list.
  fixture boolean := sw.is_test_address(addr) and exists (
    select 1 from public.test_signup_passes
     where email = addr and expires_at > now());
begin
  if exists (select 1 from public.banned_emails where email = addr) then
    raise exception 'This email address is blocked.' using errcode = 'check_violation';
  end if;

  if not fixture and not coalesce((select (value->>'enabled')::boolean
                   from public.app_settings where key = 'signups_enabled'), true) then
    raise exception 'New accounts are closed.' using errcode = 'check_violation';
  end if;

  if not fixture and coalesce((select (value->>'enabled')::boolean
               from public.app_settings where key = 'invite_only'), false)
     and not exists (select 1 from public.allowed_emails where email = addr) then
    raise exception 'This app is invite only.' using errcode = 'check_violation';
  end if;

  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    addr,
    coalesce(
      nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
      split_part(new.email, '@', 1)
    )
  )
  on conflict (id) do nothing;

  -- Every admin hears about a new account — unless it is a reserved test
  -- address, which is never a person. See sw.is_test_address().
  --
  -- Wrapped in its own exception block, and this matters more than it looks:
  -- everything in this trigger runs inside the transaction that creates the
  -- user, so anything that raises here takes the whole signup with it. That
  -- is precisely how an unrelated mail misconfiguration turned into "500,
  -- account not created" — a signup must never fail because a courtesy
  -- notification could not be written.
  if not sw.is_test_address(addr) then
    begin
      insert into public.notifications (user_id, actor_id, type, title, body)
      select p.id, new.id, 'account_created',
             coalesce(
               nullif(trim(new.raw_user_meta_data->>'full_name'), ''),
               split_part(new.email, '@', 1)
             ) || ' created an account',
             addr
      from public.profiles p
      where p.is_admin and p.id <> new.id;
    exception when others then
      -- Deliberately silent. There is nowhere useful to report this from
      -- inside a signup, and failing is not an option.
      null;
    end;
  end if;

  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
--  profiles.email follows the login address
--
--  Changing your address (Account → Email) goes through Supabase Auth and its
--  confirmation mail, and used to stop there: profiles.email kept the old
--  one, so friends still found you under it and notification mail went to
--  it. Clients can no longer write the column at all (see profiles_update),
--  so this is the only way it moves — and only once the new address is
--  confirmed, because that is when auth.users.email changes.
--
--  A clash leaves the profile as it was rather than failing the change of
--  address: the login is what matters, and the console shows both.
-- ---------------------------------------------------------------------------
create or replace function public.sync_profile_email()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    update public.profiles
       set email = lower(new.email), updated_at = now()
     where id = new.id and email is distinct from lower(new.email);
  exception when unique_violation then
    null;
  end;
  return new;
end $$;

drop trigger if exists on_auth_user_email_changed on auth.users;
create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row
  when (old.email is distinct from new.email and new.email is not null)
  execute function public.sync_profile_email();

-- And mend any profile that already drifted, including one pointed at an
-- address that was never its own while the column was still writable. One
-- row at a time, so a single clash does not stop the rest — and twice, so a
-- profile squatting somebody's address is moved off it before that somebody
-- is retried.
do $$
declare r record; pass int;
begin
  for pass in 1..2 loop
    for r in
      select p.id, lower(u.email) as addr
        from public.profiles p join auth.users u on u.id = p.id
       where u.email is not null and p.email is distinct from lower(u.email)
    loop
      begin
        update public.profiles set email = r.addr, updated_at = now() where id = r.id;
      exception when unique_violation then
        if pass = 2 then
          raise notice 'profile % could not take its login address: another profile holds it', r.id;
        end if;
      end;
    end loop;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
--  Admin reads and writes
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
--  is_admin cannot be self-granted
--
--  profiles_update lets you update your own row, which is right for your
--  name and your UPI ID — and would have let anybody run
--
--    update profiles set is_admin = true where id = auth.uid()
--
--  straight from the browser console. RLS is row-level, not column-level,
--  so the policy cannot express "every column but this one". A trigger can.
--
--  Only admin_set_profile() may move the flag, and it sets a transaction
--  local marker first so this trigger knows the change came from there.
-- ---------------------------------------------------------------------------
create or replace function public.guard_admin_flag()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- coalesce is load-bearing: current_setting(name, true) is NULL when the
  -- setting has never been set, and `NULL <> 'yes'` is NULL, not true — so
  -- without it this `if` never fires and the guard silently permits
  -- everything. That exact bug let a normal user grant themselves admin.
  -- The service_role key is the project owner's, never in a browser, and it
  -- already bypasses every RLS policy — so blocking it from one column is
  -- theatre that only makes bootstrapping awkward. A normal signed-in user
  -- is still refused, which is the whole point.
  if new.is_admin is distinct from old.is_admin
     and coalesce(current_setting('splittywise.granting_admin', true), 'no') <> 'yes'
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'is_admin can only be changed by an administrator.'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

drop trigger if exists on_profile_admin_guard on public.profiles;
create trigger on_profile_admin_guard
  before update on public.profiles
  for each row execute function public.guard_admin_flag();

create or replace function public.admin_log(
  p_action text, p_target_email text default null,
  p_target_id uuid default null, p_detail jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  insert into public.admin_audit (actor_id, actor_email, action, target_email, target_id, detail)
  values (me, coalesce((select email from public.profiles where id = me), ''),
          p_action, lower(nullif(p_target_email, '')), p_target_id, coalesce(p_detail, '{}'::jsonb));
end $$;

-- The dashboard, in one round trip rather than a dozen.
create or replace function public.admin_stats()
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); out jsonb;
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;

  select jsonb_build_object(
    'users',           (select count(*) from public.profiles),
    'admins',          (select count(*) from public.profiles where is_admin),
    'banned',          (select count(*) from public.banned_emails),
    'groups',          (select count(*) from public.groups),
    'expenses',        (select count(*) from public.expenses where deleted_at is null),
    'expenses_binned', (select count(*) from public.expenses where deleted_at is not null),
    'settlements',     (select count(*) from public.settlements where deleted_at is null),
    'settled_paise',   (select coalesce(round(sum(amount) * 100), 0)::bigint
                        from public.settlements
                        where deleted_at is null and confirmed_at is not null),
    'groups_reminding',(select count(*) from public.groups where settle_up_day is not null),
    -- Total value passing through the app. Not anyone's balance: the sum of
    -- every live expense, which is the only figure that is meaningful here.
    'volume_paise',    (select coalesce(round(sum(amount) * 100), 0)::bigint
                        from public.expenses where deleted_at is null),
    'errors_24h',      (select count(*) from public.error_reports
                        where at > now() - interval '24 hours'),
    'errors_total',    (select count(*) from public.error_reports),
    -- So "will this fill up the database?" is answerable by looking, rather
    -- than by being reassured.
    'audit_rows',      (select count(*) from public.admin_audit),
    'db_bytes',        pg_database_size(current_database()),
    'kept_bytes',      pg_total_relation_size('public.admin_audit')
                     + pg_total_relation_size('public.error_reports')
                     + pg_total_relation_size('public.notifications'),
    -- "Active" means wrote something, not opened the app: we do not track
    -- sessions, and inventing a number would be worse than not having one.
    'active_7d',       (select count(distinct created_by) from public.expenses
                        where created_at > now() - interval '7 days'),
    'active_30d',      (select count(distinct created_by) from public.expenses
                        where created_at > now() - interval '30 days'),
    'signups_enabled', coalesce((select (value->>'enabled')::boolean
                                 from public.app_settings where key = 'signups_enabled'), true),
    'invite_only',     coalesce((select (value->>'enabled')::boolean
                                 from public.app_settings where key = 'invite_only'), false),
    'timezone',        coalesce((select value->>'tz' from public.app_settings
                                 where key = 'timezone'), 'Asia/Kolkata'),
    'local_now',       to_char(now() at time zone coalesce(
                         (select value->>'tz' from public.app_settings
                          where key = 'timezone'), 'Asia/Kolkata'),
                         'YYYY-MM-DD HH24:MI'),
    'reminders_scheduled', exists (
                         select 1 from cron.job
                         where jobname = 'splittywise-settle-reminders' and active),
    'recurring_scheduled', exists (
                         select 1 from cron.job
                         where jobname = 'splittywise-recurring' and active),
    'allowed_emails',  (select count(*) from public.allowed_emails),
    -- Thirty days of counts, zero-filled, so a gap shows as a gap.
    'series',          (select coalesce(jsonb_agg(jsonb_build_object(
                            'day', d::date,
                            'signups', (select count(*) from public.profiles
                                        where created_at::date = d::date),
                            'expenses', (select count(*) from public.expenses
                                         where created_at::date = d::date),
                            'errors', (select count(*) from public.error_reports
                                       where at::date = d::date)
                          ) order by d), '[]'::jsonb)
                        from generate_series(current_date - 29, current_date, '1 day') d)
  ) into out;

  return out;
end $$;

-- One page of people, newest first, with enough to act on.
create or replace function public.admin_users(
  p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); q text; out jsonb;
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  q := '%' || lower(trim(coalesce(p_search, ''))) || '%';

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.created_at desc), '[]'::jsonb)
    into out
  from (
    select p.id, p.email, p.full_name, p.is_admin, p.created_at, p.avatar_emoji,
           p.email_notify,
           exists (select 1 from public.banned_emails b where b.email = p.email) as banned,
           (select count(*) from public.expenses e
             where e.created_by = p.id and e.deleted_at is null) as expenses,
           (select count(*) from public.group_members gm where gm.user_id = p.id) as groups,
           (select max(e.created_at) from public.expenses e where e.created_by = p.id) as last_write
    from public.profiles p
    where p_search is null or trim(p_search) = ''
       or lower(p.email) like q or lower(p.full_name) like q
    order by p.created_at desc
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    offset greatest(0, coalesce(p_offset, 0))
  ) t;

  return out;
end $$;

-- Everything about one person, which is the "see their data" half of the ask.
create or replace function public.admin_user_detail(p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); out jsonb;
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;

  select jsonb_build_object(
    'profile', (select row_to_json(p)::jsonb from public.profiles p where p.id = p_user),
    'groups',  (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', g.id, 'name', g.name, 'emoji', g.emoji,
                  'members', (select count(*) from public.group_members m where m.group_id = g.id)
                ) order by g.created_at desc), '[]'::jsonb)
                from public.groups g
                join public.group_members gm on gm.group_id = g.id and gm.user_id = p_user),
    'friends', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', pr.id, 'email', pr.email, 'name', pr.full_name)), '[]'::jsonb)
                from public.friendships f
                join public.profiles pr on pr.id = case when f.user_a = p_user
                                                        then f.user_b else f.user_a end
                where p_user in (f.user_a, f.user_b)),
    'expenses', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', e.id, 'description', e.description, 'amount', e.amount,
                  'date', e.expense_date, 'emoji', e.emoji, 'group_id', e.group_id,
                  'deleted_at', e.deleted_at,
                  'share', (select s.amount from public.expense_splits s
                            where s.expense_id = e.id and s.user_id = p_user)
                ) order by e.expense_date desc, e.created_at desc), '[]'::jsonb)
                from public.expenses e
                where exists (select 1 from public.expense_splits s
                              where s.expense_id = e.id and s.user_id = p_user)
                   or e.created_by = p_user),
    'settlements', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', s.id, 'from_user', s.from_user, 'to_user', s.to_user,
                  'amount', s.amount, 'on', s.settled_on, 'note', s.note)
                  order by s.settled_on desc), '[]'::jsonb)
                from public.settlements s
                where p_user in (s.from_user, s.to_user) and s.deleted_at is null),
    'errors', (select coalesce(jsonb_agg(jsonb_build_object(
                  'message', r.message, 'at', r.at, 'source', r.source)
                  order by r.at desc), '[]'::jsonb)
                from public.error_reports r where r.user_id = p_user)
  ) into out;

  if out->'profile' is null or out->>'profile' is null then
    raise exception 'No such person.';
  end if;
  return out;
end $$;

-- Editing somebody's profile. Email is deliberately not editable here: it is
-- the login identity, lives in auth.users, and changing only this copy would
-- put the two out of step. The admin function does that through the auth API.
create or replace function public.admin_set_profile(
  p_user uuid, p_full_name text default null, p_upi_id text default null,
  p_is_admin boolean default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); target_email text;
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  select email into target_email from public.profiles where id = p_user;
  if target_email is null then raise exception 'No such person.'; end if;

  -- Taking your own admin rights away locks you out of this panel with no
  -- way back except SQL, so it is refused rather than confirmed.
  if p_user = me and p_is_admin = false then
    raise exception 'You cannot remove your own admin rights.';
  end if;

  -- Transaction local, so it is gone the moment this function returns and
  -- cannot be left switched on for anything else.
  perform set_config('splittywise.granting_admin', 'yes', true);

  update public.profiles set
    full_name  = coalesce(nullif(trim(p_full_name), ''), full_name),
    upi_id     = case when p_upi_id is null then upi_id
                      else nullif(trim(p_upi_id), '') end,
    is_admin   = coalesce(p_is_admin, is_admin),
    updated_at = now()
  where id = p_user;

  perform set_config('splittywise.granting_admin', 'no', true);

  perform public.admin_log('profile_edited', target_email, p_user,
    jsonb_build_object('full_name', p_full_name, 'upi_id', p_upi_id, 'is_admin', p_is_admin));

  return (select row_to_json(p)::jsonb from public.profiles p where p.id = p_user);
end $$;

-- Bin or restore anybody's expense, and delete a group.
create or replace function public.admin_set_expense_deleted(p_expense uuid, p_deleted boolean)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); d text;
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  select description into d from public.expenses where id = p_expense;
  if d is null then raise exception 'No such expense.'; end if;

  update public.expenses
     set deleted_at = case when p_deleted then now() else null end, updated_at = now()
   where id = p_expense;

  perform public.admin_log(
    case when p_deleted then 'expense_binned' else 'expense_restored' end,
    null, p_expense, jsonb_build_object('description', d));
end $$;

create or replace function public.admin_delete_group(p_group uuid)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); n text;
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  select name into n from public.groups where id = p_group;
  if n is null then raise exception 'No such group.'; end if;

  perform public.admin_log('group_deleted', null, p_group, jsonb_build_object('name', n));
  delete from public.groups where id = p_group;
end $$;

-- Global switches.
-- Which midnight the settle-up day means. Validated against Postgres's own
-- timezone list, so a typo cannot leave reminders never firing — an invalid
-- name would make `now() at time zone tz` raise inside the cron job, where
-- nobody would see it.
create or replace function public.admin_set_timezone(p_tz text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); wanted text := trim(coalesce(p_tz, ''));
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  if not exists (select 1 from pg_timezone_names where name = wanted) then
    raise exception '% is not a timezone Postgres knows.', wanted;
  end if;

  insert into public.app_settings (key, value, updated_at, updated_by)
  values ('timezone', jsonb_build_object('tz', wanted), now(), me)
  on conflict (key) do update
    set value = excluded.value, updated_at = now(), updated_by = me;

  perform public.admin_log('timezone_changed', null, null,
    jsonb_build_object('tz', wanted));

  return jsonb_build_object('tz', wanted,
    'local_now', to_char(now() at time zone wanted, 'YYYY-MM-DD HH24:MI'));
end $$;

create or replace function public.admin_set_setting(p_key text, p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  if p_key not in ('signups_enabled', 'invite_only') then
    raise exception 'Unknown setting %.', p_key;
  end if;

  insert into public.app_settings (key, value, updated_at, updated_by)
  values (p_key, jsonb_build_object('enabled', p_enabled), now(), me)
  on conflict (key) do update
    set value = excluded.value, updated_at = now(), updated_by = me;

  perform public.admin_log('setting_changed', null, null,
    jsonb_build_object('key', p_key, 'enabled', p_enabled));

  return jsonb_build_object('key', p_key, 'enabled', p_enabled);
end $$;

-- The signup allowlist, for invite-only mode.
create or replace function public.admin_allow_email(p_email text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); addr text := lower(trim(p_email));
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  if addr !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'That is not an email address.'; end if;

  insert into public.allowed_emails (email, note, added_by)
  values (addr, nullif(trim(p_note), ''), me)
  on conflict (email) do update set note = excluded.note, added_by = me;

  perform public.admin_log('email_allowed', addr, null, '{}'::jsonb);
end $$;

create or replace function public.admin_disallow_email(p_email text)
returns void language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); addr text := lower(trim(p_email));
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  delete from public.allowed_emails where email = addr;
  perform public.admin_log('email_disallowed', addr, null, '{}'::jsonb);
end $$;

create or replace function public.admin_lists()
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  return jsonb_build_object(
    'banned',  (select coalesce(jsonb_agg(jsonb_build_object(
                  'email', b.email, 'reason', b.reason, 'at', b.banned_at,
                  'by', (select email from public.profiles p where p.id = b.banned_by),
                  'has_account', exists (select 1 from public.profiles p where p.email = b.email))
                  order by b.banned_at desc), '[]'::jsonb) from public.banned_emails b),
    'allowed', (select coalesce(jsonb_agg(jsonb_build_object(
                  'email', a.email, 'note', a.note, 'at', a.added_at,
                  'signed_up', exists (select 1 from public.profiles p where p.email = a.email))
                  order by a.added_at desc), '[]'::jsonb) from public.allowed_emails a)
  );
end $$;

-- Failures, grouped, because forty copies of one bug is one bug.
create or replace function public.admin_errors(p_limit int default 100)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  return jsonb_build_object(
    'grouped', (select coalesce(jsonb_agg(row_to_json(g)::jsonb order by g.n desc), '[]'::jsonb)
                from (select r.message, count(*) as n, max(r.at) as last_at,
                             count(distinct r.user_id) as people,
                             (array_agg(r.source order by r.at desc))[1] as source,
                             (array_agg(r.stack  order by r.at desc))[1] as stack
                      from public.error_reports r
                      group by r.message
                      order by count(*) desc
                      limit greatest(1, least(coalesce(p_limit, 100), 500))) g),
    'recent',  (select coalesce(jsonb_agg(jsonb_build_object(
                  'message', r.message, 'at', r.at, 'source', r.source, 'line', r.line,
                  'url', r.url, 'ua', r.ua,
                  'who', (select email from public.profiles p where p.id = r.user_id))
                  order by r.at desc), '[]'::jsonb)
                from (select * from public.error_reports order by at desc limit 50) r)
  );
end $$;

create or replace function public.admin_clear_errors()
returns int language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); n int;
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  delete from public.error_reports;
  get diagnostics n = row_count;
  perform public.admin_log('errors_cleared', null, null, jsonb_build_object('rows', n));
  return n;
end $$;

create or replace function public.admin_audit_log(p_limit int default 200)
returns jsonb language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not sw.is_admin(me) then raise exception 'Not an administrator.'; end if;
  return (select coalesce(jsonb_agg(row_to_json(a)::jsonb order by a.at desc), '[]'::jsonb)
          from (select * from public.admin_audit
                order by at desc
                limit greatest(1, least(coalesce(p_limit, 200), 1000))) a);
end $$;

-- ============================================================================
--  12b. EMAIL CADENCE AND DIGESTS
--
--  profiles.email_cadence / email_hour (added in section 1) say how often
--  somebody is emailed. netlify/functions/digest.mjs runs hourly, sends the
--  daily, weekly and monthly digests and the Sunday push, and records each in
--  notification_log. README 4.12.
-- ============================================================================

-- email_notify is what older clients write; email_cadence is what they mean
-- now. Whichever one an update changed wins, and the other is set to agree:
--
--   email_cadence written       email_notify := cadence <> 'off'
--   email_notify switched on    cadence 'off' becomes 'instant' (what the
--                               switch always meant); any digest is kept
--   email_notify switched off   cadence := 'off'
--
-- So email_notify is always exactly (email_cadence <> 'off'), and an old
-- client toggling it cannot leave the two contradicting each other.
create or replace function public.sync_email_cadence()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.email_cadence = 'off' and new.email_notify then
      new.email_cadence := 'instant';
    end if;
  elsif new.email_cadence is distinct from old.email_cadence then
    null;   -- the new column was written; it wins
  elsif new.email_notify is distinct from old.email_notify then
    new.email_cadence := case
      when not new.email_notify then 'off'
      when old.email_cadence = 'off' then 'instant'
      else old.email_cadence end;
  end if;
  new.email_notify := new.email_cadence <> 'off';
  return new;
end $$;

drop trigger if exists on_profile_email_cadence on public.profiles;
create trigger on_profile_email_cadence
  before insert or update of email_cadence, email_notify on public.profiles
  for each row execute function public.sync_email_cadence();

-- One row per digest or weekly push sent, keyed on who, what and which
-- period ('2026-12-22' for a day, 'W2026-12-20' for the week ending that
-- Sunday, '2026-12' for a month). The function inserts the row *before*
-- sending, ignoring duplicates, and sends only when its insert returned a
-- row — so two runs, or one retried, cannot mail anybody twice. A failed
-- send deletes its row so a later run can try again.
--
-- Server-only. RLS is on with no policy, and every client grant is revoked:
-- a user able to write here could pre-claim their own digests (harmless) or,
-- were the user_id unchecked, anybody else's (not).
create table if not exists public.notification_log (
  user_id  uuid not null references public.profiles(id) on delete cascade,
  kind     text not null check (kind in ('digest_daily','digest_weekly',
                                         'digest_monthly','weekly_push')),
  period   text not null,
  sent_at  timestamptz not null default now(),
  primary key (user_id, kind, period)
);
create index if not exists idx_notification_log_period on public.notification_log (period);
create index if not exists idx_notification_log_last
  on public.notification_log (user_id, kind, sent_at desc);

alter table public.notification_log enable row level security;
revoke all on public.notification_log from anon, authenticated;
grant select, insert, update, delete on public.notification_log to service_role;

-- ---------------------------------------------------------------------------
--  Where somebody stands, for a digest
--
--  {
--    net:      overall position (sw.user_net — the app's headline figure)
--    groups:   [{ id, name, emoji, net }]  groups they are in and not square
--    friends:  [{ id, name, net }]         friends, outside any group, not
--                                          square
--    other:    what is left of net once groups and friends are accounted
--              for — expenses outside groups with several payers, which have
--              no single counterparty, and groups since left. Usually 0.
--    activity: { expenses, settlements, share } since p_since — expenses and
--              payments involving them, and their share of those expenses
--    since:    p_since
--  }
--  Positive means they are owed, negative that they owe. groups + friends +
--  other always add up to net.
--
--  Friends: an expense outside a group with one payer is "everybody on the
--  split owes the payer their share" — exactly what the app's own pairwise
--  netting gives for one payer — and a payment outside a group cancels that
--  much between its two people.
--
--  Service role only: it reads anybody's ledger by id, so no client may
--  call it (grants below, and the check on its first line). The attack suite
--  tries.
-- ---------------------------------------------------------------------------
create or replace function public.digest_snapshot(p_user uuid, p_since timestamptz)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  overall   numeric := 0;
  ingroups  numeric := 0;
  infriends numeric := 0;
  v_groups  jsonb;
  v_friends jsonb;
  n_exp     int;
  n_set     int;
  share     numeric;
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated') then
    raise exception 'digest_snapshot is for the server only.'
      using errcode = 'insufficient_privilege';
  end if;
  if p_user is null then return null; end if;

  overall := sw.user_net(p_user);

  select coalesce(jsonb_agg(jsonb_build_object(
             'id', g.id, 'name', g.name, 'emoji', g.emoji, 'net', round(g.net, 2))
           order by abs(g.net) desc, g.name) filter (where round(g.net, 2) <> 0), '[]'::jsonb),
         coalesce(sum(g.net), 0)
    into v_groups, ingroups
  from (select gr.id, gr.name, gr.emoji, sw.group_member_net(gr.id, p_user) as net
        from public.groups gr
        join public.group_members gm on gm.group_id = gr.id and gm.user_id = p_user) g;

  with mine as (
    select e.id, e.payer_id,
           (select count(*) from public.expense_payers ep where ep.expense_id = e.id) as npay,
           (select min(ep.user_id::text)::uuid from public.expense_payers ep
             where ep.expense_id = e.id) as onepay
    from public.expenses e
    where e.group_id is null and e.deleted_at is null
      and (e.payer_id = p_user
           or exists (select 1 from public.expense_splits es
                      where es.expense_id = e.id and es.user_id = p_user)
           or exists (select 1 from public.expense_payers ep
                      where ep.expense_id = e.id and ep.user_id = p_user))
  ), single as (
    select id, case when npay = 0 then payer_id else onepay end as payer
    from mine where npay <= 1
  ), edges as (
    -- they paid: everyone else on the split owes them their share
    select es.user_id as friend, es.amount as amt
    from single s join public.expense_splits es on es.expense_id = s.id
    where s.payer = p_user and es.user_id <> p_user
    union all
    -- somebody else paid: they owe that person their own share
    select s.payer, -es.amount
    from single s join public.expense_splits es
      on es.expense_id = s.id and es.user_id = p_user
    where s.payer <> p_user
    union all
    select st.to_user, st.amount from public.settlements st
     where st.group_id is null and st.deleted_at is null
       and st.confirmed_at is not null and st.from_user = p_user
    union all
    select st.from_user, -st.amount from public.settlements st
     where st.group_id is null and st.deleted_at is null
       and st.confirmed_at is not null and st.to_user = p_user
  ), nets as (
    select friend, sum(amt) as net from edges group by friend
  )
  select coalesce(jsonb_agg(jsonb_build_object(
             'id', n.friend, 'name', coalesce(p.full_name, ''), 'net', round(n.net, 2))
           order by abs(n.net) desc, p.full_name) filter (where round(n.net, 2) <> 0), '[]'::jsonb),
         coalesce(sum(n.net), 0)
    into v_friends, infriends
  from nets n left join public.profiles p on p.id = n.friend;

  select count(*),
         coalesce(sum((select coalesce(sum(es.amount), 0) from public.expense_splits es
                       where es.expense_id = e.id and es.user_id = p_user)), 0)
    into n_exp, share
  from public.expenses e
  where e.deleted_at is null
    and e.created_at >= coalesce(p_since, now() - interval '7 days')
    and (e.payer_id = p_user
         or exists (select 1 from public.expense_splits es
                    where es.expense_id = e.id and es.user_id = p_user)
         or exists (select 1 from public.expense_payers ep
                    where ep.expense_id = e.id and ep.user_id = p_user));

  select count(*) into n_set
  from public.settlements st
  where st.deleted_at is null
    and st.created_at >= coalesce(p_since, now() - interval '7 days')
    and p_user in (st.from_user, st.to_user);

  return jsonb_build_object(
    'net',      round(overall, 2),
    'groups',   v_groups,
    'friends',  v_friends,
    'other',    round(overall - ingroups - infriends, 2),
    'activity', jsonb_build_object('expenses', n_exp, 'settlements', n_set,
                                   'share', round(share, 2)),
    'since',    p_since);
end $$;

create or replace function public.close_invites_on_leave()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.invites i
  where i.group_id = old.group_id
    and (i.created_by = old.user_id
         or (auth.uid() is not null and auth.uid() <> old.user_id));
  return null;
end $$;
drop trigger if exists on_member_left_close_invites on public.group_members;
create trigger on_member_left_close_invites
  after delete on public.group_members
  for each row execute function public.close_invites_on_leave();

create or replace function public.check_recurring_people()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  me   uuid := auth.uid();
  a    uuid;
  who  text;
begin
  if me is null then return new; end if;

  -- Whoever is asked has to be able to answer. In a group that is a member;
  -- without one, create_expense() lets somebody add only their own friends,
  -- so they must know everybody on the bill.
  if new.ask is not null and (tg_op = 'INSERT' or new.ask is distinct from old.ask
      or new.group_id is distinct from old.group_id or new.splits is distinct from old.splits
      or new.payer_id is distinct from old.payer_id) then
    foreach a in array new.ask loop
      if new.group_id is not null then
        if a is null or not sw.is_group_member(new.group_id, a) then
          raise exception 'Everybody you remind must be in the group';
        end if;
      else
        if a is null or (a <> me and not sw.are_friends(me, a)) then
          raise exception 'You can only remind yourself or a friend';
        end if;
        if exists (
          select 1 from (
            select (x->>'user_id')::uuid as u from jsonb_array_elements(new.splits) x
            union select new.payer_id
          ) everyone
          where u <> a and not sw.are_friends(a, u)
        ) then
          select full_name into who from public.profiles where id = a;
          raise exception '% is not friends with everybody on this bill, so they could not add it. Put it in a group, or remind somebody else.', who;
        end if;
      end if;
    end loop;
  end if;

  if tg_op = 'UPDATE' then
    if new.payer_id = old.payer_id
       and (new.group_id is null or new.group_id is not distinct from old.group_id) then
      return new;
    end if;
  end if;
  if new.group_id is not null then
    if not sw.is_group_member(new.group_id, me) then
      raise exception 'You are not a member of this group';
    end if;
    if not sw.is_group_member(new.group_id, new.payer_id) then
      raise exception 'Whoever pays must be in the group';
    end if;
  elsif new.payer_id <> me and not sw.are_friends(me, new.payer_id) then
    raise exception 'Whoever pays must be you or a friend';
  end if;
  return new;
end $$;
drop trigger if exists on_recurring_check_people on public.recurring_expenses;
create trigger on_recurring_check_people
  before insert or update on public.recurring_expenses
  for each row execute function public.check_recurring_people();

do $$
declare t text;
begin
  foreach t in array array['expenses','expense_splits','expense_payers','settlements','recurring_expenses'] loop
    execute format('alter table public.%I drop constraint if exists %I', t, t || '_amount_is_a_number');
    execute format('alter table public.%I add constraint %I check (amount <> ''NaN'')', t, t || '_amount_is_a_number');
  end loop;
end $$;

create index if not exists idx_expenses_created_by     on public.expenses(created_by);
create index if not exists idx_groups_created_by       on public.groups(created_by);
create index if not exists idx_notifications_expense   on public.notifications(expense_id);
create index if not exists idx_notifications_group     on public.notifications(group_id);
create index if not exists idx_notifications_actor     on public.notifications(actor_id, created_at desc);
create index if not exists idx_recurring_group         on public.recurring_expenses(group_id);
create index if not exists idx_recurring_payer         on public.recurring_expenses(payer_id);
create index if not exists idx_settlements_created_by  on public.settlements(created_by);

-- When a group's owner leaves, the longest-standing member takes over.
create or replace function public.hand_over_group_on_leave()
returns trigger language plpgsql security definer set search_path = '' as $$
declare heir uuid;
begin
  if coalesce(current_setting('splittywise.deleting_user', true), '') <> '' then return null; end if;
  select m.user_id into heir from public.group_members m
   where m.group_id = old.group_id order by m.joined_at, m.user_id limit 1;
  if heir is null then return null; end if;
  update public.groups set created_by = heir where id = old.group_id and created_by = old.user_id;
  if found then
    update public.group_members set role = 'owner' where group_id = old.group_id and user_id = heir;
  end if;
  return null;
end $$;
revoke execute on function public.hand_over_group_on_leave() from public, anon, authenticated;
drop trigger if exists on_member_left_hand_over on public.group_members;
create trigger on_member_left_hand_over
  after delete on public.group_members
  for each row execute function public.hand_over_group_on_leave();

-- Ends every session of one account, for the admin panel. Service key only.
create or replace function public.admin_end_sessions(p_user uuid)
returns void language sql security definer set search_path = '' as $$
  delete from auth.sessions where user_id = p_user;
$$;

-- ============================================================================
--  13. GRANTS
--
--  Postgres grants EXECUTE on a new function to PUBLIC by default, which is
--  how every one of these became callable by the anon role. Revoked first,
--  then granted to `authenticated` only.
-- ============================================================================

do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig, n.nspname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'sw') and p.prokind = 'f'
  loop
    execute 'revoke all on function ' || r.sig || ' from public';
    execute 'revoke all on function ' || r.sig || ' from anon';
    -- `authenticated` too, and this one matters most.
    --
    -- Supabase sets ALTER DEFAULT PRIVILEGES so a newly created function in
    -- public is granted to anon and authenticated automatically. Revoking
    -- only from public and anon therefore left every function callable by
    -- any signed-in user — harmless for the ones that check their caller,
    -- and not harmless at all for cron_settle_reminders(), which a user
    -- could call to write reminders into every other member's feed.
    --
    -- With this, the explicit grants below are the whole story: if it is not
    -- listed there, no client can call it. `./scripts/db attack` tries the
    -- two that must stay out of reach, and ./scripts/db e2e calls every one
    -- the app actually uses.
    execute 'revoke all on function ' || r.sig || ' from authenticated';
  end loop;
end $$;

grant execute on function public.my_profile()                           to authenticated;
grant execute on function public.add_friend_by_email(text)              to authenticated;
grant execute on function public.add_group_peer_as_friend(uuid, uuid)    to authenticated;
grant execute on function public.create_group(text, text, text)         to authenticated;
grant execute on function public.add_group_member_by_email(uuid, text)  to authenticated;
grant execute on function public.mark_all_notifications_read()          to authenticated;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.remove_push_subscription(text)         to authenticated;
grant execute on function public.add_group_members(uuid, uuid[])        to authenticated;
grant execute on function public.create_invite(uuid)                    to authenticated;
grant execute on function public.redeem_invite(text)                    to authenticated;
grant execute on function public.nudge(uuid, uuid, numeric)              to authenticated;
grant execute on function public.run_due_recurring()                     to authenticated;
grant execute on function public.skip_bill(uuid)                         to authenticated;
grant execute on function public.run_due_settle_reminders()              to authenticated;
grant execute on function public.run_due_month_summary()                 to authenticated;
grant execute on function public.set_expense_deleted(uuid, boolean)      to authenticated;
grant execute on function public.purge_trash()                           to authenticated;
grant execute on function public.next_occurrence(date, text, int)        to authenticated;
grant execute on function public.create_expense(
  numeric, text, jsonb, uuid, uuid, text, text, text, date, text, jsonb, jsonb, uuid) to authenticated;
grant execute on function public.update_expense(
  uuid, numeric, text, jsonb, uuid, uuid, text, text, text, date, text, jsonb, jsonb) to authenticated;

-- Admin functions. Every one refuses a non-admin caller on its first line,
-- so granting them to `authenticated` is safe: what stops a normal user is
-- the check inside, not the grant.
grant execute on function sw.money(numeric)                                to authenticated;
grant execute on function sw.shift_month_words(text, int)                  to authenticated;
grant execute on function public.rename_category(text, text)               to authenticated;
grant execute on function public.undo_settlement(uuid)                     to authenticated;
grant execute on function public.respond_settlements(uuid[], boolean)      to authenticated;
grant execute on function public.sync_ledger(timestamptz)                  to authenticated;
grant execute on function sw.row_version(timestamptz)                      to authenticated;
grant execute on function sw.row_check(uuid, timestamptz)                  to authenticated;

grant execute on function public.admin_stats()                             to authenticated;
grant execute on function public.admin_users(text, int, int)               to authenticated;
grant execute on function public.admin_user_detail(uuid)                   to authenticated;
grant execute on function public.admin_set_profile(uuid, text, text, boolean) to authenticated;
grant execute on function public.admin_set_expense_deleted(uuid, boolean)  to authenticated;
grant execute on function public.admin_delete_group(uuid)                  to authenticated;
grant execute on function public.admin_set_timezone(text)                  to authenticated;
grant execute on function public.admin_set_setting(text, boolean)          to authenticated;
grant execute on function public.admin_allow_email(text, text)             to authenticated;
grant execute on function public.admin_disallow_email(text)                to authenticated;
grant execute on function public.admin_lists()                             to authenticated;
grant execute on function public.admin_errors(int)                         to authenticated;
grant execute on function public.admin_clear_errors()                      to authenticated;
grant execute on function public.admin_audit_log(int)                      to authenticated;
grant execute on function public.admin_log(text, text, uuid, jsonb)        to authenticated;

-- Server-only: the digest job calls this with the service key. Not granted
-- to authenticated — it reads anybody's ledger by id.
grant execute on function public.digest_snapshot(uuid, timestamptz)        to service_role;
grant execute on function public.admin_end_sessions(uuid)                  to service_role;

-- Helpers are called from policies, so authenticated needs execute on them.
grant execute on function sw.is_admin(uuid)               to authenticated;
grant execute on function sw.is_group_member(uuid, uuid)  to authenticated;
grant execute on function sw.is_group_owner(uuid, uuid)   to authenticated;
grant execute on function sw.are_friends(uuid, uuid)      to authenticated;
grant execute on function sw.group_peers(uuid)            to authenticated;
grant execute on function sw.has_split(uuid, uuid)        to authenticated;
grant execute on function sw.can_see_expense(uuid, uuid)  to authenticated;
grant execute on function sw.can_see_profile(uuid, uuid)  to authenticated;

-- ============================================================================
--  14. REALTIME
--  Lets the app receive a notification the moment it is written, instead of
--  polling. RLS still applies: a client only ever receives its own rows.
-- ============================================================================

do $$
begin
  alter publication supabase_realtime add table public.notifications;
exception
  when duplicate_object then null;   -- already added, which is fine
  when undefined_object then
    raise notice 'supabase_realtime publication not found — skipping';
end $$;
