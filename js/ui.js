// ---------------------------------------------------------------------------
//  Screens, toasts, form plumbing
// ---------------------------------------------------------------------------

window.SW = window.SW || {};

(function () {
  const SCREENS = ['login', 'signup', 'verify', 'forgot', 'forgot-sent', 'reset',
                   'lock', 'app'];

  /* ---- screens --------------------------------------------------------- */

  SW.currentScreen = null;

  SW.show = function (name) {
    if (!SCREENS.includes(name)) name = 'login';
    SCREENS.forEach(function (s) {
      const el = document.querySelector('[data-screen="' + s + '"]');
      if (el) el.classList.toggle('is-active', s === name);
    });
    SW.currentScreen = name;
    window.scrollTo(0, 0);

    // Move focus to the screen's first real input so a keyboard or screen
    // reader user is not left behind on the previous screen.
    const focusTarget = document.querySelector(
      '[data-screen="' + name + '"] input:not([type=hidden])'
    );
    if (focusTarget && !SW.isTouch) focusTarget.focus();
  };

  SW.isTouch = window.matchMedia('(hover: none)').matches;

  SW.hideBoot = function () {
    const boot = document.getElementById('boot');
    if (!boot) return;
    boot.classList.add('is-hidden');
    setTimeout(function () { boot.remove(); }, 300);
  };

  /* ---- toasts ---------------------------------------------------------- */

  SW.toast = function (message, kind) {
    const host = document.getElementById('toast-host');
    if (!host) return;

    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' toast-' + kind : '');
    el.textContent = message;
    host.appendChild(el);

    const life = kind === 'error' ? 5200 : 3200;
    setTimeout(function () {
      el.classList.add('is-out');
      setTimeout(function () { el.remove(); }, 220);
    }, life);
  };

  // A toast carrying one action, used for undo. The destructive work is
  // deferred until the toast expires, so undo cancels rather than reverses —
  // nothing has to be reconstructed, and no notifications get re-sent.
  SW.toastAction = function (message, actionLabel, onAction, onExpire, ms) {
    const host = document.getElementById('toast-host');
    if (!host) return;

    const el = document.createElement('div');
    el.className = 'toast';

    const text = document.createElement('span');
    text.textContent = message;
    el.appendChild(text);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = actionLabel;
    el.appendChild(btn);

    host.appendChild(el);

    let settled = false;
    function dismiss() {
      el.classList.add('is-out');
      setTimeout(function () { el.remove(); }, 220);
    }

    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      dismiss();
      if (onExpire) onExpire();
    }, ms || 5000);

    btn.addEventListener('click', function () {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      dismiss();
      if (onAction) onAction();
    });
  };

  /* ---- buttons --------------------------------------------------------- */

  SW.busy = function (btn, on) {
    if (!btn) return;
    btn.classList.toggle('is-loading', !!on);
    btn.disabled = !!on;
  };

  /* ---- amount fields --------------------------------------------------- */

  // A phone's number pad has digits and a point but no + − × ÷, and a
  // letter keyboard lets letters in. So the field asks for the number pad,
  // and these four keys sit under it to make a sum with.
  SW.amountKeysHtml = function () {
    return '<span class="calc-keys" role="group" aria-label="Add a sign">' +
      [['+', 'plus'], ['-', 'minus'], ['*', 'times'], ['/', 'divided by']]
        .map(function (k) {
          return '<button type="button" data-calc-key="' + k[0] + '" ' +
            'aria-label="' + k[1] + '">' +
            ({ '+': '+', '-': '−', '*': '×', '/': '÷' })[k[0]] + '</button>';
        }).join('') +
      '</span>';
  };

  // Call before the field's own input listener, so that listener only ever
  // sees what survived. Whatever is typed or pasted is cut down to digits,
  // a point and + - * / ( ), keeping the caret where the person left it.
  //
  // While a sign key is being pressed the field carries data-keep-sum, so a
  // blur handler that settles a sum into its total can leave it alone.
  SW.wireAmountInput = function (input, keys) {
    if (!input) return;
    input.setAttribute('inputmode', 'decimal');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');

    input.addEventListener('input', function () {
      const raw = input.value;
      const clean = SW.cleanAmountText(raw);
      if (clean === raw) return;
      const at = input.selectionStart == null
        ? clean.length
        : SW.cleanAmountText(raw.slice(0, input.selectionStart)).length;
      input.value = clean;
      try { input.setSelectionRange(at, at); } catch (e) { /* not focused */ }
    });

    if (!keys) return;
    keys.addEventListener('pointerdown', function (e) {
      if (!e.target.closest('[data-calc-key]')) return;
      // Keeps the focus, and the keyboard, on the field.
      e.preventDefault();
      input.setAttribute('data-keep-sum', '1');
    });
    keys.addEventListener('click', function (e) {
      const b = e.target.closest('[data-calc-key]');
      if (!b) return;
      const key = b.getAttribute('data-calc-key');
      const v = input.value;
      const s = input.selectionStart == null ? v.length : input.selectionStart;
      const end = input.selectionEnd == null ? v.length : input.selectionEnd;
      input.value = v.slice(0, s) + key + v.slice(end);
      input.focus();
      try { input.setSelectionRange(s + 1, s + 1); } catch (err) { /* ignore */ }
      input.removeAttribute('data-keep-sum');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  /* ---- field errors ---------------------------------------------------- */

  SW.setError = function (id, message) {
    const el = document.getElementById(id);
    if (el) el.textContent = message || '';
  };

  SW.markInvalid = function (input, invalid) {
    if (input) input.setAttribute('aria-invalid', invalid ? 'true' : 'false');
  };

  SW.clearInvalid = function (form) {
    form.querySelectorAll('[aria-invalid="true"]').forEach(function (i) {
      i.setAttribute('aria-invalid', 'false');
    });
  };

  /* ---- validation ------------------------------------------------------ */

  // Deliberately loose. The authoritative check is the confirmation email
  // actually arriving; a strict regex only rejects valid addresses.
  SW.isEmail = function (v) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(v).trim());
  };

  SW.MIN_PASSWORD = 8;

  /* ---- surfacing failures ---------------------------------------------- */

  // On a phone there is no console, so an uncaught error is completely
  // silent: the button simply does nothing and the user has no idea why.
  // This is deliberately plain rather than pretty — it is a bug report.
  let lastShown = 0;

  function surface(what, detail) {
    const now = Date.now();
    // One error usually cascades; do not bury the screen in toasts.
    if (now - lastShown < 4000) return;
    lastShown = now;

    if (SW.toast) SW.toast(what + ' — ' + detail, 'error');
    else {
      const el = document.createElement('div');
      el.style.cssText = 'position:fixed;left:8px;right:8px;bottom:8px;z-index:999;' +
        'background:#7f1d1d;color:#fff;padding:10px 12px;border-radius:8px;' +
        'font:600 13px/1.4 system-ui;';
      el.textContent = what + ' — ' + detail;
      document.body.appendChild(el);
    }
  }

  // ---- reporting a failure so it outlives the toast ------------------
  //
  // A toast tells whoever is holding the phone; this tells whoever has to
  // fix it. Best effort throughout: a failure to report a failure must
  // never itself become a failure, and there is a per-user cap in the
  // schema so a throwing render loop cannot write thousands of rows.
  const reported = {};

  // Browser extensions run in the page and throw in the page, so their
  // failures arrive at our handlers looking like ours. One wrapping fetch
  // filled the Failures tab with "Cannot read properties of undefined
  // (reading 'M_ID')" from files that do not exist in this repo. A report we
  // cannot act on is worse than no report: it buries the ones we can.
  const OUR_FILES = /^(app|index|charthover|theme|config|db|outbox|image|ui|auth|balances|shell|emoji|invite|friends|scan|expense|groups|settle|celebrate|groupsettings|recurring|categories|trash|voice|lock|insights|search|realtime|pwa|admin)\.js$/;

  function ours(source) {
    if (!source) return null;               // no file named: cannot tell
    return OUR_FILES.test(String(source).split('/').pop().split('?')[0]);
  }

  SW.reportError = function (message, source, extra) {
    const msg = String(message || 'unknown').slice(0, 500);
    if (!SW.user || !SW.db) return;

    // A named file that is not one of ours is somebody else's code.
    if (ours(source) === false) return;

    // Unattributed rejections are the hard case: an extension's promise
    // failure has no file at all. Anything mentioning a stack frame from a
    // file we do not ship is theirs.
    const stack = (extra && extra.stack) || '';
    if (stack && /\b(?:requests|200|background|content[-_]?script|inject)\.js\b/.test(stack)) {
      return;
    }
    if (/chrome-extension:|moz-extension:|safari-web-extension:/.test(stack + msg)) {
      return;
    }

    // The same message twice in a session is one bug, not two.
    if (reported[msg]) return;
    reported[msg] = true;

    try {
      SW.db.from('error_reports').insert({
        user_id: SW.user.id,
        message: msg,
        source: source ? String(source).slice(0, 200) : null,
        line: (extra && extra.line) || null,
        col: (extra && extra.col) || null,
        stack: (extra && extra.stack) ? String(extra.stack).slice(0, 4000) : null,
        url: String(location.href).slice(0, 500),
        ua: String(navigator.userAgent).slice(0, 300),
      }).then(function () {}, function () {});
    } catch (e) { /* nothing more to try */ }
  };

  window.addEventListener('error', function (e) {
    const file = e.filename ? String(e.filename).split('/').pop() : null;
    const where = file ? file + ':' + e.lineno : 'somewhere';
    surface('Something broke', (e.message || 'unknown') + ' at ' + where);
    SW.reportError(e.message || 'unknown', file, {
      line: e.lineno, col: e.colno, stack: e.error && e.error.stack,
    });
  });

  window.addEventListener('unhandledrejection', function (e) {
    const reason = e.reason && (e.reason.message || e.reason);
    surface('A request failed', String(reason || 'unknown'));
    SW.reportError('Unhandled rejection: ' + String(reason || 'unknown'), null, {
      stack: e.reason && e.reason.stack,
    });
  });

  /* ---- global listeners ------------------------------------------------ */

  document.addEventListener('click', function (e) {
    // Screen switch links
    const go = e.target.closest('[data-go]');
    if (go) {
      e.preventDefault();
      SW.navigate(go.getAttribute('data-go'));
      return;
    }

    // Show / hide password
    const toggle = e.target.closest('[data-pw-toggle]');
    if (toggle) {
      e.preventDefault();
      const input = document.getElementById(toggle.getAttribute('data-pw-toggle'));
      if (!input) return;
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      toggle.textContent = showing ? 'Show' : 'Hide';
      toggle.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
    }
  });
})();

/* ==========================================================================
   Bottom sheet
   ========================================================================== */

(function () {
  let active = null;

  const scrim = document.getElementById('sheet-scrim');
  const titleEl = document.getElementById('sheet-title');
  const actionsEl = document.getElementById('sheet-actions');
  let contentEl = document.getElementById('sheet-content');

  // opts: { title, body, rawBody, confirm, cancel, onOpen, onConfirm, onClose }
  //   body     — markup wrapped in .sheet-body padding
  //   rawBody  — markup inserted as-is, for content that owns its own layout
  //   onConfirm(btn) — return false to keep the sheet open (e.g. on a
  //                    validation failure); anything else closes it
  //   onClose()      — fires however the sheet closes: confirmed, cancelled,
  //                    backdrop, or Escape. Used to return to a parent sheet.
  SW.sheet = function (opts) {
    active = opts;

    titleEl.textContent = opts.title || '';
    titleEl.hidden = !opts.title;

    // Swap in a fresh content node every time. Callers legitimately attach
    // delegated listeners to #sheet-content inside onOpen, and since the node
    // itself survives innerHTML changes those listeners would otherwise pile
    // up across every sheet that is ever opened.
    const fresh = document.createElement('div');
    fresh.id = 'sheet-content';
    contentEl.parentNode.replaceChild(fresh, contentEl);
    contentEl = fresh;

    contentEl.innerHTML = opts.rawBody
      ? opts.rawBody
      : (opts.body ? '<div class="sheet-body">' + opts.body + '</div>' : '');

    actionsEl.innerHTML = '';
    if (opts.confirm) {
      const ok = document.createElement('button');
      ok.type = 'button';
      ok.className = 'btn btn-primary';
      ok.id = 'sheet-confirm';
      ok.innerHTML = '<span class="spinner"></span><span class="btn-label">' +
                     SW.escapeHtml(opts.confirm) + '</span>';
      ok.addEventListener('click', async function () {
        if (!active || !active.onConfirm) return SW.closeSheet();
        const keep = await active.onConfirm(ok);
        if (keep !== false) SW.closeSheet();
      });
      actionsEl.appendChild(ok);
    }

    // A third, destructive action. Sits between confirm and cancel so the
    // safe way out is always the last thing under your thumb.
    if (opts.destroy && opts.onDestroy) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-danger';
      del.id = 'sheet-destroy';
      del.innerHTML = '<span class="spinner"></span><span class="btn-label">' +
                      SW.escapeHtml(opts.destroy) + '</span>';
      del.addEventListener('click', async function () {
        if (!active || !active.onDestroy) return SW.closeSheet();
        const keep = await active.onDestroy(del);
        if (keep !== false) SW.closeSheet();
      });
      actionsEl.appendChild(del);
    }

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn-text';
    cancel.style.alignSelf = 'center';
    cancel.style.padding = '10px';
    cancel.textContent = opts.cancel || (opts.confirm ? 'Cancel' : 'Close');
    cancel.addEventListener('click', SW.closeSheet);
    actionsEl.appendChild(cancel);

    scrim.classList.add('is-open');
    document.body.style.overflow = 'hidden';

    if (opts.onOpen) opts.onOpen();

    // Enter submits a single-input sheet, which is what everyone expects.
    const input = contentEl.querySelector('input');
    if (input && opts.confirm) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          document.getElementById('sheet-confirm').click();
        }
      });
    }
  };

  SW.closeSheet = function () {
    const closing = active;
    scrim.classList.remove('is-open');
    document.body.style.overflow = '';
    contentEl.innerHTML = '';
    actionsEl.innerHTML = '';
    active = null;
    // Called last, and after `active` is cleared, so the handler is free to
    // open another sheet without it being torn down immediately.
    if (closing && closing.onClose) closing.onClose();
  };

  // Tapping the backdrop closes; tapping inside the sheet must not.
  scrim.addEventListener('click', function (e) {
    if (e.target === scrim) SW.closeSheet();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && scrim.classList.contains('is-open')) SW.closeSheet();
  });
})();

/* Fallback escaper: shell.js replaces this with its own, but the sheet code
   above may run first. */
SW.escapeHtml = SW.escapeHtml || function (str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};
