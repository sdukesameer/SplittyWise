// ---------------------------------------------------------------------------
//  Help — Account → Help, or press ? anywhere outside a text field.
//
//  What the app does and where each thing lives, with a button that goes
//  straight to it, and a first-five-minutes list for somebody new. An admin
//  also sees Site setup: this deploy checked live — who may sign up, whether
//  the database jobs are scheduled, which receipt readers are configured and
//  whether phone notifications have their keys — with what to do about
//  anything missing.
// ---------------------------------------------------------------------------
(function () {
  const db = SW.db;
  const esc = SW.escapeHtml;

  // Where each button goes. A function rather than a route where the thing
  // is a sheet, not a screen.
  const GO = {
    friend:     function () { SW.navigate('friends'); if (SW.addFriendSheet) SW.addFriendSheet(); },
    group:      function () { SW.navigate('groups'); if (SW.openCreateGroup) SW.openCreateGroup(); },
    expense:    function () { if (SW.openExpenseSheet) SW.openExpenseSheet(); },
    account:    function () { SW.navigate('account'); },
    recurring:  function () { SW.navigate('recurring'); },
    categories: function () { SW.navigate('categories'); },
    insights:   function () { SW.navigate('insights'); },
    search:     function () { SW.navigate('search'); if (SW.focusSearch) SW.focusSearch(); },
    trash:      function () { SW.navigate('trash'); },
    admin:      function () { window.location.href = '/admin'; },
  };

  const FIRST = [
    ['friend', 'Add a friend by email', 'They need an account; an invite link signs them up and connects you.'],
    ['group', 'Make a group for the flat or the trip', 'Everyone in it sees its expenses and balances.'],
    ['expense', 'Add an expense', 'Description first, then the amount. Sums like 240+80*2 work.'],
    ['account', 'Turn on phone notifications', 'Account → Notifications. On iPhone, add the app to the home screen first.'],
    ['recurring', 'Set up anything monthly', 'Rent or wifi: tick Repeats when adding it, and it posts itself on the day.'],
  ];

  const TOPICS = [
    ['Splitting', 'expense',
      'Five ways: equally (untick anyone not in), exact amounts, percentages, shares, or ' +
      'equal plus adjustments. More than one person can have paid. A split you use often ' +
      'can be saved and picked again, and a group can open on its own usual split.'],
    ['Typing less', 'expense',
      'The description suggests what you have called things before, and picking one fills ' +
      'its last amount, icon and people if those are still empty. Anything entered twice ' +
      'becomes a one-tap template above the form. The mic lets you say it instead.'],
    ['Entered twice?', 'expense',
      'Adding the same amount on the same day with the same people asks "Already added?" ' +
      'first. Press Add it anyway if it really is a second one.'],
    ['Receipts', 'expense',
      'Scan in the form reads an order screenshot into lines; tick who had what and fees ' +
      'are shared by order size. Pasting the order text instead is exact and uploads nothing. ' +
      'The itemisation is kept, so it can be shared out again later.'],
    ['Repeating expenses', 'recurring',
      'Posted automatically at midnight on the day, even with nobody’s app open, and you ' +
      'get a notification each time. A month in the title moves with it: "Rent November" ' +
      'becomes "Rent December". Edit, pause or cancel them here.'],
    ['Settling up', 'account',
      'Settle up on a friend or group opens your UPI app with the amount filled in, and a ' +
      'part payment is fine. Add your own UPI ID in Account so others can pay you.'],
    ['Categories and budgets', 'categories',
      'Your own categories, each with an optional monthly cap.'],
    ['Charts and export', 'insights',
      'Spending by category and month, and a CSV of everything.'],
    ['Search', 'search', 'Every expense, by description, person, group or amount.'],
    ['Deleted something?', 'trash', 'Trash keeps it for thirty days.'],
    ['No signal', null,
      'Adding an expense offline keeps it on the phone, shown as waiting, and sends it ' +
      'when you are back online.'],
  ];

  function render() {
    const body = document.getElementById('help-body');
    if (!body) return;
    const admin = !!(SW.profile && SW.profile.is_admin);

    body.innerHTML =
      '<div class="card">' +
        '<div class="card-head">Your first five minutes</div>' +
        FIRST.map(function (s, i) {
          return '<button class="set-row" data-help-go="' + s[0] + '">' +
            '<span class="grow">' +
              '<span class="set-title">' + (i + 1) + '. ' + esc(s[1]) + '</span>' +
              '<span class="set-sub">' + esc(s[2]) + '</span>' +
            '</span>' +
            '<svg class="chev" width="18" height="18" aria-hidden="true"><use href="#ic-chev"/></svg>' +
          '</button>';
        }).join('') +
      '</div>' +

      '<div class="card">' +
        '<div class="card-head">How things work</div>' +
        TOPICS.map(function (t) {
          const inner =
            '<span class="grow">' +
              '<span class="set-title">' + esc(t[0]) + '</span>' +
              '<span class="set-sub">' + esc(t[2]) + '</span>' +
            '</span>';
          return t[1]
            ? '<button class="set-row" data-help-go="' + t[1] + '">' + inner +
              '<svg class="chev" width="18" height="18" aria-hidden="true"><use href="#ic-chev"/></svg>' +
              '</button>'
            : '<div class="set-row">' + inner + '</div>';
        }).join('') +
      '</div>' +

      (admin
        ? '<div class="card" id="help-setup">' +
            '<div class="card-head">Site setup <span class="hint">· admins only</span></div>' +
            '<div id="help-checks"><div class="set-row"><span class="grow">' +
              '<span class="set-sub">Checking this deploy…</span></span></div></div>' +
            '<button class="set-row" data-help-go="admin">' +
              '<span class="grow"><span class="set-title">Open the admin console</span></span>' +
              '<svg class="chev" width="18" height="18" aria-hidden="true"><use href="#ic-chev"/></svg>' +
            '</button>' +
          '</div>'
        : '');

    if (admin) siteChecks();
  }

  /* ---- site setup ---------------------------------------------------- */

  function getJson(url) {
    return fetch(url).then(function (r) { return r.ok ? r.json() : null; })
      .catch(function () { return null; });
  }

  // Each check: { name, ok, detail, fix }. ok === null means it could not be
  // asked, which is not the same as no.
  async function siteChecks() {
    const [statsRes, scan, push] = await Promise.all([
      db.rpc('admin_stats').then(function (r) { return r; }, function () { return { error: true }; }),
      getJson('/.netlify/functions/scan'),
      getJson('/.netlify/functions/notify-push'),
    ]);
    const stats = statsRes && !statsRes.error ? statsRes.data : null;
    const checks = [];

    if (stats) {
      checks.push({
        name: 'New accounts',
        ok: true,
        detail: stats.signups_enabled === false ? 'Closed — nobody new can sign up'
          : stats.invite_only ? 'Invite only' : 'Open to anyone',
      });
      checks.push({
        name: 'Settle-up reminders',
        ok: !!stats.reminders_scheduled,
        detail: stats.reminders_scheduled ? 'Scheduled, hourly' : 'Not scheduled',
        fix: 'Turn on pg_cron in Supabase, then run ./scripts/db apply (README 4.8).',
      });
      checks.push({
        name: 'Repeating expenses',
        ok: !!stats.recurring_scheduled,
        detail: stats.recurring_scheduled
          ? 'Posted every five minutes, at midnight ' + (stats.timezone || '') : 'Not scheduled — they only post when someone opens the app',
        fix: 'Turn on pg_cron in Supabase, then run ./scripts/db apply (README 4.8).',
      });
    } else {
      checks.push({ name: 'Database', ok: null, detail: 'admin_stats() did not answer',
        fix: 'Run ./scripts/db apply — the database may be older than the app.' });
    }

    if (scan) {
      const names = (scan.providers || []);
      checks.push({
        name: 'Receipt reading',
        ok: !!scan.ready,
        detail: names.length ? names.join(', ') : 'No reader configured',
        fix: 'Set GEMINI_API_KEY (free) or OCR_SPACE_API_KEY in Netlify, then redeploy (README 4.9).',
      });
    } else {
      checks.push({ name: 'Receipt reading', ok: null, detail: 'The scan function did not answer',
        fix: 'It runs on Netlify only — not on a local static server.' });
    }

    checks.push(push && push.publicKey
      ? { name: 'Phone notifications', ok: true, detail: 'Keys set' }
      : { name: 'Phone notifications', ok: push ? false : null,
          detail: push ? 'No VAPID keys' : 'The push function did not answer',
          fix: 'node scripts/vapid-keys.mjs, then set the keys in Netlify (README 4.11).' });

    const box = document.getElementById('help-checks');
    if (!box) return;
    box.innerHTML = checks.map(function (c) {
      const mark = c.ok === true ? '✓' : c.ok === false ? '✗' : '?';
      const colour = c.ok === true ? 'var(--owed)' : c.ok === false ? 'var(--owe)' : 'var(--muted)';
      return '<div class="set-row">' +
        '<span class="help-mark" style="color:' + colour + '" aria-hidden="true">' + mark + '</span>' +
        '<span class="grow">' +
          '<span class="set-title">' + esc(c.name) +
            '<span class="sr-only">: ' + (c.ok === true ? 'working' : c.ok === false ? 'needs fixing' : 'unknown') + '</span>' +
          '</span>' +
          '<span class="set-sub">' + esc(c.detail) +
            (c.ok !== true && c.fix ? '<br>' + esc(c.fix) : '') + '</span>' +
        '</span>' +
      '</div>';
    }).join('');
  }

  /* ---- wiring -------------------------------------------------------- */

  SW.viewHooks.help = render;

  document.getElementById('help-back').addEventListener('click', function () {
    SW.navigate('account');
  });
  document.getElementById('row-help').addEventListener('click', function () {
    SW.navigate('help');
  });

  document.getElementById('help-body').addEventListener('click', function (e) {
    const b = e.target.closest('[data-help-go]');
    if (!b) return;
    const go = GO[b.getAttribute('data-help-go')];
    if (go) go();
  });

  // ? opens Help — but never while typing, and never over an open sheet.
  document.addEventListener('keydown', function (e) {
    if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const scrim = document.getElementById('sheet-scrim');
    if (scrim && scrim.classList.contains('is-open')) return;
    if (!SW.user) return;
    e.preventDefault();
    SW.navigate('help');
  });
})();
