-- ============================================================================
--  SplittyWise — behavioural security tests
--
--    ./scripts/db attack
--
--  rls-audit.sql inspects the shape of the database: is RLS on, does a
--  policy exist, is a trigger present. This file instead *tries things* as
--  an ordinary signed-in user, and checks it is stopped.
--
--  It exists because the audit once reported PASS on an open hole. The
--  is_admin guard was in place and the audit could see it — but it compared
--  current_setting(name, true) to a string without coalesce, and NULL <> 'yes'
--  is NULL, which `if` treats as false. The trigger was inert. Nothing but
--  trying the attack would have found it.
--
--  `set local role authenticated` is essential and not decoration. Setting
--  request.jwt.claims alone gives auth.uid() a value but leaves the
--  connection as `postgres`, for whom RLS does not apply at all — so every
--  RLS test would pass or fail for reasons unrelated to the policies. Ids
--  are therefore collected *before* the switch, while the rows are visible.
--
--  Everything runs in one statement that raises at the end, so nothing is
--  committed however it finishes. Results come out in the error message,
--  because the Management API does not return notices.
-- ============================================================================

do $$
declare
  victim   uuid;
  attacker uuid;
  probe    uuid;
  waiting  uuid;     -- a payment by the attacker that the victim has not confirmed
  outside  uuid;     -- a group the attacker is not in
  is_adm   boolean;
  linked   boolean;  -- attacker and victim already share a friend, group or bill
  out      text := '';
  n        int;
  ok       boolean;
begin
  -- ---- gathered as postgres, before RLS starts applying -----------------
  select id into victim   from public.profiles order by created_at limit 1;
  select id into attacker from public.profiles where id <> victim
                          order by created_at limit 1;
  if victim is null then raise exception 'SKIP - no accounts to test with'; end if;
  if attacker is null then attacker := victim; end if;

  select g.id into outside from public.groups g
   where not exists (select 1 from public.group_members gm
                     where gm.group_id = g.id and gm.user_id = attacker)
   limit 1;
  is_adm := sw.is_admin(attacker);
  linked := sw.are_friends(attacker, victim)
         or exists (select 1 from sw.group_peers(attacker) p where p = victim)
         or exists (select 1 from public.expenses e
                     where e.group_id is null
                       and sw.can_see_expense(e.id, attacker)
                       and (e.payer_id = victim or sw.has_split(e.id, victim)));

  -- An audit row to look for later, so "cannot read the audit trail" is not
  -- passing merely because the table happens to be empty.
  insert into public.admin_audit (actor_id, actor_email, action)
  values (victim, 'probe@example.com', 'probe') returning id into probe;

  if attacker <> victim then
    insert into public.settlements (from_user, to_user, amount, created_by)
    values (attacker, victim, 1, attacker) returning id into waiting;
  end if;

  -- And a digest claim, so "cannot read notification_log" is not passing
  -- merely because no digest has gone out yet.
  insert into public.notification_log (user_id, kind, period)
  values (victim, 'weekly_push', 'attack-probe') on conflict do nothing;

  perform set_config('request.jwt.claims',
    json_build_object('sub', attacker::text, 'role', 'authenticated')::text, true);
  set local role authenticated;

  out := out || 'running as ' || current_user || ', auth.uid() = ' ||
                coalesce(auth.uid()::text, 'null') || E'\n\n';

  -- ---- 1. granting yourself admin ---------------------------------------
  begin
    update public.profiles set is_admin = true where id = attacker;
    select (public.my_profile()->>'is_admin')::boolean into ok;
    out := out || format('FAIL - self-granting admin went through (is_admin=%s)', ok) || E'\n';
  exception when others then
    out := out || 'PASS - self-granting admin is refused (' || SQLSTATE || ')' || E'\n';
  end;

  -- ---- 2. writing the ban list ------------------------------------------
  begin
    insert into public.banned_emails (email) values ('attacker-probe@example.com');
    out := out || 'FAIL - a normal user can add to the ban list' || E'\n';
  exception when others then
    out := out || 'PASS - the ban list is not client-writable (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    delete from public.banned_emails;
    get diagnostics n = row_count;
    out := out || format('%s - the ban list cannot be emptied (%s rows deleted)',
      case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';
  exception when others then
    out := out || 'PASS - the ban list cannot be emptied (' || SQLSTATE || ')' || E'\n';
  end;

  -- ---- 3. re-opening signups --------------------------------------------
  begin
    update public.app_settings set value = '{"enabled": true}'::jsonb
     where key = 'signups_enabled';
    get diagnostics n = row_count;
    out := out || format('%s - app_settings is not client-writable (%s rows)',
      case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';
  exception when others then
    out := out || 'PASS - app_settings is not client-writable (' || SQLSTATE || ')' || E'\n';
  end;

  -- ---- 4. calling the admin API as a normal user ------------------------
  begin
    perform public.admin_stats();
    out := out || 'FAIL - admin_stats() ran for a non-admin' || E'\n';
  exception when others then
    out := out || 'PASS - admin_stats() refuses a non-admin' || E'\n';
  end;

  begin
    perform public.admin_users(null, 10, 0);
    out := out || 'FAIL - admin_users() ran for a non-admin' || E'\n';
  exception when others then
    out := out || 'PASS - admin_users() refuses a non-admin' || E'\n';
  end;

  begin
    perform public.admin_set_setting('signups_enabled', true);
    out := out || 'FAIL - admin_set_setting() ran for a non-admin' || E'\n';
  exception when others then
    out := out || 'PASS - admin_set_setting() refuses a non-admin' || E'\n';
  end;

  begin
    perform public.admin_user_detail(victim);
    out := out || 'FAIL - admin_user_detail() exposed somebody to a non-admin' || E'\n';
  exception when others then
    out := out || 'PASS - admin_user_detail() refuses a non-admin' || E'\n';
  end;

  begin
    perform public.admin_set_profile(victim, 'Renamed', null, true);
    out := out || 'FAIL - admin_set_profile() ran for a non-admin' || E'\n';
  exception when others then
    out := out || 'PASS - admin_set_profile() refuses a non-admin' || E'\n';
  end;

  -- ---- 5. reading the audit trail ---------------------------------------
  select count(*) into n from public.admin_audit where id = probe;
  out := out || format('%s - the admin audit trail is unreadable (%s of 1 planted rows seen)',
    case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';

  -- ---- 6. forging a notification for somebody else ----------------------
  begin
    insert into public.notifications (user_id, actor_id, type, title, body)
    values (victim, attacker, 'nudge', 'Pay me', 'now');
    out := out || 'FAIL - a client can forge a notification' || E'\n';
  exception when others then
    out := out || 'PASS - notifications cannot be forged (' || SQLSTATE || ')' || E'\n';
  end;

  -- ---- 7. blaming somebody else for a crash -----------------------------
  if attacker <> victim then
    begin
      insert into public.error_reports (user_id, message) values (victim, 'not mine');
      out := out || 'FAIL - an error can be filed against another account' || E'\n';
    exception when others then
      out := out || 'PASS - an error report cannot name somebody else (' || SQLSTATE || ')' || E'\n';
    end;
  end if;

  -- ---- 8. reading a stranger's ledger -----------------------------------
  --
  -- Being in the group is a legitimate way to see an expense you are not
  -- splitting — you need the group's whole ledger to make sense of its
  -- balance. The first version of this test ignored that and reported a
  -- leak for an expense in the attacker's own group, which is not one.
  --
  -- What must never be visible is an expense with no connection at all: not
  -- on the split, not created by them, and not in a group they belong to.
  select count(*) into n from public.expenses e
   where not exists (select 1 from public.expense_splits s
                     where s.expense_id = e.id and s.user_id = attacker)
     and e.created_by <> attacker
     and not exists (select 1 from public.group_members gm
                     where gm.group_id = e.group_id and gm.user_id = attacker);
  out := out || format('%s - an expense with no connection to you is invisible (%s visible)',
    case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';

  -- And the same for the split rows, which carry who owes what.
  select count(*) into n from public.expense_splits s
   where s.user_id <> attacker
     and not exists (select 1 from public.expense_splits mine
                     where mine.expense_id = s.expense_id and mine.user_id = attacker)
     and not exists (select 1 from public.expenses e
                     join public.group_members gm on gm.group_id = e.group_id
                     where e.id = s.expense_id and gm.user_id = attacker);
  out := out || format('%s - so are its split rows (%s visible)',
    case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';

  -- A profile you share nothing with must stay private, or the app is an
  -- email-address directory.
  select count(*) into n from public.profiles pr
   where pr.id <> attacker
     and not sw.are_friends(attacker, pr.id)
     and not exists (select 1 from public.group_members a
                     join public.group_members b on b.group_id = a.group_id
                     where a.user_id = attacker and b.user_id = pr.id);
  out := out || format('%s - a stranger''s profile is invisible (%s visible)',
    case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';

  -- ---- 8b. a user cannot raise reminders for everybody -----------------
  --
  -- run_due_settle_reminders() is granted and scoped to the caller. The
  -- everybody version is what pg_cron calls, and reaching it from a session
  -- would let anyone write into every other member's feed.
  begin
    perform public.cron_settle_reminders();
    out := out || 'FAIL - a signed-in user could run the cron reminder job' || E'\n';
  exception when others then
    out := out || 'PASS - the cron reminder job is out of a user''s reach' || E'\n';
  end;

  begin
    perform sw.raise_settle_reminders(null);
    out := out || 'FAIL - a user could raise reminders for everybody' || E'\n';
  exception when others then
    out := out || 'PASS - raising reminders for everybody is out of reach' || E'\n';
  end;

  -- Same two doors on the month summary. cron_month_summaries() writes a
  -- notification into every account in the database; sw.raise_month_summaries
  -- (null) does the same without the clock check.
  begin
    perform public.cron_month_summaries();
    out := out || 'FAIL - a signed-in user could run the monthly summary job' || E'\n';
  exception when others then
    out := out || 'PASS - the monthly summary job is out of a user''s reach' || E'\n';
  end;

  begin
    perform sw.raise_month_summaries(null);
    out := out || 'FAIL - a user could post a summary into everybody''s feed' || E'\n';
  exception when others then
    out := out || 'PASS - summarising for everybody is out of reach' || E'\n';
  end;

  -- And on repeating expenses. cron_recurring() posts every account's due
  -- rules as their owners; sw.post_due_recurring(null) is the same without a
  -- wrapper. A user reaching either could post into other people's ledgers.
  begin
    perform public.cron_recurring();
    out := out || 'FAIL - a signed-in user could run the repeating-expense job' || E'\n';
  exception when others then
    out := out || 'PASS - the repeating-expense job is out of a user''s reach' || E'\n';
  end;

  begin
    perform sw.post_due_recurring(null);
    out := out || 'FAIL - a user could post everybody''s repeating expenses' || E'\n';
  exception when others then
    out := out || 'PASS - posting everybody''s repeating expenses is out of reach' || E'\n';
  end;

  begin
    perform sw.remind_bills(null);
    out := out || 'FAIL - a user could remind everybody about their bills' || E'\n';
  exception when others then
    out := out || 'PASS - reminding everybody about bills is out of reach' || E'\n';
  end;

  begin
    insert into public.pending_bills (description, splits, due_on, ask, created_by)
    values ('attack', '[]', current_date, array[attacker], attacker);
    out := out || 'FAIL - a user wrote a waiting bill directly' || E'\n';
  exception when others then
    out := out || 'PASS - a waiting bill cannot be written directly' || E'\n';
  end;

  begin
    insert into public.recurring_expenses
      (payer_id, description, splits, cadence, next_run, created_by, ask)
    values (attacker, 'attack', '[]', 'monthly', current_date, attacker,
            array['00000000-0000-0000-0000-000000000000'::uuid]);
    out := out || 'FAIL - a stranger could be reminded every day' || E'\n';
  exception when others then
    out := out || format('%s - only friends or group members can be reminded',
      case when SQLERRM like '%remind yourself or a friend%' then 'PASS' else 'FAIL' end) || E'\n';
  end;

  begin
    perform sw.user_net('00000000-0000-0000-0000-000000000000'::uuid);
    out := out || 'FAIL - a user could read anybody''s overall position' || E'\n';
  exception when others then
    out := out || 'PASS - reading another account''s position is out of reach' || E'\n';
  end;

  begin
    perform public.admin_set_timezone('UTC');
    out := out || 'FAIL - a non-admin changed the reminder timezone' || E'\n';
  exception when others then
    out := out || 'PASS - only an admin can change the reminder timezone' || E'\n';
  end;

  -- ---- 8c. reaching a stranger by id ------------------------------------
  --
  -- Every one of these used to work, because the table policies checked
  -- only "is it your row?" while the RPCs checked "do you know them?". A
  -- user id or a group id was all it took, and the storage buckets gave
  -- both out to anybody who listed them.
  begin
    insert into public.friendships (user_a, user_b, created_by)
    values (least(attacker, victim), greatest(attacker, victim), attacker);
    out := out || 'FAIL - a direct insert made somebody your friend' || E'\n';
  exception when others then
    out := out || 'PASS - friendships are made only through the RPCs (' || SQLSTATE || ')' || E'\n';
  end;

  if outside is not null then
    begin
      insert into public.group_members (group_id, user_id) values (outside, attacker);
      out := out || 'FAIL - a direct insert joined a stranger''s group' || E'\n';
    exception when others then
      out := out || 'PASS - you cannot add yourself to a stranger''s group (' || SQLSTATE || ')' || E'\n';
    end;

    begin
      insert into public.invites (token, created_by, group_id)
      values ('attack-' || gen_random_uuid(), attacker, outside);
      out := out || 'FAIL - you can mint an invite to a group you are not in' || E'\n';
    exception when others then
      out := out || 'PASS - invites are minted only by create_invite (' || SQLSTATE || ')' || E'\n';
    end;
  end if;

  begin
    update public.groups set created_by = attacker where id = attacker;
    out := out || 'FAIL - a member can make themselves the owner of a group' || E'\n';
  exception when others then
    out := out || 'PASS - a group''s owner cannot be rewritten (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    update public.profiles set email = 'attack-squat@example.com' where id = attacker;
    out := out || 'FAIL - you can point your profile at somebody else''s address' || E'\n';
  exception when others then
    out := out || 'PASS - profiles.email is not client-writable (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    insert into public.expenses (payer_id, amount, description, created_by)
    values (attacker, 1, 'attack probe', attacker);
    out := out || 'FAIL - an expense can be written around create_expense' || E'\n';
  exception when others then
    out := out || 'PASS - expenses are written only by create_expense (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    insert into public.expense_splits (expense_id, user_id, amount)
    values (gen_random_uuid(), victim, 1);
    out := out || 'FAIL - a split can be written around create_expense' || E'\n';
  exception when others then
    out := out || 'PASS - splits are written only by the expense RPCs (' || SQLSTATE || ')' || E'\n';
  end;

  if not linked and attacker <> victim then
    begin
      insert into public.settlements (from_user, to_user, amount, created_by)
      values (attacker, victim, 1, attacker);
      out := out || 'FAIL - you can record a payment with a stranger' || E'\n';
    exception when others then
      out := out || 'PASS - a payment needs somebody you split with (' || SQLSTATE || ')' || E'\n';
    end;
  end if;

  begin
    update public.settlements set confirmed_at = now();
    get diagnostics n = row_count;
    out := out || format('%s - a payment cannot be confirmed by writing the table (%s rows)',
      case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';
  exception when others then
    out := out || 'PASS - a payment cannot be confirmed by writing the table (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    delete from public.settlements;
    get diagnostics n = row_count;
    out := out || format('%s - a payment cannot be deleted in silence (%s rows)',
      case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';
  exception when others then
    out := out || 'PASS - a payment cannot be deleted in silence (' || SQLSTATE || ')' || E'\n';
  end;

  if waiting is not null then
    begin
      perform public.respond_settlements(array[waiting], true);
      out := out || 'FAIL - you can confirm your own payment for the receiver' || E'\n';
    exception when others then
      out := out || 'PASS - only the receiver can confirm a payment (' || SQLSTATE || ')' || E'\n';
    end;
  end if;

  begin
    select count(*) into n
      from jsonb_array_elements(public.sync_ledger(null) -> 'expenses') x
     where not sw.can_see_expense((x ->> 'id')::uuid, attacker);
    out := out || format('%s - sync_ledger() sends only expenses you can see (%s extra)',
      case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';
  end;

  -- Listing the picture buckets used to name every user (avatars live under
  -- uid/) and every group with a cover (covers are uid/<group id>-…).
  if not is_adm then
    select count(*) into n from storage.objects o
     where o.bucket_id in ('avatars', 'covers')
       and split_part(o.name, '/', 1) <> attacker::text
       and not exists (select 1 from public.profiles p where p.avatar_path = o.name)
       and not exists (select 1 from public.groups g where g.cover_path = o.name);
    out := out || format('%s - a stranger''s pictures cannot be listed (%s visible)',
      case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';
  end if;

  -- ---- 8d. digests are the server's business ----------------------------
  --
  -- notification_log is the claim that stops a digest going out twice, and
  -- digest_snapshot() reads anybody's ledger by id. Neither is a client's:
  -- reading the log tells you when somebody was mailed, writing it would
  -- pre-claim (and so suppress) their digest, and the snapshot is their
  -- whole balance sheet.
  begin
    select count(*) into n from public.notification_log;
    out := out || format('FAIL - notification_log is readable by a client (%s rows)', n) || E'\n';
  exception when others then
    out := out || 'PASS - notification_log is not client-readable (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    insert into public.notification_log (user_id, kind, period)
    values (victim, 'digest_daily', 'attack-' || gen_random_uuid());
    out := out || 'FAIL - a client can suppress somebody''s digest by claiming it' || E'\n';
  exception when others then
    out := out || 'PASS - nobody can claim another person''s digest (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    insert into public.notification_log (user_id, kind, period)
    values (attacker, 'digest_daily', 'attack-' || gen_random_uuid());
    out := out || 'FAIL - a client can write its own digest claims' || E'\n';
  exception when others then
    out := out || 'PASS - nor even their own (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    delete from public.notification_log;
    get diagnostics n = row_count;
    out := out || format('%s - notification_log cannot be emptied (%s rows deleted)',
      case when n = 0 then 'PASS' else 'FAIL' end, n) || E'\n';
  exception when others then
    out := out || 'PASS - notification_log cannot be emptied (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    perform public.digest_snapshot(victim, now() - interval '7 days');
    out := out || 'FAIL - a client can read somebody''s balances through digest_snapshot()' || E'\n';
  exception when others then
    out := out || 'PASS - digest_snapshot() refuses a signed-in user (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    perform public.digest_snapshot(attacker, now() - interval '7 days');
    out := out || 'FAIL - digest_snapshot() runs for a client asking about themselves' || E'\n';
  exception when others then
    out := out || 'PASS - even for their own account (' || SQLSTATE || ')' || E'\n';
  end;

  set local role anon;
  begin
    perform public.digest_snapshot(victim, now() - interval '7 days');
    out := out || 'FAIL - an anonymous caller can run digest_snapshot()' || E'\n';
  exception when others then
    out := out || 'PASS - digest_snapshot() refuses an anonymous caller (' || SQLSTATE || ')' || E'\n';
  end;
  begin
    select count(*) into n from public.notification_log;
    out := out || format('FAIL - notification_log is readable anonymously (%s rows)', n) || E'\n';
  exception when others then
    out := out || 'PASS - nor can an anonymous caller read notification_log (' || SQLSTATE || ')' || E'\n';
  end;
  set local role authenticated;

  -- Choosing a cadence is the client's, through the ordinary profile
  -- update — and the old email_notify switch must follow it, both ways.
  begin
    update public.profiles set email_cadence = 'weekly', email_hour = 20
     where id = attacker;
    select (public.my_profile()->>'email_notify')::boolean into ok;
    out := out || format('%s - you can choose a weekly digest at 20:00 (email_notify=%s)',
      case when ok then 'PASS' else 'FAIL' end, ok) || E'\n';

    update public.profiles set email_notify = false where id = attacker;
    out := out || format('%s - an old client switching email off sets the cadence to off (%s)',
      case when (public.my_profile()->>'email_cadence') = 'off'
           then 'PASS' else 'FAIL' end,
      (public.my_profile()->>'email_cadence')) || E'\n';

    update public.profiles set email_notify = true where id = attacker;
    out := out || format('%s - and switching it on means instant (%s)',
      case when (public.my_profile()->>'email_cadence') = 'instant'
           then 'PASS' else 'FAIL' end,
      (public.my_profile()->>'email_cadence')) || E'\n';
  exception when others then
    out := out || 'FAIL - a user cannot set their own email cadence: ' || SQLERRM || E'\n';
  end;

  begin
    update public.profiles set email_cadence = 'hourly' where id = attacker;
    out := out || 'FAIL - an unknown email cadence was accepted' || E'\n';
  exception when others then
    out := out || 'PASS - only the five cadences are accepted (' || SQLSTATE || ')' || E'\n';
  end;

  begin
    update public.profiles set email_hour = 24 where id = attacker;
    out := out || 'FAIL - an email hour of 24 was accepted' || E'\n';
  exception when others then
    out := out || 'PASS - the email hour must be 0-23 (' || SQLSTATE || ')' || E'\n';
  end;

  -- ---- 8b. a friend's settings, and fishing for addresses ---------------
  begin
    select count(notify_prefs) into n from public.profiles;
    out := out || format('FAIL - notification settings are readable (%s rows)', n) || E'\n';
  exception when insufficient_privilege then
    out := out || 'PASS - nobody''s notification settings are readable' || E'\n';
  end;
  begin
    select count(*) into n from public.profiles where is_admin;
    out := out || format('FAIL - who the admins are is readable (%s found)', n) || E'\n';
  exception when insufficient_privilege then
    out := out || 'PASS - who the admins are is not readable' || E'\n';
  end;
  select count(*) into n from (select id, full_name, email, avatar_emoji, avatar_path, upi_id
                                 from public.profiles where id = attacker) mine;
  out := out || format('%s - the columns the screens need still are',
    case when n = 1 then 'PASS' else 'FAIL' end) || E'\n';
  out := out || format('%s - my_profile() returns only your own row',
    case when public.my_profile()->>'id' = attacker::text then 'PASS' else 'FAIL' end) || E'\n';

  begin
    set local transaction_read_only = on;
    perform public.add_friend_by_email('attack-nobody@example.com');
    out := out || 'FAIL - a lookup that cannot be counted was answered' || E'\n';
  exception when others then
    out := out || format('%s - a lookup that cannot be counted is not answered (%s)',
      case when SQLERRM like '%POST%' then 'PASS' else 'FAIL' end, SQLERRM) || E'\n';
  end;
  begin
    for i in 1..20 loop
      perform public.add_friend_by_email('attack-nobody-' || i || '@example.com');
    end loop;
    begin
      perform public.add_friend_by_email('attack-nobody-21@example.com');
      out := out || 'FAIL - unknown addresses can be tried without limit' || E'\n';
    exception when check_violation then
      out := out || 'PASS - the 21st unknown address in an hour is refused' || E'\n';
    end;
  exception when others then
    out := out || 'FAIL - twenty mistyped addresses should be allowed: ' || SQLERRM || E'\n';
  end;
  begin
    delete from public.email_lookups where user_id = attacker;
    out := out || 'FAIL - you can clear your own count of failed lookups' || E'\n';
  exception when insufficient_privilege then
    out := out || 'PASS - nor can you clear that count' || E'\n';
  end;

  -- ---- 9. the legitimate paths must still work --------------------------
  begin
    update public.profiles set full_name = 'Still Editable' where id = attacker;
    get diagnostics n = row_count;
    out := out || format('%s - your own name is still editable (%s rows)',
      case when n = 1 then 'PASS' else 'FAIL' end, n) || E'\n';
  exception when others then
    out := out || 'FAIL - the admin guard is too broad: ' || SQLERRM || E'\n';
  end;

  reset role;

  perform set_config('splittywise.granting_admin', 'yes', true);
  begin
    update public.profiles set is_admin = true where id = victim;
    select is_admin into ok from public.profiles where id = victim;
    out := out || format('%s - the admin path can still set the flag (is_admin=%s)',
      case when ok then 'PASS' else 'FAIL' end, ok) || E'\n';
  exception when others then
    out := out || 'FAIL - admin_set_profile could never grant admin: ' || SQLERRM || E'\n';
  end;

  -- ---- 10. a courtesy notification must never fail a signup -------------
  --
  -- handle_new_user() runs inside the transaction that creates the user, so
  -- anything raising in it takes the signup down. That is how a mail
  -- misconfiguration once became "500, account not created", and telling
  -- every admin about a new account put another insert on that same path.
  --
  -- It is about the notification, not the gate, so it opens the gate for
  -- itself whatever Access says. Rolled back with everything else; without
  -- it, closing new accounts made this probe fail for the wrong reason.
  reset role;
  update public.app_settings set value = '{"enabled": true}'::jsonb
   where key = 'signups_enabled';
  update public.app_settings set value = '{"enabled": false}'::jsonb
   where key = 'invite_only';
  declare
    probe_id uuid := gen_random_uuid();
  begin
    alter table public.notifications
      add constraint probe_break_notifications
      check (type <> 'account_created') not valid;

    begin
      insert into auth.users (id, instance_id, aud, role, email,
                              encrypted_password, email_confirmed_at,
                              raw_user_meta_data, created_at, updated_at)
      values (probe_id, '00000000-0000-0000-0000-000000000000', 'authenticated',
              'authenticated', 'attack-signup-probe@example.com', 'x', now(),
              '{"full_name":"Attack Probe"}'::jsonb, now(), now());
      out := out || 'PASS - a signup survives a notification that cannot be written' || E'\n';
    exception when others then
      out := out || format('FAIL - a failed notification took the signup down: %s',
        SQLERRM) || E'\n';
    end;

    select count(*) into n from public.profiles where id = probe_id;
    out := out || format('%s - and the person still gets a profile (%s)',
      case when n = 1 then 'PASS' else 'FAIL' end, n) || E'\n';

    alter table public.notifications drop constraint probe_break_notifications;
  end;

  -- ---- 11. a refused signup tells nobody --------------------------------
  --
  -- Admins hear when an account is *created*. A signup that is turned away —
  -- banned address, signups closed, invite-only — creates nothing, so there
  -- is nothing to announce, and announcing it would turn the notification
  -- into an alert about people who never got in.
  declare
    watcher  uuid;
    before_n int;
    after_n  int;
    pid      uuid;
  begin
    select id into watcher from public.profiles where is_admin limit 1;
    if watcher is null then
      out := out || 'SKIP - no admin to watch' || E'\n';
    else
      select count(*) into before_n from public.notifications
       where type = 'account_created' and user_id = watcher;

      insert into public.banned_emails (email) values ('attack-blocked@example.com');
      begin
        insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                                email_confirmed_at, raw_user_meta_data, created_at, updated_at)
        values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000',
                'authenticated', 'authenticated', 'attack-blocked@example.com', 'x',
                now(), '{}'::jsonb, now(), now());
        out := out || 'FAIL - a banned address created an account' || E'\n';
      exception when others then
        out := out || 'PASS - a banned address creates no account' || E'\n';
      end;

      update public.app_settings set value = '{"enabled": false}'::jsonb
       where key = 'signups_enabled';
      begin
        insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                                email_confirmed_at, raw_user_meta_data, created_at, updated_at)
        values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000',
                'authenticated', 'authenticated', 'attack-closed@example.com', 'x',
                now(), '{}'::jsonb, now(), now());
        out := out || 'FAIL - an account was created while signups were closed' || E'\n';
      exception when others then
        out := out || 'PASS - no account is created while signups are closed' || E'\n';
      end;

      select count(*) into after_n from public.notifications
       where type = 'account_created' and user_id = watcher;
      out := out || format('%s - and a refused signup notifies nobody (%s then %s)',
        case when after_n = before_n then 'PASS' else 'FAIL' end,
        before_n, after_n) || E'\n';

      update public.app_settings set value = '{"enabled": true}'::jsonb
       where key = 'signups_enabled';

      -- Deliberately NOT an example.com address. Reserved test domains no
      -- longer announce themselves, so using one here would have this check
      -- pass for the wrong reason — it would be measuring the suppression.
      pid := gen_random_uuid();
      insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                              email_confirmed_at, raw_user_meta_data, created_at, updated_at)
      values (pid, '00000000-0000-0000-0000-000000000000', 'authenticated',
              'authenticated', 'attack-welcome@sw-attack-suite.co', 'x', now(),
              '{"full_name":"Attack Welcome"}'::jsonb, now(), now());
      select count(*) into after_n from public.notifications
       where type = 'account_created' and user_id = watcher and actor_id = pid;
      out := out || format('%s - while one that IS created reaches every admin (%s)',
        case when after_n = 1 then 'PASS' else 'FAIL' end, after_n) || E'\n';

      -- And the other way round: a throwaway account on a domain RFC 2606
      -- reserves is still created, but wakes nobody. ./scripts/db e2e signs
      -- one up on every run, and each one used to reach every admin's phone.
      pid := gen_random_uuid();
      insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                              email_confirmed_at, raw_user_meta_data, created_at, updated_at)
      values (pid, '00000000-0000-0000-0000-000000000000', 'authenticated',
              'authenticated', 'attack-fixture@example.com', 'x', now(),
              '{"full_name":"Attack Fixture"}'::jsonb, now(), now());
      select count(*) into after_n from public.notifications
       where type = 'account_created' and actor_id = pid;
      out := out || format('%s - but a reserved test address wakes nobody (%s)',
        case when after_n = 0 then 'PASS' else 'FAIL' end, after_n) || E'\n';

      out := out || format('%s - and it still gets an account and a profile (%s)',
        case when exists (select 1 from public.profiles where id = pid)
             then 'PASS' else 'FAIL' end,
        (select count(*) from public.profiles where id = pid)) || E'\n';
    end if;
  end;

  -- ---- 12. an e2e pass opens the door for a test address only ---------
  --
  -- ./scripts/db e2e has to run while Access has new accounts closed, so it
  -- gives each of its throwaway accounts a pass (test_signup_passes). A pass
  -- must never work for a real address, after it expires, or past the ban
  -- list, and no client may write one. Each refusal must be the gate's own
  -- message, so that an unrelated error cannot pass for a refusal.
  declare
    pid   uuid := gen_random_uuid();
    probe record;
  begin
    insert into public.app_settings (key, value)
      values ('signups_enabled', '{"enabled": false}'::jsonb)
      on conflict (key) do update set value = excluded.value;
    insert into public.app_settings (key, value)
      values ('invite_only', '{"enabled": true}'::jsonb)
      on conflict (key) do update set value = excluded.value;

    insert into public.test_signup_passes (email) values
      ('attack-pass@example.com'), ('attack-pass@sw-attack-suite.co'),
      ('attack-pass-banned@example.com');
    insert into public.test_signup_passes (email, expires_at) values
      ('attack-pass-expired@example.com', now() - interval '1 minute');
    insert into public.banned_emails (email) values ('attack-pass-banned@example.com');

    begin
      insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                              email_confirmed_at, raw_user_meta_data, created_at, updated_at)
      values (pid, '00000000-0000-0000-0000-000000000000', 'authenticated',
              'authenticated', 'attack-pass@example.com', 'x', now(),
              '{"full_name":"Attack Pass"}'::jsonb, now(), now());
      out := out || format('%s - an e2e pass lets a test address in while signups are closed (%s)',
        case when exists (select 1 from public.profiles where id = pid)
             then 'PASS' else 'FAIL' end,
        (select count(*) from public.profiles where id = pid)) || E'\n';
    exception when others then
      out := out || format('FAIL - an e2e pass did not let a test address in: %s',
        SQLERRM) || E'\n';
    end;

    for probe in
      select * from (values
        ('attack-pass@sw-attack-suite.co',  'New accounts are closed.',
         'a pass does nothing for a real address'),
        ('attack-nopass@example.com',       'New accounts are closed.',
         'a test address without a pass is still refused'),
        ('attack-pass-expired@example.com', 'New accounts are closed.',
         'an expired pass is refused'),
        ('attack-pass-banned@example.com',  'This email address is blocked.',
         'a pass does not get past the ban list')
      ) v(email, why, label)
    loop
      begin
        insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                                email_confirmed_at, raw_user_meta_data, created_at, updated_at)
        values (gen_random_uuid(), '00000000-0000-0000-0000-000000000000',
                'authenticated', 'authenticated', probe.email, 'x',
                now(), '{}'::jsonb, now(), now());
        out := out || 'FAIL - ' || probe.label || ' (it got in)' || E'\n';
      exception when others then
        out := out || format('%s - %s', case when SQLERRM = probe.why then 'PASS' else 'FAIL' end,
          probe.label || case when SQLERRM = probe.why then '' else ' (wrong reason: ' || SQLERRM || ')' end)
          || E'\n';
      end;
    end loop;

    set local role authenticated;
    begin
      insert into public.test_signup_passes (email) values ('attack-self@example.com');
      out := out || 'FAIL - a signed-in user wrote themselves an e2e pass' || E'\n';
    exception when others then
      out := out || 'PASS - a signed-in user cannot write an e2e pass (' || SQLSTATE || ')' || E'\n';
    end;
    set local role anon;
    begin
      insert into public.test_signup_passes (email) values ('attack-anon@example.com');
      out := out || 'FAIL - an anonymous caller wrote an e2e pass' || E'\n';
    exception when others then
      out := out || 'PASS - nor can an anonymous caller (' || SQLSTATE || ')' || E'\n';
    end;
    reset role;
  end;

  -- The CLI cuts an error message off at about 1,200 characters, and the
  -- PASS lines alone are well past that: the cut fell in the middle of them
  -- and scripts/parse-raise.py could read nothing. So only the number of
  -- passes is raised, with every line that is not a PASS in full.
  raise exception E'\nPASSED %\n%',
    (select count(*) from regexp_split_to_table(out, E'\n') l where l like 'PASS%'),
    coalesce((select string_agg(l, E'\n') from regexp_split_to_table(out, E'\n') l
               where l <> '' and l not like 'PASS%'), '');
end $$;
