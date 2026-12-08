// ---------------------------------------------------------------------------
//  Expenses — the add/edit form, splitting, and one expense's page
//
//  A receipt is read on the device and thrown away; nothing is stored.
// ---------------------------------------------------------------------------

window.SW = window.SW || {};

(function () {
  if (!SW.isConfigured) return;

  const db = SW.db;
  const esc = SW.escapeHtml;

  // Held at module scope so a sub-sheet (the emoji picker) can close the form
  // and reopen it without losing what has been typed.
  let f = null;

  function today() {
    const d = new Date();
    return d.getFullYear() + '-' +
           String(d.getMonth() + 1).padStart(2, '0') + '-' +
           String(d.getDate()).padStart(2, '0');
  }

  function blankForm() {
    return {
      id: null,
      amountPaise: 0,
      amountText: '',
      description: '',
      emoji: '🧾',
      emojiManual: false,
      date: today(),
      groupId: null,         // null means the expense is not in a group
      people: [SW.user.id],  // every participant, always including me
      payerId: SW.user.id,   // the single payer, used when payers is null
      payers: null,          // userId -> paise, when more than one person paid
      mode: 'equal',
      included: {},          // userId -> false to leave someone out of an equal split
      exact: {},             // userId -> paise
      percent: {},           // userId -> percent, two decimals
      shares: {},            // userId -> whole shares
      adjust: {},            // userId -> paise owed on top
      note: '',              // typed, or written by the itemised scanner
      repeat: null,          // 'weekly' | 'monthly' | 'yearly'
      repeatAnchor: null,    // monthly only: 'start' | 'end' | null for the date's own day
      category: null,        // null means derive it from the icon
    };
  }

  /* ======================= participants =============================== */

  function participants() {
    return f ? f.people.slice() : [];
  }

  function targetLabel() {
    if (f.groupId) {
      const g = SW.ledger.groups[f.groupId];
      return g ? 'All of ' + g.name : 'a group';
    }
    const others = f.people.filter(function (id) { return id !== SW.ledger.me; });
    if (!others.length) return 'Just you';
    if (others.length <= 2) {
      return others.map(function (id) {
        return SW.person(id).full_name.split(' ')[0];
      }).join(' and ');
    }
    return others.length + ' people';
  }

  function payerLabel() {
    if (f.payers) {
      const n = Object.keys(f.payers).filter(function (id) { return f.payers[id] > 0; }).length;
      return n + ' people';
    }
    return f.payerId === SW.ledger.me
      ? 'you'
      : SW.person(f.payerId).full_name.split(' ')[0];
  }

  /* ======================= amount parsing ============================= */

  function parseAmount(text) {
    // Tolerate "1,200", "₹1200", "1200." — anything a person might type.
    const cleaned = String(text || '').replace(/[^0-9.]/g, '');
    if (!cleaned || cleaned === '.') return 0;
    const parts = cleaned.split('.');
    const normalised = parts.length > 1
      ? parts[0] + '.' + parts.slice(1).join('').slice(0, 2)
      : parts[0];
    return SW.toPaise(normalised);
  }

  /* ======================= the form =================================== */

  SW.openExpenseSheet = function (opts) {
    opts = opts || {};

    if (!SW.ledger) return SW.toast('Still loading — try again in a second');

    if (opts.keepState && f) {
      // Reopening after a sub-sheet.
    } else if (opts.expenseId) {
      const e = findExpense(opts.expenseId);
      if (!e) return SW.toast('That expense is no longer available', 'error');
      f = fromExpense(e);
    } else {
      f = blankForm();
      if (opts.friendId) f.people = [SW.ledger.me, opts.friendId];
      if (opts.groupId) {
        f.groupId = opts.groupId;
        f.people = groupMembers(opts.groupId);
        f.mode = defaultModeFor(opts.groupId);
        applyUsualPeople(opts.groupId);
      }
    }

    const friends = SW.ledger.friendIds.slice().sort(function (a, b) {
      return SW.person(a).full_name.localeCompare(SW.person(b).full_name);
    });
    const groupIds = Object.keys(SW.ledger.groups).sort(function (a, b) {
      return SW.ledger.groups[a].name.localeCompare(SW.ledger.groups[b].name);
    });

    if (!friends.length && !groupIds.length) {
      return SW.sheet({
        title: 'Nobody to split with yet',
        body: '<p style="color:var(--muted);font-size:14.5px">Add a friend by email ' +
              'first, then you can split an expense with them.</p>',
        confirm: 'Add a friend',
        onConfirm: function () { SW.closeSheet(); SW.addFriendSheet(); return true; },
      });
    }

    SW.sheet({
      title: f.id ? 'Edit expense' : 'Add an expense',
      rawBody:
        '<div class="sheet-body">' +

          (f.id ? '' : templateChips()) +

          // What it was for comes first, then how much: the order people
          // say it in, and the icon sits with the words it is guessed from.
          '<div class="desc-row">' +
            '<button type="button" class="emoji-btn" id="exp-f-emoji" ' +
                    'aria-label="Change the icon">' + esc(f.emoji) + '</button>' +
            '<input class="input" id="exp-f-desc" type="text" maxlength="80" ' +
                   'enterkeyhint="next" list="exp-f-desc-list" autocomplete="off" ' +
                   'placeholder="What was it for?" value="' + esc(f.description) + '" ' +
                   'aria-label="Description">' +
            (SW.voiceAvailable
              ? '<button type="button" class="mic-btn" id="exp-f-mic" ' +
                'aria-label="Say it instead">🎙</button>'
              : '') +
            // What you have called things before. A native datalist, so the
            // browser does the filtering and the keyboard handling.
            '<datalist id="exp-f-desc-list">' +
              SW.pastDescriptions(SW.ledger, 200).map(function (t) {
                return '<option value="' + esc(t.description) + '"></option>';
              }).join('') +
            '</datalist>' +
          '</div>' +

          '<div class="amount-row">' +
            '<span class="amount-field">' +
              '<span class="cur">₹</span>' +
              '<input class="amount-input" id="exp-f-amount" type="text" ' +
                     'inputmode="decimal" placeholder="0.00" ' +
                     'value="' + esc(f.amountText) + '" aria-label="Amount, ' +
                     'or a sum like 240+80*2">' +
            '</span>' +
          '</div>' +
          '<div class="calc-bar" id="exp-f-calcbar">' +
            '<div class="calc-hint" id="exp-f-calc" hidden></div>' +
            SW.amountKeysHtml() +
          '</div>' +

          '<div class="picker-group">' +
            '<button type="button" class="picker-row" id="exp-f-target">' +
              '<span class="pr-label">Split with</span>' +
              '<span class="pr-value' +
                (f.groupId || f.people.length > 1 ? '' : ' is-empty') + '">' +
                esc(targetLabel()) + '</span>' +
              '<svg class="chev" width="17" height="17" aria-hidden="true">' +
                '<use href="#ic-chev"/></svg>' +
            '</button>' +

            '<button type="button" class="picker-row" id="exp-f-payer">' +
              '<span class="pr-label">Paid by</span>' +
              '<span class="pr-value">' + esc(payerLabel()) + '</span>' +
              '<svg class="chev" width="17" height="17" aria-hidden="true">' +
                '<use href="#ic-chev"/></svg>' +
            '</button>' +

            '<label class="picker-row" for="exp-f-date">' +
              '<span class="pr-label">Date</span>' +
              '<input type="date" id="exp-f-date" value="' + esc(f.date) + '" ' +
                     'max="' + today() + '">' +
            '</label>' +
          '</div>' +

          '<div id="exp-f-split"></div>' +

          optionalRows() +



          '<div class="field-error" id="exp-f-error" role="alert"></div>' +
        '</div>',
      confirm: f.id ? 'Save changes' : 'Add expense',
      onOpen: wireForm,
      onConfirm: save,
    });
  };

  // Category, Repeats, Scan and Note can each be switched off from Account,
  // so they are built here rather than inline: a row of nested ternaries in
  // the middle of a long concatenation is how the expression broke once.
  function pickerRow(id, label, value, empty) {
    return '<button type="button" class="picker-row" id="' + id + '" ' +
             'style="border:1px solid var(--line);border-radius:var(--r-md)">' +
        '<span class="pr-label">' + esc(label) + '</span>' +
        '<span class="pr-value' + (empty ? ' is-empty' : '') + '">' +
          esc(value) + '</span>' +
        '<svg class="chev" width="17" height="17" aria-hidden="true">' +
          '<use href="#ic-chev"/></svg>' +
      '</button>';
  }

  function shows(key) {
    return !SW.formShows || SW.formShows(key);
  }

  function optionalRows() {
    let out = '';

    if (shows('category')) {
      out += pickerRow('exp-f-category', 'Category',
        f.category || SW.categoryForEmoji(f.emoji), false);
    }
    if (shows('repeat')) {
      out += pickerRow('exp-f-repeat', 'Repeats',
        f.repeat ? repeatLabel() : 'Never', !f.repeat);
    }
    // Shown whenever the row is enabled, and always when this expense
    // already has an itemisation — hiding the row under Account must not
    // make a stored one uneditable.
    if (shows('scan') || (f.items && f.items.length)) {
      const n = (f.items || []).length;
      out += '<button type="button" class="btn btn-ghost" id="exp-f-scan">' +
        (n
          ? '🧾 Edit the ' + n + (n === 1 ? ' item' : ' items') +
            ' · change who is in on each'
          : '🧾 Scan a receipt to itemise') +
        '</button>';
    }
    if (shows('note')) {
      out += pickerRow('exp-f-note', 'Note',
        f.note ? f.note.slice(0, 40) + (f.note.length > 40 ? '…' : '') : 'Add a note',
        !f.note);
    }
    return out;
  }

  // Built from habit, so this row is empty until something has been entered
  // twice — a template nobody asked for is just clutter.
  function templateChips() {
    const list = SW.frequentExpenses(5);
    if (!list.length) return '';

    return '<div class="split-modes" id="exp-f-templates" ' +
             'style="border-bottom:0;padding:0 0 2px" aria-label="Enter again">' +
      list.map(function (t, i) {
        return '<button type="button" data-template="' + i + '">' +
          esc(t.emoji) + ' ' + esc(t.description) + ' · ' +
          SW.money(t.amountPaise) + '</button>';
      }).join('') +
    '</div>';
  }

  function applyTemplate(t) {
    f.description = t.description;
    f.amountPaise = t.amountPaise;
    f.amountText = SW.rupees(t.amountPaise);
    f.emoji = t.emoji;
    f.emojiManual = true;
    adoptTarget(t);
    SW.openExpenseSheet({ keepState: true });
  }

  // The group or people from last time, and how it was split.
  function adoptTarget(t) {
    // A group you have since left offers nobody; leave the form as it was.
    if (t.groupId && !SW.ledger.groups[t.groupId]) return;
    f.groupId = t.groupId;
    f.mode = SW.SPLIT_MODES.some(function (m) { return m.key === t.splitMode; })
      ? t.splitMode : 'equal';

    // The people from last time, minus anyone no longer reachable — a friend
    // you have since removed should not silently reappear on an expense.
    const reachable = t.groupId
      ? groupMembers(t.groupId)
      : [SW.ledger.me].concat(SW.ledger.friendIds);
    f.people = t.people.filter(function (id) { return reachable.indexOf(id) > -1; });
    if (f.people.indexOf(SW.ledger.me) === -1) f.people.unshift(SW.ledger.me);

    if (f.people.indexOf(f.payerId) === -1) f.payerId = SW.ledger.me;
    f.payers = null;
    f.included = {}; f.exact = {}; f.percent = {}; f.shares = {}; f.adjust = {}; f.autofilled = null;
  }

  // Picking one of your past descriptions fills in what is still empty from
  // the last time — the amount, the icon, and who it was split with — and
  // never overwrites anything already typed or chosen. Only on a new expense.
  function applySuggestion(t) {
    let reopen = false;
    if (!(f.amountPaise > 0) && t.amountPaise > 0) {
      f.amountPaise = t.amountPaise;
      f.amountText = SW.rupees(t.amountPaise);
      reopen = true;
    }
    if (!f.emojiManual && t.emoji) {
      f.emoji = t.emoji;
      reopen = true;
    }
    // Untouched means the form is still on just you, outside any group —
    // opened from a friend or a group, that choice stands.
    if (!f.groupId && f.people.length <= 1) {
      const before = f.people.length;
      adoptTarget(t);
      if (f.groupId || f.people.length !== before) reopen = true;
    }
    if (!reopen) return;
    SW.openExpenseSheet({ keepState: true });
    const amount = document.getElementById('exp-f-amount');
    if (amount) amount.focus();
  }

  function wireForm() {
    const amount = document.getElementById('exp-f-amount');
    const desc = document.getElementById('exp-f-desc');
    const date = document.getElementById('exp-f-date');

    const calc = document.getElementById('exp-f-calc');

    // First, so the listener below only ever sees digits and signs.
    SW.wireAmountInput(amount,
      document.querySelector('#exp-f-calcbar .calc-keys'));

    amount.addEventListener('input', function () {
      f.amountText = amount.value;

      // "240+80*2" totals to ₹400. Anything that is not a sum falls through
      // to ordinary parsing, so a plain number behaves exactly as before.
      if (SW.isExpression(amount.value)) {
        const total = SW.evalAmount(amount.value);
        f.amountPaise = total === null ? 0 : total;
        calc.hidden = false;
        calc.textContent = total === null ? 'That does not add up yet' : '= ' + SW.money(total);
        calc.classList.toggle('is-bad', total === null);
      } else {
        f.amountPaise = parseAmount(amount.value);
        calc.hidden = true;
      }
      renderSplit();
    });

    // Leaving the field settles the sum into the number it came to.
    amount.addEventListener('blur', function () {
      // Saving clears the form and then closes the sheet, which blurs this
      // field with nothing left to settle.
      if (!f) return;
      // Not while a sign key is being tapped: that is a sum still going.
      if (amount.hasAttribute('data-keep-sum')) return;
      if (f.amountPaise > 0 && SW.isExpression(amount.value)) {
        f.amountText = SW.rupees(f.amountPaise);
        amount.value = f.amountText;
        calc.hidden = true;
      }
    });

    // Enter in the description moves on to the amount rather than saving a
    // form that has no amount yet. Registered before the sheet's own
    // Enter-to-confirm on its first input, which this stops.
    desc.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      amount.focus();
    });
    // And Enter in the amount saves, as it did when the amount came first.
    amount.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const ok = document.getElementById('sheet-confirm');
      if (ok) ok.click();
    });

    desc.addEventListener('input', function () {
      f.description = desc.value;
      if (!f.emojiManual) {
        f.emoji = SW.guessEmoji(desc.value);
        document.getElementById('exp-f-emoji').textContent = f.emoji;
      }
    });

    // `change`, not `input`: it fires when a suggestion is picked or the
    // field is left, so typing "Rent" on the way to "Rent December" does not
    // fill the form halfway through a word.
    desc.addEventListener('change', function () {
      if (f.id) return;
      const typed = desc.value.trim().toLowerCase();
      if (!typed) return;
      const hit = SW.pastDescriptions(SW.ledger, 200).filter(function (t) {
        return t.description.toLowerCase() === typed;
      })[0];
      if (hit) applySuggestion(hit);
    });

    document.getElementById('exp-f-target').addEventListener('click', function () {
      SW.closeSheet();
      openTargetPicker();
    });

    document.getElementById('exp-f-payer').addEventListener('click', function () {
      if (f.people.length < 2) {
        return SW.setError('exp-f-error',
          'Choose who you are splitting this with first.');
      }
      SW.closeSheet();
      openPayerPicker();
    });

    date.addEventListener('change', function () { f.date = date.value || today(); });

    document.getElementById('exp-f-emoji').addEventListener('click', function () {
      SW.closeSheet();
      openEmojiPicker();
    });

    const mic = document.getElementById('exp-f-mic');
    if (mic) mic.addEventListener('click', function () {
      SW.listen(function (result) {
        if (result.description) {
          f.description = result.description;
          desc.value = result.description;
          if (!f.emojiManual) {
            f.emoji = SW.guessEmoji(result.description);
            document.getElementById('exp-f-emoji').textContent = f.emoji;
          }
        }
        if (result.amountPaise) {
          f.amountPaise = result.amountPaise;
          f.amountText = SW.rupees(result.amountPaise);
          amount.value = f.amountText;
        }
        renderSplit();

        // Show what was heard, so a misheard amount is obvious rather than
        // silently wrong.
        SW.toast('Heard "' + result.heard + '"' +
          (result.amountPaise ? '' : ' — no amount in that'),
          result.amountPaise ? 'ok' : undefined);
      });
    });

    const templates = document.getElementById('exp-f-templates');
    if (templates) templates.addEventListener('click', function (e) {
      const b = e.target.closest('[data-template]');
      if (!b) return;
      const t = SW.frequentExpenses(5)[parseInt(b.getAttribute('data-template'), 10)];
      if (t) applyTemplate(t);
    });

    const exp_f_category = document.getElementById('exp-f-category');
    if (exp_f_category) exp_f_category.addEventListener('click', function () {
      SW.closeSheet();
      openCategorySheet();
    });

    const exp_f_repeat = document.getElementById('exp-f-repeat');
    if (exp_f_repeat) exp_f_repeat.addEventListener('click', function () {
      SW.closeSheet();
      openRepeatSheet();
    });

    const exp_f_note = document.getElementById('exp-f-note');
    if (exp_f_note) exp_f_note.addEventListener('click', function () {
      SW.closeSheet();
      openNoteSheet();
    });

    const scanBtn = document.getElementById('exp-f-scan');
    if (scanBtn) scanBtn.addEventListener('click', function () {
      const people = participants();
      if (!people.length) {
        return SW.setError('exp-f-error', 'There is nobody to itemise this for.');
      }

      // Itemising alone is allowed and useful: it adds the order up, records
      // what was in it, and — now that the itemisation is stored — leaves
      // something to come back and share out later. Refusing it meant a
      // receipt could not even be entered until somebody else was on the
      // expense.

      // The form closes while the scanner runs, then comes back with the
      // itemisation applied — or unchanged if it was cancelled.
      SW.closeSheet();
      SW.openScanner({
        participants: people,
        items: f.items || null,
        onApply: function (result) {
          f.amountPaise = result.grandTotal;
          f.amountText = SW.rupees(result.grandTotal);
          f.mode = 'exact';
          f.exact = result.totals;
          // Kept so the itemisation can be reopened and reassigned later —
          // "one egg, then split three ways" is not recoverable from prose.
          f.items = result.items;
          f.included = {}; f.percent = {}; f.shares = {}; f.adjust = {};
          f.note = result.note;
          if (!f.description.trim()) {
            const lines = (result.note.match(/;/g) || []).length + 1;
            f.description = 'Order · ' + lines + (lines === 1 ? ' item' : ' items');
            if (!f.emojiManual) f.emoji = SW.guessEmoji(f.description);
          }
          SW.openExpenseSheet({ keepState: true });
          SW.toast('Itemised — shares filled in', 'ok');
        },
        onCancel: function () { SW.openExpenseSheet({ keepState: true }); },
      });
    });

    if (!f.emojiManual && f.description) f.emoji = SW.guessEmoji(f.description);
    renderSplit();
    // Whichever of the two is still empty, in the order they are asked.
    if (!f.description) desc.focus();
    else if (!f.amountPaise) amount.focus();
  }

  function splitState() {
    const group = f.groupId ? SW.ledger.groups[f.groupId] : null;
    return {
      included: f.included, exact: f.exact,
      percent: f.percent, shares: f.shares, adjust: f.adjust,
      // A cash group rounds to whole rupees, and the payer absorbs the
      // leftover so the total still matches to the paise.
      rounding: (group && group.rounding) || 'paise',
      payerId: f.payerId,
    };
  }

  function currentSplit() {
    return SW.computeSplit(f.mode, f.amountPaise, participants(), splitState());
  }

  function renderSplit() {
    const host = document.getElementById('exp-f-split');
    if (!host) return;

    const people = participants();
    if (!people.length) { host.innerHTML = ''; return; }

    const mode = SW.SPLIT_MODES.filter(function (m) { return m.key === f.mode; })[0] ||
                 SW.SPLIT_MODES[0];
    const result = currentSplit();

    host.innerHTML =
      '<div class="split-block">' +
        '<div class="split-modes" id="exp-f-mode" role="group" aria-label="How to split">' +
          SW.SPLIT_MODES.map(function (m) {
            return '<button type="button" data-mode="' + m.key + '"' +
                   (m.key === f.mode ? ' class="is-on"' : '') + '>' +
                   esc(m.label) + '</button>';
          }).join('') +
        '</div>' +
        '<div class="split-blurb">' + esc(mode.blurb) + '</div>' +
        '<div class="split-list">' +
          people.map(function (id) { return personRow(id, result); }).join('') +
        '</div>' +
        '<div class="split-foot">' +
          '<span class="sf-state ' + (result.valid ? 'is-ok' : 'is-off') + '">' +
            esc(result.message) +
            (splitState().rounding === 'rupee' ? ' · whole rupees' : '') + '</span>' +
          '<span class="sf-total">' + esc(result.hint || SW.money(result.assigned) +
            ' of ' + SW.money(f.amountPaise)) + '</span>' +
        '</div>' +
        presetBar() +
      '</div>';

    wireSplit();
  }

  function personRow(id, result) {
    const p = SW.person(id);
    const name = (id === SW.ledger.me ? 'You' : p.full_name) +
                 (id === f.payerId ? ' · paid' : '');
    const amount = result.byUser[id] || 0;
    const avatar = SW.avatar(id, p.avatar_emoji);
    const label = '<span class="sp-name">' + esc(name) + '</span>';

    if (f.mode === 'equal') {
      const on = f.included[id] !== false;
      return '<div class="split-person is-toggle ' + (on ? 'is-on' : 'is-off') +
               '" data-toggle="' + esc(id) + '" role="checkbox" aria-checked="' + on + '">' +
        avatar + label +
        '<span class="sp-fixed">' + (on ? SW.money(amount) : '—') + '</span>' +
        '<span class="sp-check"><svg aria-hidden="true"><use href="#ic-check"/></svg></span>' +
      '</div>';
    }

    if (f.mode === 'exact') {
      return '<div class="split-person">' + avatar + label +
        '<span class="sp-amount"><span class="cur">₹</span>' +
        '<input type="text" inputmode="decimal" data-exact="' + esc(id) + '" ' +
        'value="' + (f.exact[id] ? SW.rupees(f.exact[id]) : '') + '" ' +
        'placeholder="0.00" aria-label="Amount for ' + esc(p.full_name) + '"></span>' +
      '</div>';
    }

    if (f.mode === 'percent') {
      return '<div class="split-person">' + avatar + label +
        '<span class="sp-derived">' + SW.money(amount) + '</span>' +
        '<span class="sp-unit"><input type="text" inputmode="decimal" ' +
        'data-percent="' + esc(id) + '" value="' + (f.percent[id] || '') + '" ' +
        'placeholder="0" aria-label="Percent for ' + esc(p.full_name) + '">' +
        '<span class="suffix">%</span></span>' +
      '</div>';
    }

    if (f.mode === 'shares') {
      return '<div class="split-person">' + avatar + label +
        '<span class="sp-derived">' + SW.money(amount) + '</span>' +
        '<span class="sp-unit"><input type="text" inputmode="numeric" ' +
        'data-shares="' + esc(id) + '" value="' + (f.shares[id] || '') + '" ' +
        'placeholder="0" aria-label="Shares for ' + esc(p.full_name) + '">' +
        '<span class="suffix">sh</span></span>' +
      '</div>';
    }

    // adjust
    return '<div class="split-person">' + avatar + label +
      '<span class="sp-derived">' + SW.money(amount) + '</span>' +
      '<span class="sp-unit"><span class="prefix">+₹</span>' +
      '<input type="text" inputmode="decimal" data-adjust="' + esc(id) + '" ' +
      'value="' + (f.adjust[id] ? SW.rupees(f.adjust[id]) : '') + '" ' +
      'placeholder="0.00" aria-label="Extra for ' + esc(p.full_name) + '"></span>' +
    '</div>';
  }

  // Presets are per group, so a flat's rent split does not clutter a trip.
  function relevantPresets() {
    return ((SW.ledger && SW.ledger.presets) || []).filter(function (pr) {
      return (pr.group_id || null) === (f.groupId || null);
    });
  }

  function presetBar() {
    const saved = relevantPresets();
    const canSave = f.mode !== 'equal' && f.amountPaise > 0;
    if (!saved.length && !canSave) return '';

    return '<div class="split-modes" id="exp-f-presets" ' +
             'style="border-bottom:0;border-top:1px solid var(--line)" ' +
             'aria-label="Saved splits">' +
      saved.map(function (pr) {
        return '<button type="button" data-preset="' + esc(pr.id) + '">' +
          esc(pr.name) + '</button>';
      }).join('') +
      (canSave
        ? '<button type="button" data-preset-save="1" ' +
          'style="border-style:dashed">Save this split</button>'
        : '') +
    '</div>';
  }

  function wireSplit() {
    const presets = document.getElementById('exp-f-presets');
    if (presets) presets.addEventListener('click', function (e) {
      const save = e.target.closest('[data-preset-save]');
      if (save) return openSavePreset();

      const use = e.target.closest('[data-preset]');
      if (!use) return;
      const pr = relevantPresets().filter(function (x) {
        return x.id === use.getAttribute('data-preset');
      })[0];
      if (!pr) return;

      f.mode = pr.mode;
      const cfg = pr.config || {};
      // Only the people still involved: a preset naming somebody who has
      // left the group must not resurrect them.
      const here = participants();
      ['included', 'exact', 'percent', 'shares', 'adjust'].forEach(function (key) {
        f[key] = {};
        Object.keys(cfg[key] || {}).forEach(function (id) {
          if (here.indexOf(id) > -1) f[key][id] = cfg[key][id];
        });
      });
      renderSplit();
      SW.toast('Applied "' + pr.name + '"');
    });

    document.getElementById('exp-f-mode').addEventListener('click', function (e) {
      const b = e.target.closest('[data-mode]');
      if (!b) return;
      const next = b.getAttribute('data-mode');
      if (next === f.mode) return;
      seedMode(next);
      f.mode = next;
      renderSplit();
    });

    // Whole-row toggles for the equal split.
    document.querySelectorAll('[data-toggle]').forEach(function (row) {
      row.addEventListener('click', function () {
        const id = row.getAttribute('data-toggle');
        f.included[id] = f.included[id] === false;
        renderSplit();
      });
    });

    // Typed inputs update the model and only the derived figures, so focus is
    // never yanked away mid-edit by a full re-render.
    bind('data-exact', function (id, raw) { f.exact[id] = parseAmount(raw); });
    bind('data-adjust', function (id, raw) { f.adjust[id] = parseAmount(raw); });
    bind('data-percent', function (id, raw) {
      const n = parseFloat(String(raw).replace(/[^0-9.]/g, ''));
      f.percent[id] = isFinite(n) ? Math.min(100, n) : 0;
    });
    bind('data-shares', function (id, raw) {
      const n = parseInt(String(raw).replace(/[^0-9]/g, ''), 10);
      f.shares[id] = isFinite(n) ? Math.min(99, n) : 0;
    });
  }

  function openSavePreset() {
    const mode = f.mode;
    const snapshot = {
      included: Object.assign({}, f.included),
      exact: Object.assign({}, f.exact),
      percent: Object.assign({}, f.percent),
      shares: Object.assign({}, f.shares),
      adjust: Object.assign({}, f.adjust),
    };
    const gid = f.groupId || null;

    SW.sheet({
      title: 'Save this split',
      body:
        '<p style="color:var(--muted);font-size:14.5px">Saved for ' +
          (gid ? esc(SW.ledger.groups[gid].name) : 'expenses outside a group') +
          ', so it is one tap next time.</p>' +
        '<div class="field" style="margin-top:12px">' +
          '<label for="preset-name">Name</label>' +
          '<input class="input" id="preset-name" type="text" maxlength="40" ' +
                 'placeholder="Rent, Bills, Weekend">' +
          '<div class="field-error" id="preset-error"></div>' +
        '</div>',
      confirm: 'Save',
      onOpen: function () { document.getElementById('preset-name').focus(); },
      onConfirm: async function (btn) {
        const name = document.getElementById('preset-name').value.trim();
        if (!name) { SW.setError('preset-error', 'Give it a name.'); return false; }

        SW.busy(btn, true);
        const { error } = await db.from('split_presets').insert({
          user_id: SW.user.id, group_id: gid, name: name,
          mode: mode, config: snapshot,
        });
        SW.busy(btn, false);
        if (error) {
          SW.setError('preset-error', /duplicate|unique/i.test(error.message)
            ? 'You already have one with that name here.' : error.message);
          return false;
        }

        await SW.refreshLedger();
        SW.toast('Saved as "' + name + '"', 'ok');
        return true;
      },
      onClose: function () { if (f) SW.openExpenseSheet({ keepState: true }); },
    });
  }

  function bind(attr, apply) {
    document.querySelectorAll('[' + attr + ']').forEach(function (input) {
      input.addEventListener('input', function () {
        const id = input.getAttribute(attr);
        apply(id, input.value);
        // Typing in the field we filled for you makes it yours again, so we
        // stop moving it under you.
        if (f.autofilled === id) f.autofilled = null;
        autofillRemainder(attr);
        updateDerived();
      });
    });
  }

  // Fill in the one figure that has to follow from the others. The rule
  // itself is SW.deriveBlank(); this reads the fields and writes the answer.
  function autofillRemainder(attr) {
    // Shares have no total to work back from, and adjust adds on top of an
    // equal base rather than dividing a total, so neither is derivable.
    const total = attr === 'data-exact' ? f.amountPaise
                : attr === 'data-percent' ? 100
                : 0;
    if (!total) return;

    const inputs = [].slice.call(document.querySelectorAll('[' + attr + ']'));
    const store = attr === 'data-exact' ? f.exact : f.percent;

    const answer = SW.deriveBlank(total, inputs.map(function (i) {
      const id = i.getAttribute(attr);
      return {
        id: id,
        value: store[id] || 0,
        filled: !!i.value.trim(),
        auto: id === f.autofilled,
      };
    }));
    if (!answer) return;

    const field = inputs.filter(function (i) {
      return i.getAttribute(attr) === answer.id;
    })[0];
    if (!field) return;

    store[answer.id] = answer.value;
    field.value = attr === 'data-exact' ? SW.rupees(answer.value) : String(answer.value);
    f.autofilled = answer.id;
  }

  // Switching mode carries the current numbers across rather than blanking
  // the screen, so a mode can be tried without losing the work.
  function seedMode(next) {
    const people = participants();
    const current = currentSplit().byUser;
    f.autofilled = null;

    if (next === 'exact') {
      people.forEach(function (id) { f.exact[id] = current[id] || 0; });
    } else if (next === 'percent') {
      const anySet = people.some(function (id) { return f.percent[id]; });
      if (!anySet && f.amountPaise > 0) {
        people.forEach(function (id) {
          f.percent[id] = Math.round(((current[id] || 0) / f.amountPaise) * 10000) / 100;
        });
      }
    } else if (next === 'shares') {
      const anySet = people.some(function (id) { return f.shares[id]; });
      if (!anySet) people.forEach(function (id) { f.shares[id] = 1; });
    }
    // 'equal' and 'adjust' start from their own defaults, which are already
    // "everyone in" and "no adjustments".
  }

  function updateDerived() {
    const result = currentSplit();

    document.querySelectorAll('.split-person').forEach(function (row) {
      const input = row.querySelector('[data-percent], [data-shares], [data-adjust]');
      if (!input) return;
      const id = input.getAttribute('data-percent') || input.getAttribute('data-shares') ||
                 input.getAttribute('data-adjust');
      const cell = row.querySelector('.sp-derived');
      if (cell) cell.textContent = SW.money(result.byUser[id] || 0);
    });

    const foot = document.querySelector('.split-foot');
    if (!foot) return;
    const state = foot.querySelector('.sf-state');
    state.className = 'sf-state ' + (result.valid ? 'is-ok' : 'is-off');
    state.textContent = result.message;
    foot.querySelector('.sf-total').textContent = result.hint ||
      (SW.money(result.assigned) + ' of ' + SW.money(f.amountPaise));
  }

  /* ======================= who is involved =========================== */

  // If a group's expenses are usually three ways excluding one person, open
  // that way rather than making them be unticked every single time.
  function applyUsualPeople(gid) {
    const usual = SW.usualPeopleFor(gid);
    if (!usual) return;
    const members = groupMembers(gid);
    members.forEach(function (id) {
      if (usual.indexOf(id) === -1) f.included[id] = false;
    });
  }

  // Each member picks their own starting split mode per group.
  function defaultModeFor(gid) {
    const mine = (SW.ledger.myMembership || {})[gid];
    const mode = mine && mine.default_split_mode;
    return SW.SPLIT_MODES.some(function (m) { return m.key === mode; }) ? mode : 'equal';
  }

  function openCategorySheet() {
    const derived = SW.categoryForEmoji(f.emoji);
    const chosen = f.category || derived;
    // Set when leaving for the new-category sheet, so onClose knows not to
    // put the expense form back yet.
    let goingToNew = false;

    SW.sheet({
      title: 'Category',
      rawBody:
        '<div class="split-blurb">Used by the charts and by any monthly cap. ' +
          'Left alone it follows the icon.</div>' +
        '<div class="opt-list">' +
          SW.categoryList().map(function (c) {
            return '<button type="button" class="opt' +
              (c.name === chosen ? ' is-on' : '') +
              '" data-cat="' + esc(c.name) + '">' + esc(c.name) +
              (c.name === derived ? ' · from the icon' : '') +
              (c.budget ? ' · capped at ' + SW.money(c.budget) : '') +
              '<svg class="tick" width="19" height="19" aria-hidden="true">' +
              '<use href="#ic-check"/></svg></button>';
          }).join('') +
        '</div>' +
        '<div style="padding:10px 16px 4px">' +
          '<button type="button" class="btn btn-ghost" data-newcat>' +
            '+ New category</button>' +
        '</div>',
      confirm: null,
      onOpen: function () {
        document.querySelector('.opt-list').addEventListener('click', function (e) {
          const b = e.target.closest('[data-cat]');
          if (!b) return;
          const name = b.getAttribute('data-cat');
          // Matching the icon's own category means no override is needed.
          f.category = (name === derived) ? null : name;
          SW.closeSheet();
        });

        const add = document.querySelector('[data-newcat]');
        if (add) add.addEventListener('click', function () {
          goingToNew = true;
          SW.closeSheet();
        });
      },
      onClose: function () {
        if (goingToNew) {
          goingToNew = false;
          // Made here, selected here: the whole point is not losing the form.
          return SW.addCategory(
            '',
            function (name) { f.category = (name === derived) ? null : name; },
            function () { if (f) SW.openExpenseSheet({ keepState: true }); }
          );
        }
        if (f) SW.openExpenseSheet({ keepState: true });
      },
    });
  }

  // The day a monthly rule lands on, as the form stands: the 1st, the last
  // day, or the day of the expense's own date.
  function repeatDay() {
    if (f.repeatAnchor === 'start') return SW.MONTH_START;
    if (f.repeatAnchor === 'end') return SW.MONTH_END;
    return parseInt(String(f.date).slice(8, 10), 10);
  }

  function repeatLabel() {
    return f.repeat === 'monthly'
      ? SW.repeatLabel('monthly', repeatDay())
      : SW.cadenceLabel(f.repeat);
  }

  // One tap, one list. Start and end of the month are monthly rules whose
  // day is a place in the month rather than a date: the end is the 31st,
  // which every month clamps to its own last day — 28 Feb, 30 Apr, 31 May.
  function openRepeatSheet() {
    const dateDay = parseInt(String(f.date).slice(8, 10), 10);
    const options = [
      { key: '', label: 'Never' },
      { key: 'weekly', label: SW.cadenceLabel('weekly') },
      { key: 'monthly', label: 'Every month on the ' + SW.ordinalDay(dateDay) },
      { key: 'monthly:start', label: 'Start of every month (the 1st)' },
      { key: 'monthly:end', label: 'End of every month (the last day)' },
      { key: 'yearly', label: SW.cadenceLabel('yearly') },
    ];
    const current = !f.repeat ? ''
      : f.repeat === 'monthly' && f.repeatAnchor ? 'monthly:' + f.repeatAnchor
      : f.repeat;

    SW.sheet({
      title: 'Repeats',
      rawBody:
        '<div class="split-blurb">The expense is added again on schedule, with ' +
          'the same people and the same split. A month in its name moves with ' +
          'it: rent named for August posts in September named for September. ' +
          'Change, pause or stop it from Account &rarr; Repeating expenses.</div>' +
        '<div class="opt-list">' + options.map(function (o) {
          return '<button type="button" class="opt' +
            (o.key === current ? ' is-on' : '') +
            '" data-cadence="' + o.key + '">' + esc(o.label) +
            '<svg class="tick" width="19" height="19" aria-hidden="true">' +
            '<use href="#ic-check"/></svg></button>';
        }).join('') + '</div>',
      confirm: null,
      onOpen: function () {
        document.querySelector('.opt-list').addEventListener('click', function (e) {
          const b = e.target.closest('[data-cadence]');
          if (!b) return;
          const parts = (b.getAttribute('data-cadence') || '').split(':');
          f.repeat = parts[0] || null;
          f.repeatAnchor = parts[1] || null;
          SW.closeSheet();
        });
      },
      onClose: function () { if (f) SW.openExpenseSheet({ keepState: true }); },
    });
  }

  function openNoteSheet() {
    SW.sheet({
      title: 'Note',
      rawBody:
        '<div class="sheet-body">' +
          '<textarea class="input" id="exp-f-note-text" rows="5" maxlength="500" ' +
                    'placeholder="Anything worth remembering about this one" ' +
                    'style="resize:vertical;line-height:1.5">' + esc(f.note || '') +
          '</textarea>' +
        '</div>',
      confirm: 'Save',
      onOpen: function () {
        const t = document.getElementById('exp-f-note-text');
        t.focus();
        t.setSelectionRange(t.value.length, t.value.length);
      },
      onConfirm: function () {
        f.note = document.getElementById('exp-f-note-text').value.trim();
        return true;
      },
      onClose: function () { if (f) SW.openExpenseSheet({ keepState: true }); },
    });
  }

  function groupMembers(gid) {
    const me = SW.ledger.me;
    const members = (SW.ledger.members[gid] || []).slice();
    if (members.indexOf(me) === -1) members.unshift(me);
    return members;
  }

  // Everyone an existing expense touches: the people who owe on it and the
  // people who paid for it.
  function peopleOn(e) {
    const seen = {};
    const out = [];
    function push(id) { if (id && !seen[id]) { seen[id] = true; out.push(id); } }
    push(SW.ledger.me);
    Object.keys(SW.paidMap(e)).forEach(push);
    (e.expense_splits || []).forEach(function (sp) { push(sp.user_id); });
    return out;
  }

  // Only returned when more than one person actually paid; a single payer is
  // represented by payerId alone.
  function payersOn(e) {
    const rows = e.expense_payers || [];
    if (rows.length < 2) return null;
    const out = {};
    rows.forEach(function (r) { out[r.user_id] = SW.toPaise(r.amount); });
    return out;
  }

  function pickRow(id, on, sub) {
    const p = SW.person(id);
    return '<button type="button" class="list-row" data-pick="' + esc(id) + '">' +
      SW.avatar(id, p.avatar_emoji) +
      '<span class="row-main">' +
        '<span class="row-title">' + esc(id === SW.ledger.me ? 'You' : p.full_name) + '</span>' +
        (sub ? '<span class="row-sub">' + esc(sub) + '</span>' : '') +
      '</span>' +
      '<span class="sp-check' + (on ? ' is-on' : '') + '">' +
        '<svg aria-hidden="true"><use href="#ic-check"/></svg></span>' +
    '</button>';
  }

  function openTargetPicker() {
    const me = SW.ledger.me;
    let groupId = f.groupId;
    let chosen = f.people.filter(function (id) { return id !== me; });
    let query = '';

    const groupIds = Object.keys(SW.ledger.groups).sort(function (a, b) {
      return SW.ledger.groups[a].name.localeCompare(SW.ledger.groups[b].name);
    });
    const friends = SW.ledger.friendIds.slice().sort(function (a, b) {
      return SW.person(a).full_name.localeCompare(SW.person(b).full_name);
    });

    SW.sheet({
      title: 'Split with',
      rawBody:
        '<div class="sheet-body" style="padding-bottom:4px">' +
          '<input class="input" id="pick-search" type="search" autocomplete="off" ' +
                 'placeholder="Search friends and groups" aria-label="Search people">' +
        '</div>' +
        '<div id="pick-list"></div>',
      confirm: 'Done',
      onOpen: function () {
        document.getElementById('pick-search').addEventListener('input', function () {
          query = this.value.trim().toLowerCase();
          paint();
        });
        document.getElementById('pick-list').addEventListener('click', function (e) {
          const b = e.target.closest('[data-pick]');
          if (!b) return;
          const id = b.getAttribute('data-pick');

          if (id.indexOf('g:') === 0) {
            // Picking a group replaces any individual selection: an expense
            // is either in a group or it is not.
            const gid = id.slice(2);
            groupId = (groupId === gid) ? null : gid;
            chosen = [];
          } else {
            groupId = null;
            const at = chosen.indexOf(id);
            if (at > -1) chosen.splice(at, 1);
            else chosen.push(id);
          }
          paint();
        });
        paint();
      },
      onConfirm: function () {
        if (groupId) {
          const changed = groupId !== f.groupId;
          f.groupId = groupId;
          f.people = groupMembers(groupId);
          if (changed) {
            f.mode = defaultModeFor(groupId);
            f.included = {};
            applyUsualPeople(groupId);
          }
        } else {
          f.groupId = null;
          f.people = [me].concat(chosen);
        }
        // The old payer or per-person amounts may name people who are no
        // longer involved, so start those over.
        if (f.people.indexOf(f.payerId) === -1) f.payerId = me;
        f.payers = null;
        f.included = {}; f.exact = {}; f.percent = {}; f.shares = {}; f.adjust = {}; f.autofilled = null;
        return true;
      },
      onClose: function () { if (f) SW.openExpenseSheet({ keepState: true }); },
    });

    function paint() {
      const host = document.getElementById('pick-list');
      const match = function (text) {
        return !query || String(text).toLowerCase().indexOf(query) > -1;
      };

      const gRows = groupIds.filter(function (gid) {
        return match(SW.ledger.groups[gid].name);
      }).map(function (gid) {
        const g = SW.ledger.groups[gid];
        const n = (SW.ledger.members[gid] || []).length;
        return '<button type="button" class="list-row" data-pick="g:' + esc(gid) + '">' +
          '<span class="avatar" style="background:var(--surface-2)">' + esc(g.emoji) + '</span>' +
          '<span class="row-main"><span class="row-title">' + esc(g.name) + '</span>' +
            '<span class="row-sub">' + n + (n === 1 ? ' person' : ' people') + '</span></span>' +
          '<span class="sp-check' + (groupId === gid ? ' is-on' : '') + '">' +
            '<svg aria-hidden="true"><use href="#ic-check"/></svg></span>' +
        '</button>';
      }).join('');

      const fRows = friends.filter(function (id) {
        const p = SW.person(id);
        return match(p.full_name) || match(p.email);
      }).map(function (id) {
        return pickRow(id, chosen.indexOf(id) > -1, SW.person(id).email);
      }).join('');

      host.innerHTML =
        (gRows ? '<div class="card-head">Groups</div>' + gRows : '') +
        (fRows ? '<div class="card-head">Friends</div>' + fRows : '') +
        (!gRows && !fRows
          ? '<div class="search-hint">Nothing matches that.</div>'
          : '') +
        '<div class="split-foot" style="border-top:1px solid var(--line)">' +
          '<span class="sf-state ' + (groupId || chosen.length ? 'is-ok' : 'is-off') + '">' +
            (groupId ? 'All of ' + esc(SW.ledger.groups[groupId].name)
                     : (chosen.length
                         ? chosen.length + (chosen.length === 1 ? ' person' : ' people') + ' plus you'
                         : 'Just you')) +
          '</span>' +
          '<span class="sf-total">' +
            (groupId ? (SW.ledger.members[groupId] || []).length : chosen.length + 1) +
            ' in the split</span>' +
        '</div>';
    }
  }

  /* ======================= who paid ================================== */

  function openPayerPicker() {
    const me = SW.ledger.me;
    const people = participants();
    let multiple = !!f.payers;
    let single = f.payerId;
    let amounts = {};
    people.forEach(function (id) {
      amounts[id] = (f.payers && f.payers[id]) || 0;
    });

    SW.sheet({
      title: 'Who paid',
      rawBody: '<div id="payer-list"></div>',
      confirm: 'Done',
      onOpen: function () {
        const host = document.getElementById('payer-list');

        host.addEventListener('click', function (e) {
          const b = e.target.closest('[data-pick]');
          if (b) {
            const id = b.getAttribute('data-pick');
            if (id === '__multi') {
              multiple = true;
              // Seed with the single payer covering everything, so the
              // amounts already add up when the screen opens.
              const seeded = Object.keys(amounts).some(function (k) { return amounts[k] > 0; });
              if (!seeded) amounts[single] = f.amountPaise;
            } else {
              multiple = false;
              single = id;
            }
            paint();
          }
        });

        host.addEventListener('input', function (e) {
          const input = e.target.closest('[data-paid]');
          if (!input) return;
          amounts[input.getAttribute('data-paid')] = parseAmount(input.value);
          foot();
        });

        paint();
      },
      onConfirm: function () {
        if (!multiple) {
          f.payerId = single;
          f.payers = null;
          return true;
        }
        const total = people.reduce(function (t, id) {
          return t + Math.max(0, amounts[id] || 0);
        }, 0);
        if (total !== f.amountPaise) {
          SW.toast(total < f.amountPaise
            ? SW.money(f.amountPaise - total) + ' still unaccounted for'
            : SW.money(total - f.amountPaise) + ' more than the total', 'error');
          return false;
        }
        const kept = {};
        people.forEach(function (id) { if (amounts[id] > 0) kept[id] = amounts[id]; });
        // One payer after all, so store it the simple way.
        const ids = Object.keys(kept);
        if (ids.length < 2) {
          f.payerId = ids[0] || me;
          f.payers = null;
        } else {
          f.payers = kept;
          f.payerId = ids.reduce(function (a, b) { return kept[a] >= kept[b] ? a : b; });
        }
        return true;
      },
      onClose: function () { if (f) SW.openExpenseSheet({ keepState: true }); },
    });

    function paint() {
      const host = document.getElementById('payer-list');
      host.innerHTML = multiple
        ? '<div class="split-blurb">Enter what each person actually put in.</div>' +
          '<div class="split-list">' +
            people.map(function (id) {
              const p = SW.person(id);
              return '<div class="split-person">' +
                SW.avatar(id, p.avatar_emoji) +
                '<span class="sp-name">' +
                  esc(id === me ? 'You' : p.full_name) + '</span>' +
                '<span class="sp-amount"><span class="cur">₹</span>' +
                '<input type="text" inputmode="decimal" data-paid="' + esc(id) + '" ' +
                'value="' + (amounts[id] ? SW.rupees(amounts[id]) : '') + '" ' +
                'placeholder="0.00" aria-label="Paid by ' + esc(p.full_name) + '"></span>' +
              '</div>';
            }).join('') +
          '</div>' +
          '<div class="split-foot" id="payer-foot"></div>' +
          '<div style="padding:10px 14px 0">' +
            '<button type="button" class="btn-text" data-pick="' + esc(single) +
              '">Back to a single payer</button></div>'
        : '<div class="list">' +
            people.map(function (id) { return pickRow(id, id === single, null); }).join('') +
            '<button type="button" class="list-row" data-pick="__multi">' +
              '<span class="avatar" style="background:var(--surface-2)">👥</span>' +
              '<span class="row-main"><span class="row-title">Multiple people</span>' +
                '<span class="row-sub">Split the payment too</span></span>' +
              '<svg class="chev" width="17" height="17" aria-hidden="true">' +
                '<use href="#ic-chev"/></svg>' +
            '</button>' +
          '</div>';
      if (multiple) foot();
    }

    function foot() {
      const el = document.getElementById('payer-foot');
      if (!el) return;
      const total = people.reduce(function (t, id) {
        return t + Math.max(0, amounts[id] || 0);
      }, 0);
      const diff = f.amountPaise - total;
      el.innerHTML =
        '<span class="sf-state ' + (diff === 0 && total > 0 ? 'is-ok' : 'is-off') + '">' +
          (f.amountPaise === 0 ? 'Enter the amount first'
            : (diff === 0 ? 'Adds up'
              : (diff > 0 ? SW.money(diff) + ' left' : SW.money(diff) + ' over'))) +
        '</span>' +
        '<span class="sf-total">' + SW.money(total) + ' of ' +
          SW.money(f.amountPaise) + '</span>';
    }
  }

  /* ======================= emoji sub-sheet ============================ */

  function openEmojiPicker() {
    // Closing this sheet for ANY reason returns to the form. Picking an
    // emoji just sets it and closes, so there is one path back rather than
    // two that could both fire and open the form twice.
    SW.sheet({
      title: 'Pick an icon',
      rawBody: SW.EMOJI_GROUPS.map(function (g) {
        return '<div class="card-head">' + esc(g.label) + '</div>' +
               '<div class="emoji-grid">' + g.items.map(function (e) {
                 return '<button type="button" data-pick="' + esc(e) + '"' +
                        (e === f.emoji ? ' class="is-on"' : '') + '>' + e + '</button>';
               }).join('') + '</div>';
      }).join(''),
      confirm: null,
      cancel: 'Back',
      onOpen: function () {
        document.getElementById('sheet-content').addEventListener('click', function (e) {
          const b = e.target.closest('[data-pick]');
          if (!b) return;
          f.emoji = b.getAttribute('data-pick');
          f.emojiManual = true;
          SW.closeSheet();
        });
      },
      onClose: function () {
        if (f) SW.openExpenseSheet({ keepState: true });
      },
    });
  }

  /* ======================= saving ===================================== */

  async function save(btn) {
    SW.setError('exp-f-error', '');

    if (f.amountPaise <= 0) {
      return fail('Enter an amount greater than zero.');
    }
    if (!f.description.trim()) {
      return fail('Add a short description.');
    }

    const people = participants();
    if (!people.length) {
      return fail('There is nobody to split this with.');
    }

    const result = currentSplit();
    if (!result.valid) return fail(result.message + '.');

    if (f.payers) {
      const paid = Object.keys(f.payers).reduce(function (t, id) {
        return t + Math.max(0, f.payers[id]);
      }, 0);
      if (paid !== f.amountPaise) {
        const diff = f.amountPaise - paid;
        return fail(diff > 0
          ? SW.money(diff) + ' of the payments is unaccounted for.'
          : 'The payments add up to ' + SW.money(diff) + ' more than the total.');
      }
    }

    // Anyone on zero is simply not part of this expense, so they are left
    // off it rather than recorded as owing nothing.
    const split = {};
    people.forEach(function (id) {
      if (result.byUser[id] > 0) split[id] = result.byUser[id];
    });
    if (!Object.keys(split).length) {
      return fail('Nobody has been given a share yet.');
    }

    // The same amount, on the same day, between the same people, is usually
    // one bill entered twice — often by two people. Ask once; pressing the
    // button again adds it anyway. Edits are not checked, and neither are
    // repeating rules, whose whole point is the same amount again.
    if (!f.id) {
      const shape = [f.amountPaise, f.date, f.groupId || '', people.slice().sort().join(',')].join('|');
      const twin = f.dupAccepted === shape ? null : SW.findDuplicate(SW.ledger, {
        amountPaise: f.amountPaise, date: f.date, groupId: f.groupId, people: people,
      });
      if (twin) {
        f.dupAccepted = shape;
        const by = twin.created_by === SW.ledger.me ? 'you'
          : (SW.person(twin.created_by).full_name || 'someone').split(' ')[0];
        btn.textContent = 'Add it anyway';
        return fail('Already added? ' + SW.money(f.amountPaise) + ' · "' +
          (twin.description || 'an expense') + '" on the same day, with the same people' +
          (twin.pending ? ', waiting to sync' : ', added by ' + by) +
          '. Press Add it anyway if this is a second one.');
      }
    }

    SW.busy(btn, true);
    try {
      const args = {
        p_amount: SW.rupees(f.amountPaise),
        p_description: f.description.trim(),
        p_splits: SW.splitsPayload(split),
        p_payer_id: f.payerId,
        p_emoji: f.emoji,
        // Follows the icon unless it was set by hand, so the picker and the
        // charts can never disagree about what counts as groceries.
        p_category: f.category || SW.categoryForEmoji(f.emoji),
        p_split_mode: f.mode,
        p_expense_date: f.date,
        p_notes: f.note || null,
        // undefined means "leave whatever is stored alone"; the RPC only
        // touches it when something is sent. An edit that never opened the
        // itemiser must not discard it.
        p_items: f.items === undefined ? undefined : (f.items || []),
        // Omitted entirely for the ordinary one-payer case; the RPC then
        // treats the single payer as having covered the whole amount.
        p_payers: f.payers
          ? Object.keys(f.payers)
              .filter(function (id) { return f.payers[id] > 0; })
              .map(function (id) {
                return { user_id: id, amount: SW.rupees(f.payers[id]) };
              })
          : null,
      };

      // Always sent, for both create and update: null means the expense is
      // not in a group. Editing the target therefore actually moves it.
      args.p_group_id = f.groupId || null;

      let error;
      if (f.id) {
        args.p_expense_id = f.id;
        ({ error } = await db.rpc('update_expense', args));
      } else {
        ({ error } = await db.rpc('create_expense', args));
      }

      // No connection: hold it, show it, send it later. Editing an existing
      // expense is not queued — merging two offline edits of the same row is
      // a problem worth not having.
      if (error && !f.id && SW.isOfflineError && SW.isOfflineError(error) && SW.outbox) {
        const optimistic = {
          group_id: args.p_group_id || null,
          payer_id: f.payerId,
          amount: args.p_amount,
          description: args.p_description,
          emoji: f.emoji,
          category: args.p_category,
          split_mode: f.mode,
          notes: f.note || null,
          expense_date: f.date,
          created_at: new Date().toISOString(),
          created_by: SW.user.id,
          expense_splits: args.p_splits.map(function (x) {
            return { user_id: x.user_id, amount: x.amount };
          }),
          expense_payers: (args.p_payers || [{ user_id: f.payerId, amount: args.p_amount }]),
          pending: true,
        };

        await SW.outbox.add('create_expense', args, optimistic);
        SW.ledger.expenses.unshift(optimistic);
        SW.bumpLedger();
        SW.recompute();
        SW.toast('Saved on this phone — it will sync when you reconnect', 'ok');
        f = null;
        return true;
      }

      if (error) throw error;

      const repeat = (!f.id && f.repeat) ? await createRepeat(args) : null;

      await SW.refreshLedger();
      if (SW.refreshUnread) SW.refreshUnread();
      // Naming the next one says the month in its title has moved on, which
      // would otherwise first be noticed a month from now.
      // A repeat that failed has already said so; do not talk over it.
      if (f.id || !f.repeat || repeat) {
        SW.toast(f.id
          ? 'Expense updated'
          : (repeat ? 'Added. Next: ' + repeat.description + ', ' +
                      SW.formatDate(repeat.next_run)
                    : 'Expense added'), 'ok');
      }
      f = null;
      return true;
    } catch (err) {
      SW.busy(btn, false);
      return fail(err.message || String(err));
    }

    function fail(message) {
      SW.busy(btn, false);
      SW.setError('exp-f-error', message);
      return false;
    }
  }

  // The rule posts the NEXT one; today's was just created directly. Its
  // title is the next one's too — see SW.firstRepeat for why that matters.
  async function createRepeat(args) {
    const first = SW.firstRepeat(f.date, f.repeat,
      f.repeat === 'monthly' ? f.repeatAnchor : null, args.p_description);
    const { error } = await db.from('recurring_expenses').insert({
      group_id: args.p_group_id || null,
      payer_id: f.payerId,
      amount: args.p_amount,
      description: first.description,
      emoji: f.emoji,
      category: args.p_category,
      split_mode: f.mode,
      splits: args.p_splits,
      payers: args.p_payers,
      notes: f.note || null,
      cadence: f.repeat,
      day_of_month: first.day_of_month,
      next_run: first.next_run,
      created_by: SW.user.id,
    });
    if (error) {
      SW.toast('Saved, but the repeat did not: ' + error.message, 'error');
      return null;
    }
    return first;
  }

  /* ======================= one expense's page ========================= */

  SW.currentExpenseId = null;

  function findExpense(id) {
    if (!SW.ledger) return null;
    return SW.ledger.expenses.find(function (e) { return e.id === id; }) || null;
  }

  function fromExpense(e) {
    const paise = SW.toPaise(e.amount);
    const exact = {};
    const included = {};
    const percent = {};

    (e.expense_splits || []).forEach(function (sp) {
      exact[sp.user_id] = SW.toPaise(sp.amount);
      percent[sp.user_id] = paise
        ? Math.round((SW.toPaise(sp.amount) / paise) * 10000) / 100
        : 0;
    });

    // An absent entry counts as included, so anyone deliberately left off
    // the expense has to be marked false explicitly — otherwise editing it
    // would quietly put them back in and change everyone's share.
    peopleOn(e).forEach(function (id) {
      included[id] = (e.expense_splits || []).some(function (sp) {
        return sp.user_id === id;
      });
    });

    // Only the amounts are stored, not the shares or adjustments that
    // produced them. Percentages can be derived back exactly enough; shares
    // and adjustments cannot, so those open as exact amounts — which
    // preserves the money rather than silently re-deriving a different split.
    let mode = e.split_mode || 'equal';
    if (mode === 'shares' || mode === 'adjust') mode = 'exact';

    return {
      id: e.id,
      amountPaise: paise,
      amountText: SW.rupees(paise),
      description: e.description,
      emoji: e.emoji || '🧾',
      emojiManual: true,
      date: e.expense_date,
      groupId: e.group_id || null,
      people: peopleOn(e),
      payerId: e.payer_id,
      payers: payersOn(e),
      mode: mode,
      category: (e.category && e.category !== 'general') ? e.category : null,
      included: included,
      exact: exact,
      percent: percent,
      shares: {},
      adjust: {},
      note: e.notes || '',
      // Carried onto the form so the itemiser reopens where it left off, and
      // so an edit that never touches it sends nothing and leaves it alone.
      items: Array.isArray(e.items) ? e.items : undefined,
    };
  }

  SW.renderExpenseDetail = function (id) {
    SW.currentExpenseId = id;
    if (!SW.ledger) return;

    const e = findExpense(id);
    const missing = document.getElementById('exp-missing');
    const bar = document.querySelector('[data-view="expense-detail"] .detail-bar');

    if (!e) {
      missing.hidden = false;
      document.getElementById('exp-share').hidden = true;
      document.getElementById('exp-splits').innerHTML = '';
      document.getElementById('exp-desc').textContent = '';
      document.getElementById('exp-amount').textContent = '';
      document.getElementById('exp-meta').textContent = '';
      document.getElementById('exp-emoji').textContent = '🤷';
      if (bar) bar.hidden = true;
      document.getElementById('exp-added').textContent = '';
      document.querySelector('.comment-form').hidden = true;
      document.getElementById('exp-comments').innerHTML = '';
      document.getElementById('exp-history').innerHTML = '';
      return;
    }
    missing.hidden = true;
    if (bar) bar.hidden = false;
    document.querySelector('.comment-form').hidden = false;
    loadComments(id);
    loadHistory(id);

    const me = SW.ledger.me;
    const total = SW.toPaise(e.amount);
    const splits = e.expense_splits || [];
    const mine = splits.find(function (s) { return s.user_id === me; });
    const minePaise = mine ? SW.toPaise(mine.amount) : 0;
    const payer = SW.person(e.payer_id);
    const group = e.group_id ? SW.ledger.groups[e.group_id] : null;

    document.getElementById('exp-emoji').textContent = e.emoji || '🧾';
    document.getElementById('exp-desc').textContent = e.description;
    document.getElementById('exp-amount').innerHTML = SW.money(total) +
      (e.pending ? '<span class="pending-tag">not synced</span>' : '');
    const paid = SW.paidMap(e);
    const payerIds = Object.keys(paid);
    const paidLabel = payerIds.length > 1
      ? payerIds.length + ' people paid'
      : (e.payer_id === me ? 'You paid' : payer.full_name + ' paid');

    document.getElementById('exp-meta').textContent =
      paidLabel + ' · ' + SW.formatDate(e.expense_date) +
      (group ? ' · ' + group.name : ' · not in a group');

    // What this expense means for me specifically.
    const share = document.getElementById('exp-share');
    const label = document.getElementById('exp-share-label');
    const value = document.getElementById('exp-share-value');
    share.hidden = false;

    if (e.payer_id === me) {
      const lent = total - minePaise;
      share.className = 'exp-your-share ' + (lent > 0 ? 'is-owed' : 'is-flat');
      label.textContent = lent > 0 ? 'You lent' : 'Your share';
      value.textContent = SW.money(lent > 0 ? lent : minePaise);
    } else if (mine) {
      share.className = 'exp-your-share is-owe';
      label.textContent = 'You owe ' + payer.full_name;
      value.textContent = SW.money(minePaise);
    } else {
      share.className = 'exp-your-share is-flat';
      label.textContent = 'You are not in this split';
      value.textContent = '—';
    }

    const addedBy = e.created_by === me ? 'You' : SW.person(e.created_by).full_name;
    const addedOn = e.created_at
      ? new Date(e.created_at).toLocaleDateString('en-IN',
          { day: 'numeric', month: 'long', year: 'numeric' })
      : null;
    document.getElementById('exp-added').textContent = addedOn
      ? 'Added by ' + addedBy + ' on ' + addedOn
      : 'Added by ' + addedBy;

    // The itemised breakdown, if this expense was scanned.
    // The itemisation, if there is one. Read-only here; editing goes through
  // the form, where reassigning a line recomputes everybody's share.
  const itemsEl = document.getElementById('exp-items');
  if (itemsEl) {
    const items = Array.isArray(e.items) ? e.items : [];
    itemsEl.hidden = !items.length;
    if (items.length) {
      itemsEl.innerHTML =
        '<div class="card-head">What was in it</div>' +
        items.map(function (r) {
          const who = (r.who || []).map(function (id) {
            return id === SW.ledger.me ? 'you' : SW.person(id).full_name.split(' ')[0];
          });
          return '<div class="set-row" style="cursor:default">' +
            '<span class="grow">' +
              '<span class="set-title">' + esc(r.name) +
                (r.qty > 1 ? ' ×' + r.qty : '') + '</span>' +
              '<span class="set-sub">' +
                (r.kind === 'fee'
                  ? 'shared out by what each person ordered'
                  : (who.length ? esc(who.join(', ')) : 'nobody')) +
              '</span></span>' +
            '<span class="set-title" style="flex:none">' +
              SW.money(r.totalPaise) + '</span>' +
          '</div>';
        }).join('');
    }
  }

  const noteEl = document.getElementById('exp-note');
    if (e.notes) {
      noteEl.textContent = e.notes;
      noteEl.hidden = false;
    } else {
      noteEl.hidden = true;
    }

    // Someone can pay without owing anything, so show every payer too.
    const shown = splits.slice();
    payerIds.forEach(function (id) {
      if (!shown.some(function (x) { return x.user_id === id; })) {
        shown.push({ user_id: id, amount: '0.00' });
      }
    });

    document.getElementById('exp-splits').innerHTML = shown
      .sort(function (a, b) { return SW.toPaise(b.amount) - SW.toPaise(a.amount); })
      .map(function (s) {
        const p = SW.person(s.user_id);
        const name = (s.user_id === me ? 'You' : p.full_name);
        return '<div class="list-row" style="cursor:default">' +
          SW.avatar(s.user_id, p.avatar_emoji) +
          '<span class="row-main"><span class="row-title">' + esc(name) + '</span>' +
            (paid[s.user_id]
              ? '<span class="row-sub">paid ' + SW.money(paid[s.user_id]) + '</span>' : '') +
          '</span>' +
          '<span class="row-amount"><span class="val" style="color:var(--text)">' +
            SW.money(SW.toPaise(s.amount)) + '</span></span>' +
        '</div>';
      }).join('');
  };

  /* ======================= comments ================================== */

  function commentTime(iso) {
    const secs = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (secs < 60) return 'just now';
    if (secs < 3600) return Math.floor(secs / 60) + 'm';
    if (secs < 86400) return Math.floor(secs / 3600) + 'h';
    if (secs < 604800) return Math.floor(secs / 86400) + 'd';
    return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  async function loadComments(expenseId) {
    const host = document.getElementById('exp-comments');
    if (!host) return;

    const { data, error } = await db
      .from('expense_comments')
      .select('id, author_id, body, created_at')
      .eq('expense_id', expenseId)
      .order('created_at', { ascending: true });

    // Guard against a slow response landing after the user has moved on.
    if (SW.currentExpenseId !== expenseId) return;

    if (error) {
      host.innerHTML = '<div class="comments-empty">Could not load comments.</div>';
      return;
    }
    if (!data.length) {
      host.innerHTML = '<div class="comments-empty">No comments yet. ' +
        'Useful for explaining what a share actually covered.</div>';
      return;
    }

    const me = SW.ledger.me;
    host.innerHTML = data.map(function (c) {
      const p = SW.person(c.author_id);
      return '<div class="comment">' +
        SW.avatar(c.author_id, p.avatar_emoji) +
        '<span class="comment-body">' +
          '<span class="comment-who">' +
            esc(c.author_id === me ? 'You' : p.full_name) +
            '<time datetime="' + esc(c.created_at) + '">' +
              esc(commentTime(c.created_at)) + '</time>' +
          '</span>' +
          '<span class="comment-text">' + esc(c.body) + '</span>' +
        '</span>' +
        (c.author_id === me
          ? '<button type="button" class="comment-del" data-comment="' + esc(c.id) +
            '" aria-label="Delete this comment">&times;</button>'
          : '') +
      '</div>';
    }).join('');
  }

  document.getElementById('exp-comments').addEventListener('click', async function (e) {
    const b = e.target.closest('[data-comment]');
    if (!b) return;
    const id = b.getAttribute('data-comment');
    const { error } = await db.from('expense_comments').delete().eq('id', id);
    if (error) return SW.toast(error.message, 'error');
    loadComments(SW.currentExpenseId);
  });

  async function postComment() {
    const input = document.getElementById('exp-comment-text');
    const btn = document.getElementById('exp-comment-send');
    const body = input.value.trim();
    if (!body) return;

    SW.busy(btn, true);
    const { error } = await db.from('expense_comments').insert({
      expense_id: SW.currentExpenseId,
      author_id: SW.user.id,
      body: body,
    });
    SW.busy(btn, false);

    if (error) return SW.toast(error.message, 'error');
    input.value = '';
    loadComments(SW.currentExpenseId);
  }

  document.getElementById('exp-comment-send').addEventListener('click', postComment);
  document.getElementById('exp-comment-text').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); postComment(); }
  });

  /* ======================= what changed ============================== */

  const FIELD_LABEL = {
    amount: 'Amount', description: 'Description', payer: 'Paid by',
    group: 'Group', date: 'Date', split: 'Split',
  };

  function describe(field, change) {
    const from = change.from;
    const to = change.to;

    if (field === 'amount') {
      return '<b>Amount</b> <del>' + SW.money(SW.toPaise(from)) + '</del> → <b>' +
        SW.money(SW.toPaise(to)) + '</b>';
    }
    if (field === 'payer') {
      return '<b>Paid by</b> <del>' + esc(SW.person(from).full_name) + '</del> → <b>' +
        esc(SW.person(to).full_name) + '</b>';
    }
    if (field === 'group') {
      const name = function (g) {
        return g ? ((SW.ledger.groups[g] || {}).name || 'a group') : 'no group';
      };
      return '<b>Group</b> <del>' + esc(name(from)) + '</del> → <b>' +
        esc(name(to)) + '</b>';
    }
    if (field === 'date') {
      return '<b>Date</b> <del>' + esc(SW.formatDate(from)) + '</del> → <b>' +
        esc(SW.formatDate(to)) + '</b>';
    }
    return '<b>' + esc(FIELD_LABEL[field] || field) + '</b> <del>' +
      esc(String(from)) + '</del> → <b>' + esc(String(to)) + '</b>';
  }

  async function loadHistory(expenseId) {
    const host = document.getElementById('exp-history');
    if (!host) return;
    host.innerHTML = '';

    const { data, error } = await db
      .from('expense_history')
      .select('id, actor_id, changed_at, changes')
      .eq('expense_id', expenseId)
      .order('changed_at', { ascending: false })
      .limit(20);

    if (error || !data || !data.length) return;
    if (SW.currentExpenseId !== expenseId) return;

    host.innerHTML =
      '<div class="section-label">What changed</div>' +
      '<div class="history">' + data.map(function (h) {
        const who = h.actor_id === SW.ledger.me ? 'You' : SW.person(h.actor_id).full_name;
        const when = new Date(h.changed_at).toLocaleDateString('en-IN',
          { day: 'numeric', month: 'short' });
        const lines = Object.keys(h.changes || {}).map(function (field) {
          return describe(field, h.changes[field]);
        });
        return '<div class="history-row">' +
          '<span class="history-when">' + esc(when) + '</span>' +
          '<span class="history-what">' + esc(who) + ' changed ' +
            lines.join('<br>') + '</span>' +
        '</div>';
      }).join('') + '</div>';
  }

  SW.viewHooks['expense-detail'] = function (param) { SW.renderExpenseDetail(param); };

  /* ======================= detail actions ============================= */

  document.getElementById('exp-back').addEventListener('click', function () {
    if (history.length > 1) history.back();
    else SW.navigate('friends');
  });
  document.getElementById('exp-missing-back').addEventListener('click', function () {
    SW.navigate('friends');
  });

  document.getElementById('exp-edit').addEventListener('click', function () {
    SW.openExpenseSheet({ expenseId: SW.currentExpenseId });
  });

  document.getElementById('exp-delete').addEventListener('click', async function () {
    const id = SW.currentExpenseId;
    const e = findExpense(id);
    if (!e) return;

    // Marked rather than removed, so the five-second undo is a convenience
    // and not the only chance to change your mind — it sits in the trash for
    // thirty days either way.
    const { error } = await db.rpc('set_expense_deleted', {
      p_expense_id: id, p_deleted: true,
    });
    if (error) return SW.toast(error.message, 'error');

    await SW.refreshLedger();
    if (history.length > 1) history.back();
    else SW.navigate('friends');

    SW.toastAction(
      'Deleted "' + e.description + '"',
      'Undo',
      async function () {
        const undo = await db.rpc('set_expense_deleted', {
          p_expense_id: id, p_deleted: false,
        });
        if (undo.error) return SW.toast(undo.error.message, 'error');
        await SW.refreshLedger();
        SW.toast('Restored', 'ok');
      },
      null,
      6000
    );
  });

  /* ======================= entry points =============================== */

  document.getElementById('fab').addEventListener('click', function () {
    const view = SW.activeView();
    if (view === 'friend-detail') return SW.openExpenseSheet({ friendId: SW.currentFriendId });
    if (view === 'group-detail') return SW.openExpenseSheet({ groupId: SW.currentGroupId });
    SW.openExpenseSheet({});
  });
})();
