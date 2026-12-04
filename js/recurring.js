// ---------------------------------------------------------------------------
//  Repeating expenses — the rules, and changing, pausing or stopping them
//
//  pg_cron posts the rules at local midnight on their day (cron_recurring),
//  and the app's launch catches anything a project without cron has left
//  due, so this page is for seeing and changing them, not for triggering
//  them. The one exception: a rule moved to today is posted straight away.
//
//  A rule whose last attempt failed carries the reason in last_error, shown
//  on its row until the next success or the next edit clears it.
//
//  Only whoever set a rule up can change it (RLS says so). Anyone else in
//  the group sees it, and who set it up, but no controls that would fail.
// ---------------------------------------------------------------------------

window.SW = window.SW || {};

(function () {
  if (!SW.isConfigured) return;

  const db = SW.db;
  const esc = SW.escapeHtml;
  let rules = [];

  async function load() {
    const { data, error } = await db
      .from('recurring_expenses')
      .select('id, group_id, payer_id, amount, description, emoji, cadence, ' +
              'day_of_month, next_run, last_run, runs, active, splits, payers, ' +
              'split_mode, created_by, last_error')
      .order('next_run', { ascending: true });

    if (error) {
      SW.toast('Could not load repeating expenses: ' + error.message, 'error');
      return [];
    }
    return data || [];
  }

  function render(list) {
    const host = document.getElementById('rec-list');
    const empty = document.getElementById('rec-empty');

    if (!list.length) {
      host.innerHTML = '';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    const me = SW.ledger ? SW.ledger.me : null;

    host.innerHTML = list.map(function (r) {
      const group = r.group_id && SW.ledger ? SW.ledger.groups[r.group_id] : null;
      const people = (r.splits || []).length;
      const payer = r.payer_id === me ? 'You pay' : SW.person(r.payer_id).full_name + ' pays';
      const mine = r.created_by === me;

      const when = r.active
        ? 'Next on ' + SW.formatDate(r.next_run)
        : 'Paused';

      // If the title names a month, it moves with each posting — worth
      // saying, because otherwise next month's title looks like a mistake.
      // Detected by asking whether shifting it would change anything, so
      // there is no separate list of month names to drift out of step.
      const rolls = SW.shiftMonthWords(r.description, 1) !== r.description;

      // A rule naming somebody it may no longer split with stops every rule
      // of its owner posting, so it says so where its owner will see it.
      const issue = !mine ? ''
        : issueFor(r.group_id, idsOf(r.splits), payerIdsOf(r), true) ||
          (r.last_error ? 'The last try failed: ' + r.last_error + '. Tap it to fix.' : '');

      const face =
        '<span class="ledger-emoji">' + esc(r.emoji || '🔁') + '</span>' +
        '<span class="rec-main">' +
          '<span class="rec-title">' + esc(r.description) + '</span>' +
          '<span class="rec-sub">' + esc(SW.repeatLabel(r.cadence, r.day_of_month)) +
            ' · ' + esc(when) +
            ' · ' + esc(payer) +
            (rolls ? ' · the month moves each time' : '') +
            (group ? ' · ' + esc(group.name) : '') +
            ' · ' + people + (people === 1 ? ' person' : ' people') +
            (mine ? '' : ' · set up by ' + esc(SW.person(r.created_by).full_name)) +
          '</span>' +
          (issue ? '<span class="rec-warn">' + esc(issue) + '</span>' : '') +
        '</span>' +
        '<span class="rec-amt">' + SW.money(SW.toPaise(r.amount)) + '</span>';

      if (!mine) {
        return '<div class="rec-row' + (r.active ? '' : ' is-paused') + '">' +
          '<span class="rec-open">' + face + '</span></div>';
      }

      return '<div class="rec-row' + (r.active ? '' : ' is-paused') + '">' +
        '<button type="button" class="rec-open" data-edit-rule="' + esc(r.id) + '" ' +
          'aria-label="Change ' + esc(r.description) + '">' + face + '</button>' +
        '<span class="rec-actions">' +
          '<button type="button" class="icon-btn" data-toggle-rule="' + esc(r.id) +
            '" aria-label="' + (r.active ? 'Pause' : 'Resume') + '" ' +
            'style="width:34px;height:34px;font-size:15px">' +
            (r.active ? '⏸' : '▶') + '</button>' +
          '<button type="button" class="ir-del" data-drop-rule="' + esc(r.id) +
            '" aria-label="Stop repeating">&times;</button>' +
        '</span>' +
      '</div>';
    }).join('');
  }

  SW.viewHooks.recurring = async function () {
    // Opened straight onto this page, the ledger is not there yet and every
    // name lookup would throw. SW.recompute calls this again once it is.
    if (!SW.ledger) return;
    rules = await load();
    render(rules);

    const active = rules.filter(function (r) { return r.active; }).length;
    const sub = document.getElementById('sub-recurring');
    if (sub) {
      sub.textContent = rules.length
        ? active + ' active' + (rules.length > active
            ? ', ' + (rules.length - active) + ' paused' : '')
        : 'Rent, wifi, anything monthly';
    }
  };

  document.getElementById('rec-back').addEventListener('click', function () {
    SW.navigate('account');
  });

  function ruleById(id) {
    return rules.filter(function (r) { return r.id === id; })[0] || null;
  }

  document.getElementById('rec-list').addEventListener('click', async function (e) {
    const edit = e.target.closest('[data-edit-rule]');
    if (edit) {
      const rule = ruleById(edit.getAttribute('data-edit-rule'));
      if (rule) openEditor(rule);
      return;
    }

    const toggle = e.target.closest('[data-toggle-rule]');
    if (toggle) {
      const rule = ruleById(toggle.getAttribute('data-toggle-rule'));
      if (!rule) return;

      const next = !rule.active;
      // A fresh start: whatever failed last time is tried again.
      const patch = { active: next, last_error: null };
      // Resuming after a long pause should not post a backlog, so pick up
      // from the first of its dates still to come.
      if (next && rule.next_run < todayIso()) Object.assign(patch, catchUp(rule));

      const { data, error } = await db.from('recurring_expenses')
        .update(patch).eq('id', rule.id).select('id');
      if (error) return SW.toast(error.message, 'error');
      if (!data || !data.length) return SW.toast(notYours(rule), 'error');

      SW.toast(next ? 'Resumed' : 'Paused', 'ok');
      if (next) await postDue(patch.next_run || rule.next_run);
      SW.viewHooks.recurring();
      return;
    }

    const drop = e.target.closest('[data-drop-rule]');
    if (!drop) return;
    const rule = ruleById(drop.getAttribute('data-drop-rule'));
    if (rule) confirmStop(rule);
  });

  // Where a paused rule picks up: its first date still to come, with the
  // title moved on by the months it skipped. Skipping months has to take
  // the title's month with it, or a rule paused in August and resumed in
  // December would come back still calling itself "Rent August" —
  // run_due_recurring only rolls the months it actually posts.
  function catchUp(rule) {
    const next = SW.firstDueFrom(rule.next_run, rule.cadence, rule.day_of_month, todayIso());
    const out = { next_run: next };
    const skipped = SW.monthsBetween(rule.next_run, next);
    if (skipped) {
      const rolled = SW.shiftMonthWords(rule.description, skipped);
      if (rolled !== rule.description) out.description = rolled;
    }
    return out;
  }

  // A rule whose next date is today posts now, not at the next launch.
  async function postDue(nextRun) {
    if (!nextRun || nextRun > todayIso()) return;
    try {
      const { data } = await db.rpc('run_due_recurring');
      if (data && data.posted > 0) {
        SW.toast(data.posted === 1
          ? 'Added 1 repeating expense'
          : 'Added ' + data.posted + ' repeating expenses', 'ok');
        await SW.refreshLedger();
      } else if (data && data.failed > 0) {
        SW.toast('It could not be added yet — the reason is on its row', 'error');
      }
    } catch (err) {
      // Offline. It posts at the next launch instead.
    }
  }

  function notYours(rule) {
    return 'Only ' + SW.person(rule.created_by).full_name.split(' ')[0] +
           ' can change this one';
  }

  function confirmStop(rule) {
    SW.sheet({
      title: 'Stop repeating "' + rule.description + '"?',
      body: '<p style="color:var(--muted);font-size:14.5px">The expenses it has ' +
        'already added stay exactly as they are. Only the rule goes.</p>',
      confirm: 'Stop repeating',
      onConfirm: async function (btn) {
        SW.busy(btn, true);
        const { data, error } = await db.from('recurring_expenses')
          .delete().eq('id', rule.id).select('id');
        SW.busy(btn, false);
        if (error) { SW.toast(error.message, 'error'); return false; }
        if (!data || !data.length) { SW.toast(notYours(rule), 'error'); return false; }
        SW.toast('Stopped', 'ok');
        SW.viewHooks.recurring();
        return true;
      },
    });
  }

  /* ======================= changing a rule ============================ */

  function dayOf(iso) { return parseInt(String(iso).slice(8, 10), 10); }

  // Up here, not inside openEditor: the sheet's onOpen runs while SW.sheet
  // is still being called, before any const declared after that call exists.
  const MODE_WORDS = { percent: 'percentages', shares: 'shares', adjust: 'adjustments' };

  function idsOf(rows) {
    return (rows || []).map(function (x) { return x.user_id; });
  }

  function payerIdsOf(rule) {
    const ids = [rule.payer_id];
    idsOf(rule.payers).forEach(function (id) { if (ids.indexOf(id) === -1) ids.push(id); });
    return ids;
  }

  // Why a rule would fail to post, or '' if it would not. create_expense()
  // refuses anyone outside the group (or, with no group, anyone who is not
  // a friend), and run_due_recurring posts every due rule in one call — so
  // one rule like this stops all of its owner's rules posting.
  function issueFor(groupId, splitIds, payerIds, short) {
    const check = SW.ruleSplitPeople(SW.ledger, groupId, splitIds.concat(payerIds));
    if (!check.gone.length) return '';

    const me = SW.ledger.me;
    const group = groupId ? SW.ledger.groups[groupId] : null;
    const where = groupId ? 'in ' + (group ? group.name : 'the group') : 'among your friends';
    const nameOf = function (id) {
      return id === me ? 'You' : SW.person(id).full_name.split(' ')[0];
    };
    const list = function (ids) {
      const names = ids.map(nameOf);
      return names.length > 1
        ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]
        : names[0];
    };
    const verb = function (ids) {
      return ids.length === 1 && ids[0] !== me ? ' is' : ' are';
    };

    const inSplit = check.gone.filter(function (id) { return splitIds.indexOf(id) > -1; });
    if (inSplit.length) {
      return list(inSplit) + verb(inSplit) + ' no longer ' + where +
        (short ? ', so this cannot post. Tap it to fix.'
               : '. Take them out of the split to save.');
    }
    const payers = check.gone.filter(function (id) { return payerIds.indexOf(id) > -1; });
    return list(payers) + (payers.length === 1 && payers[0] !== me ? ' pays' : ' pay') +
      ' for this and' + verb(payers) + ' no longer ' + where +
      ', so it cannot post. Stop it and set it up again.';
  }

  function openEditor(rule) {
    const today = todayIso();
    const group = rule.group_id && SW.ledger ? SW.ledger.groups[rule.group_id] : null;
    const original = SW.toPaise(rule.amount);

    // A paused rule whose date went by opens where resuming it would put
    // it, title and all, so the date shown can actually be saved.
    const start = rule.next_run < today ? catchUp(rule) : {};

    const e = {
      name: start.description || rule.description,
      amountPaise: original,
      cadence: rule.cadence,
      day: rule.day_of_month || dayOf(start.next_run || rule.next_run),
      date: start.next_run || rule.next_run,
      // The month the person means, which a start-or-end tap snaps within.
      // Kept apart from date: tapping "Start" once 1 Dec has gone moves the
      // date to 1 Jan, and tapping "End" after it must still mean 31 Dec.
      base: start.next_run || rule.next_run,
      active: rule.active,
      pickingDay: false,     // "Another day" tapped, waiting for a date
    };

    // Who is in, and how. Until the split is touched the stored shares
    // stand, rescaled if the amount moves, and the rule keeps its own split
    // mode: a percentage split stays one. Once touched, the editor's equal
    // or exact split replaces them.
    const rounding = (group && group.rounding) || 'paise';
    const rescaleOpts = {
      equal: rule.split_mode === 'equal', rounding: rounding, payerId: rule.payer_id,
    };
    const people = SW.ruleSplitPeople(SW.ledger, rule.group_id, idsOf(rule.splits));
    const sp = {
      touched: false,
      mode: rule.split_mode === 'equal' ? 'equal' : 'exact',
      included: {},          // equal: userId -> false to leave them out
      exact: {},             // exact: userId -> paise
    };

    const cadenceChips = SW.CADENCES.map(function (c) {
      return '<button type="button" data-rec-cadence="' + c.key + '">' +
        esc(c.label) + '</button>';
    }).join('');

    SW.sheet({
      title: 'Change repeating expense',
      rawBody:
        '<div class="sheet-body">' +
          '<div class="field">' +
            '<label for="rec-e-name">What it is for</label>' +
            '<input class="input" id="rec-e-name" type="text" maxlength="80" ' +
                   'enterkeyhint="next" value="' + esc(e.name) + '">' +
          '</div>' +

          '<div class="field">' +
            '<label for="rec-e-amount">Amount</label>' +
            '<span class="amount-field">' +
              '<span class="cur">₹</span>' +
              '<input class="amount-input" id="rec-e-amount" type="text" ' +
                     'inputmode="decimal" placeholder="0.00" ' +
                     'value="' + esc(SW.rupees(original)) + '">' +
            '</span>' +
            '<div class="calc-bar is-flush" id="rec-e-calcbar">' +
              '<div class="calc-hint" id="rec-e-calc" hidden></div>' +
              SW.amountKeysHtml() +
            '</div>' +
          '</div>' +

          '<div class="field">' +
            '<span class="field-label" id="rec-e-split-label">Split between</span>' +
            '<div class="split-block" id="rec-e-split" role="group" ' +
                 'aria-labelledby="rec-e-split-label"></div>' +
          '</div>' +

          '<div class="field">' +
            '<span class="field-label" id="rec-e-cadence-label">Repeats</span>' +
            '<div class="split-modes is-bare" id="rec-e-cadence" role="group" ' +
                 'aria-labelledby="rec-e-cadence-label">' + cadenceChips + '</div>' +
          '</div>' +

          '<div class="field" id="rec-e-daywrap">' +
            '<span class="field-label" id="rec-e-day-label">Day of the month</span>' +
            '<div class="split-modes is-bare" id="rec-e-day" role="group" ' +
                 'aria-labelledby="rec-e-day-label">' +
              '<button type="button" data-rec-anchor="start">Start of month</button>' +
              '<button type="button" data-rec-anchor="end">End of month</button>' +
              '<button type="button" data-rec-anchor="day">Another day</button>' +
            '</div>' +
          '</div>' +

          '<div class="field">' +
            '<label for="rec-e-date">Next one on</label>' +
            '<input class="input" id="rec-e-date" type="date" ' +
                   'min="' + today + '" value="' + esc(e.date) + '">' +
          '</div>' +

          '<p class="rec-preview" id="rec-e-preview"></p>' +

          '<div class="switch-row is-bare">' +
            '<span class="grow">' +
              '<span class="set-title">Paused</span>' +
              '<span class="set-sub">Nothing is added while it is paused</span>' +
            '</span>' +
            '<button type="button" class="switch" id="rec-e-pause" role="switch" ' +
                    'aria-label="Paused"></button>' +
          '</div>' +

          '<div class="field-error" id="rec-e-error" role="alert"></div>' +
        '</div>',
      confirm: 'Save changes',
      destroy: 'Stop repeating',
      onOpen: wire,
      onConfirm: save,
      // The confirmation replaces this sheet; returning false stops the
      // sheet machinery closing that confirmation straight away.
      onDestroy: function () { confirmStop(rule); return false; },
    });

    function $(id) { return document.getElementById(id); }

    // Moving the date to another month moves the month in the name with
    // it, the same rule the server applies each time it posts.
    function moveTo(iso) {
      const shift = SW.monthsBetween(e.date, iso);
      if (shift) {
        e.name = SW.shiftMonthWords(e.name, shift);
        $('rec-e-name').value = e.name;
      }
      e.date = iso;
      $('rec-e-date').value = iso;
    }

    // The rule's day within the month a date falls in — or the month after,
    // if that day has already gone by.
    function onRuleDay(iso) {
      let d = SW.onDayOfMonth(iso, e.day);
      if (d < todayIso()) d = SW.nextOccurrence(d, 'monthly', e.day);
      return d;
    }

    /* ---- the split ---- */

    function currentSplit() {
      if (!sp.touched) {
        const byUser = {};
        people.ids.forEach(function (id) { byUser[id] = 0; });
        const rows = !(e.amountPaise > 0) ? []
          : e.amountPaise === original ? (rule.splits || [])
          : SW.rescaleRows(rule.splits, e.amountPaise, rescaleOpts);
        let assigned = 0;
        rows.forEach(function (x) {
          byUser[x.user_id] = SW.toPaise(x.amount);
          assigned += byUser[x.user_id];
        });
        return {
          byUser: byUser, assigned: assigned, valid: rows.length > 0,
          message: rows.length ? 'Adds up' : 'Enter an amount', hint: '',
        };
      }
      return SW.computeSplit(sp.mode, e.amountPaise, people.ids, {
        included: sp.included, exact: sp.exact, percent: {}, shares: {}, adjust: {},
        rounding: rounding, payerId: rule.payer_id,
      });
    }

    function inSplit(result) {
      return people.ids.filter(function (id) { return (result.byUser[id] || 0) > 0; });
    }

    // The first change starts from what is on screen, so nothing jumps.
    function touch() {
      if (sp.touched) return;
      const now = currentSplit().byUser;
      people.ids.forEach(function (id) {
        sp.exact[id] = now[id] || 0;
        sp.included[id] = (now[id] || 0) > 0;
      });
      sp.touched = true;
    }

    function renderSplit() {
      const result = currentSplit();
      const blurb = !sp.touched && MODE_WORDS[rule.split_mode]
        ? 'Split by ' + MODE_WORDS[rule.split_mode] + ', shown here as amounts. ' +
          'It stays that way unless you change who is in or what they owe.'
        : sp.mode === 'equal'
          ? 'Tap a person to put them in or take them out.'
          : 'Give each person their amount. Anyone left on nothing is not in it.';

      $('rec-e-split').innerHTML =
        '<div class="split-modes" role="group" aria-label="How to split">' +
          [['equal', 'Equally'], ['exact', 'Exact amounts']].map(function (m) {
            const on = m[0] === sp.mode;
            return '<button type="button" data-rec-mode="' + m[0] + '"' +
              (on ? ' class="is-on"' : '') + ' aria-pressed="' + on + '">' +
              m[1] + '</button>';
          }).join('') +
        '</div>' +
        '<div class="split-blurb">' + esc(blurb) + '</div>' +
        '<div class="split-list">' +
          people.ids.map(function (id) { return personRow(id, result); }).join('') +
        '</div>' +
        '<div class="split-foot" id="rec-e-split-foot">' + footHtml(result) + '</div>';
    }

    function personRow(id, result) {
      const p = SW.person(id);
      const amount = result.byUser[id] || 0;
      const gone = people.gone.indexOf(id) > -1;
      const name = (id === SW.ledger.me ? 'You' : p.full_name) +
                   (id === rule.payer_id ? ' · pays' : '');
      const label = '<span class="sp-name">' + esc(name) +
        (gone
          ? '<span class="sp-note">' +
              (rule.group_id ? 'No longer in the group' : 'No longer a friend') + '</span>'
          : '') +
        '</span>';
      const avatar = SW.avatar(id, p.avatar_emoji);

      if (sp.mode === 'equal') {
        // Ticked is what was chosen, even while there is no amount to share.
        const on = sp.touched ? sp.included[id] !== false : amount > 0;
        return '<button type="button" class="split-person is-toggle ' +
            (on ? 'is-on' : 'is-off') + '" data-rec-toggle="' + esc(id) + '" ' +
            'role="checkbox" aria-checked="' + on + '">' +
          avatar + label +
          '<span class="sp-fixed">' + (on ? SW.money(amount) : '—') + '</span>' +
          '<span class="sp-check"><svg aria-hidden="true"><use href="#ic-check"/></svg></span>' +
        '</button>';
      }

      return '<div class="split-person">' + avatar + label +
        '<span class="sp-amount"><span class="cur">₹</span>' +
        '<input type="text" inputmode="decimal" autocomplete="off" ' +
          'data-rec-exact="' + esc(id) + '" ' +
          'value="' + (amount ? SW.rupees(amount) : '') + '" placeholder="0.00" ' +
          'aria-label="Amount for ' + esc(id === SW.ledger.me ? 'you' : p.full_name) + '">' +
        '</span>' +
      '</div>';
    }

    function footHtml(result) {
      const issue = issueFor(rule.group_id, inSplit(result), payerIdsOf(rule), false);
      const ok = result.valid && !issue;
      return '<span class="sf-state ' + (ok ? 'is-ok' : 'is-off') + '">' +
          esc(issue ? 'Cannot post yet' : result.message) +
          (rounding === 'rupee' ? ' · whole rupees' : '') + '</span>' +
        '<span class="sf-total">' + esc(result.hint ||
          SW.money(result.assigned || 0) + ' of ' + SW.money(e.amountPaise)) + '</span>';
    }

    function paint() {
      // Any change answers whatever a refused save complained about.
      SW.setError('rec-e-error', '');
      const anchor = e.pickingDay ? 'day' : SW.monthAnchor(e.day);
      document.querySelectorAll('[data-rec-cadence]').forEach(function (b) {
        const on = b.getAttribute('data-rec-cadence') === e.cadence;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      document.querySelectorAll('[data-rec-anchor]').forEach(function (b) {
        const on = b.getAttribute('data-rec-anchor') === anchor;
        b.classList.toggle('is-on', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $('rec-e-daywrap').hidden = e.cadence !== 'monthly';

      const pause = $('rec-e-pause');
      pause.classList.toggle('is-on', !e.active);
      pause.setAttribute('aria-checked', e.active ? 'false' : 'true');

      $('rec-e-preview').textContent = preview();
    }

    // Says what will actually happen, two postings ahead, so the end of a
    // short month and the month moving in the name can both be seen.
    function preview() {
      if (!e.active) return 'Paused. Nothing is added until it is switched back on.';
      const name = e.name.trim();
      if (!name || !(e.amountPaise > 0)) return '';

      const day = e.cadence === 'monthly' ? e.day : null;
      const then = SW.nextOccurrence(e.date, e.cadence, day);
      const thenName = SW.shiftMonthWords(name, SW.monthsBetween(e.date, then));
      let out = SW.repeatLabel(e.cadence, day) + '. Adds ' + SW.money(e.amountPaise) +
        ' as “' + name + '” ' + (e.date === todayIso() ? 'today' : 'on ' + SW.formatDate(e.date)) +
        ', then “' + thenName + '” on ' + SW.formatDate(then) + '.';

      const result = currentSplit();
      if (sp.touched) {
        const n = inSplit(result).length;
        if (result.valid && n) {
          out += ' Split ' + (sp.mode === 'equal' ? 'equally ' : '') + 'between ' +
                 n + (n === 1 ? ' person.' : ' people.');
        }
      } else if (e.amountPaise !== original && (rule.splits || []).length > 1) {
        out += rule.split_mode === 'equal'
          ? ' Still split equally.'
          : ' Everyone’s share changes in proportion.';
      }
      const issue = issueFor(rule.group_id, inSplit(result), payerIdsOf(rule), false);
      return out + (issue ? ' ' + issue : '');
    }

    function wire() {
      const name = $('rec-e-name');
      const amount = $('rec-e-amount');
      const date = $('rec-e-date');
      const calc = $('rec-e-calc');

      name.addEventListener('keydown', function (ev) {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        amount.focus();
      });
      name.addEventListener('input', function () {
        e.name = name.value;
        paint();
      });

      SW.wireAmountInput(amount, document.querySelector('#rec-e-calcbar .calc-keys'));
      amount.addEventListener('input', function () {
        const total = SW.evalAmount(amount.value);
        const was = e.amountPaise;
        e.amountPaise = total === null ? 0 : total;
        // Exact amounts that added up to the old total are carried to the
        // new one in proportion; ones still being worked out are left alone.
        if (sp.touched && sp.mode === 'exact' && e.amountPaise > 0) {
          const weights = {};
          let sum = 0;
          people.ids.forEach(function (id) {
            if (sp.exact[id] > 0) { weights[id] = sp.exact[id]; sum += sp.exact[id]; }
          });
          if (sum > 0 && sum === was) {
            const moved = SW.prorate(e.amountPaise, weights);
            people.ids.forEach(function (id) { sp.exact[id] = moved[id] || 0; });
          }
        }
        renderSplit();
        const sum = SW.isExpression(amount.value);
        calc.hidden = !sum;
        if (sum) {
          calc.textContent = total === null ? 'That does not add up yet' : '= ' + SW.money(total);
          calc.classList.toggle('is-bad', total === null);
        }
        paint();
      });
      amount.addEventListener('blur', function () {
        if (amount.hasAttribute('data-keep-sum')) return;
        if (e.amountPaise > 0 && SW.isExpression(amount.value)) {
          amount.value = SW.rupees(e.amountPaise);
          calc.hidden = true;
        }
      });

      $('rec-e-cadence').addEventListener('click', function (ev) {
        const b = ev.target.closest('[data-rec-cadence]');
        if (!b) return;
        const was = e.cadence;
        e.cadence = b.getAttribute('data-rec-cadence');
        e.pickingDay = false;
        // Becoming monthly starts from the day of the date already chosen.
        if (e.cadence === 'monthly' && was !== 'monthly') e.day = dayOf(e.date);
        paint();
      });

      $('rec-e-day').addEventListener('click', function (ev) {
        const b = ev.target.closest('[data-rec-anchor]');
        if (!b) return;
        const anchor = b.getAttribute('data-rec-anchor');
        if (anchor === 'start' || anchor === 'end') {
          e.pickingDay = false;
          e.day = anchor === 'start' ? SW.MONTH_START : SW.MONTH_END;
          moveTo(onRuleDay(e.base));
        } else {
          // Any day but the first or last: take it from the date below.
          const d = dayOf(e.date);
          if (SW.monthAnchor(d) === 'day') {
            e.day = d;
          } else {
            e.pickingDay = true;
            try { if (date.showPicker) date.showPicker(); else date.focus(); }
            catch (err) { date.focus(); }
          }
        }
        paint();
      });

      date.addEventListener('change', function () {
        SW.setError('rec-e-error', '');
        const v = date.value;
        if (!v) { date.value = e.date; return; }

        let target = v;
        if (e.cadence === 'monthly') {
          if (e.pickingDay || SW.monthAnchor(e.day) === 'day') {
            e.day = dayOf(v);
            e.pickingDay = false;
          } else {
            // Start or end of the month: the date picks the month.
            target = onRuleDay(v);
          }
        }
        if (target < todayIso()) {
          date.value = e.date;
          SW.setError('rec-e-error', 'Pick today or a later date for the next one.');
          return;
        }
        e.base = v;
        moveTo(target);
        paint();
      });

      $('rec-e-pause').addEventListener('click', function () {
        e.active = !e.active;
        paint();
      });

      const split = $('rec-e-split');
      split.addEventListener('click', function (ev) {
        const modeBtn = ev.target.closest('[data-rec-mode]');
        if (modeBtn) {
          const next = modeBtn.getAttribute('data-rec-mode');
          if (next === sp.mode && sp.touched) return;
          const now = currentSplit().byUser;
          touch();
          if (next === 'exact') {
            // Start from the equal shares as they stand.
            people.ids.forEach(function (id) { sp.exact[id] = now[id] || 0; });
          } else {
            // Everyone who had an amount is in; if nobody had, everyone
            // still allowed is.
            const anyone = people.ids.some(function (id) { return (now[id] || 0) > 0; });
            people.ids.forEach(function (id) {
              sp.included[id] = anyone ? (now[id] || 0) > 0 : people.gone.indexOf(id) === -1;
            });
          }
          sp.mode = next;
          renderSplit();
          paint();
          return;
        }

        const row = ev.target.closest('[data-rec-toggle]');
        if (!row) return;
        touch();
        const id = row.getAttribute('data-rec-toggle');
        sp.included[id] = sp.included[id] === false;
        renderSplit();
        paint();
      });

      // Typing an amount updates the footer and the preview, not the rows,
      // so the field being typed in keeps its focus.
      split.addEventListener('input', function (ev) {
        const input = ev.target.closest('[data-rec-exact]');
        if (!input) return;
        const clean = SW.cleanAmountText(input.value);
        if (clean !== input.value) input.value = clean;
        touch();
        sp.exact[input.getAttribute('data-rec-exact')] = SW.evalAmount(clean) || 0;
        $('rec-e-split-foot').innerHTML = footHtml(currentSplit());
        paint();
      });

      renderSplit();
      paint();
    }

    async function save(btn) {
      SW.setError('rec-e-error', '');
      const name = e.name.trim();
      if (!name) return fail('Give it a name.');
      if (!(e.amountPaise > 0)) return fail('Enter an amount greater than zero.');
      if (e.date < todayIso()) return fail('Pick today or a later date for the next one.');

      const patch = {
        description: name,
        amount: SW.rupees(e.amountPaise),
        cadence: e.cadence,
        day_of_month: e.cadence === 'monthly' ? e.day : null,
        next_run: e.date,
        active: e.active,
        // An edit is a fresh start; the next run says if it still fails.
        last_error: null,
      };

      // Nothing is saved that would fail to post: see issueFor.
      const result = currentSplit();
      const issue = issueFor(rule.group_id, inSplit(result), payerIdsOf(rule), false);
      if (issue) return fail(issue);

      if (sp.touched) {
        if (!result.valid) return fail(result.message + '.');
        const byUser = {};
        inSplit(result).forEach(function (id) { byUser[id] = result.byUser[id]; });
        if (!Object.keys(byUser).length) return fail('Nobody has been given a share yet.');
        patch.splits = SW.splitsPayload(byUser);
        patch.split_mode = sp.mode;
        if (e.amountPaise !== original && rule.payers && rule.payers.length) {
          patch.payers = SW.rescaleRows(rule.payers, e.amountPaise, {});
        }
      } else if (e.amountPaise !== original) {
        // The stored shares were for the old amount, and create_expense
        // refuses shares that do not add up to the total.
        patch.splits = SW.rescaleRows(rule.splits, e.amountPaise, {
          equal: rule.split_mode === 'equal',
          rounding: group && group.rounding,
          payerId: rule.payer_id,
        });
        if (!patch.splits.length) return fail('That amount is too small to split.');
        if (rule.payers && rule.payers.length) {
          patch.payers = SW.rescaleRows(rule.payers, e.amountPaise, {});
        }
      }

      SW.busy(btn, true);
      const { data, error } = await db.from('recurring_expenses')
        .update(patch).eq('id', rule.id).select('id');
      SW.busy(btn, false);
      if (error) return fail(error.message);
      if (!data || !data.length) return fail(notYours(rule) + '.');

      SW.toast('Saved', 'ok');
      if (patch.active) await postDue(patch.next_run);
      SW.viewHooks.recurring();
      return true;

      function fail(message) {
        SW.setError('rec-e-error', message);
        return false;
      }
    }
  }

  function todayIso() {
    const d = new Date();
    return d.getFullYear() + '-' +
           String(d.getMonth() + 1).padStart(2, '0') + '-' +
           String(d.getDate()).padStart(2, '0');
  }
})();
