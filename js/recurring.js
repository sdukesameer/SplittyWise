// ---------------------------------------------------------------------------
//  Repeating expenses — the rules, and changing, pausing or stopping them
//
//  The rules post themselves at launch through run_due_recurring(), so this
//  page is for seeing and changing them, not for triggering them. The one
//  exception: a rule moved to today is posted straight away, rather than
//  waiting for the next launch.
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
              'split_mode, created_by')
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
      const patch = { active: next };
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

    function paint() {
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

      if (e.amountPaise !== original && (rule.splits || []).length > 1) {
        out += rule.split_mode === 'equal'
          ? ' Still split equally.'
          : ' Everyone’s share changes in proportion.';
      }
      return out;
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
        e.amountPaise = total === null ? 0 : total;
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
      };

      // The stored shares were for the old amount, and create_expense
      // refuses shares that do not add up to the total.
      if (e.amountPaise !== original) {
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
