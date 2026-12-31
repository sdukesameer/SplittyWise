# SplittyWise: handoff

For any AI assistant or developer picking this up on another computer. Last updated 2027-01-01. **Everything planned is built and live. Nothing is half done.** Read this file first. [README.md](README.md) is the full reference: setup, every feature, troubleshooting.

This repository is public. Keep names, balances, tokens and descriptions of security gaps out of this file, commits, issues and pull requests.

## Where things stand

| | |
|---|---|
| **Live app** | https://splittywise.netlify.app. Every push to `main` deploys it |
| **Code** | `sdukesameer/SplittyWise`, branch `main`. The last app change is "Remind people about bills whose amount changes" |
| **Database** | Supabase project `zemclxxslmimtrskjcey`. `supabase/schema.sql` on `main` is what is live |
| **New accounts** | Closed when last checked. The admin opens them under Admin → Access |

Last checks, 2027-01-01:

| What | Result |
|---|---|
| Unit tests, server suites | 246 passed, 6 suites passed |
| Browser suite (`npm run test:e2e`) | 200 passed |
| Database audit (`./scripts/db audit`) | 23 of 23 PASS |
| Attack tests (`./scripts/db attack`) | 75 passed, 0 failed |
| API tests on the live site (`./scripts/db e2e`) | 134 passed |

**Never checked:** a real phone, a signed-in session on the live site, a push notification or digest email actually arriving.

## Start on a new computer

```bash
git clone https://github.com/sdukesameer/SplittyWise.git && cd SplittyWise
npm ci                 # Node 24
npm run dev:mock       # the app on port 5174 with a fake database: use this one
```

**`npm run dev` talks to the live database.** The committed settings in `scripts/app-config.mjs` are the production ones. Use `dev:mock` unless you mean to touch real data.

Only for database or release work:

```bash
supabase login && supabase link --project-ref zemclxxslmimtrskjcey
cat supabase/.temp/project-ref    # check before every database command: it was once linked to another app
gh auth login                     # as sdukesameer, the account that can push
```

The browser suite needs Chrome. Set `CHROME_PATH` if it is not found. `scripts/db` is a bash script, so on Windows use Git Bash or WSL.

**Secrets are not in the repo and are not needed to build or test.** They live in Netlify's environment: the Supabase service key, `WEBHOOK_SECRET`, the VAPID keys, `BREVO_API_KEY`, `EMAIL_FROM`, `APP_URL`, and the receipt readers' keys. README 4.7, 4.9 and 4.11 explain each. Never print them.

## Rules that must not be broken

1. **Ask the owner before any write to the live database,** each time. An earlier yes does not carry over. Reading is fine with `--read-only`.
2. **Commit, push and deploy only when the owner asks.** A push to `main` is a release.
3. **Money is only ever changed through the database functions,** and balances are never stored.
4. **The money rules exist twice,** in `src/domain/` and in `schema.sql`. Change both, then run `./scripts/db nets` and `./scripts/db months`.
5. **Never put the service key in the app.** The build fails if it gets there.
6. **A bug fix gets a test that fails without it.** ESLint stays at zero.
7. **Never use `supabase db push`, `pull` or `reset`.** There is one schema file and no migrations.

## Decisions made

| Decision | Why |
|---|---|
| React 19, Vite, TypeScript, Tailwind v4, TanStack Query | Rebuilt from plain JavaScript in December 2026 to match the owner's other apps |
| Supabase kept, one re-runnable `schema.sql` | Applying it twice is the same as once, so there is no migration history to go wrong |
| Balances worked out, never stored | A stored total drifts away from its rows |
| Writes go through database functions | An expense, its splits and its notifications are saved together or not at all |
| A payment recorded by the payer waits for the receiver to confirm | Avoids disputes. One recorded by the receiver counts at once. The database decides which |
| Settling several groups writes one payment per group | Each group shows its own part. The other person gets one notification |
| Sync sends only what changed, plus a checksum | Fast to open. If the phone's copy does not match, it loads everything again, so a balance is never quietly wrong |
| The phone picks the id of a new expense or payment | When the connection drops after saving, sending it again changes nothing |
| Offline entries belong to the person who made them | Two people can share a phone |
| Repeating expenses are posted by the database every five minutes | They must post at midnight in India with nobody's app open. The scheduler runs in UTC, so hourly would be half an hour late |
| A bill whose amount changes waits in `pending_bills`, not as an expense of zero | It has no amount, so it must not touch a balance. Its id becomes the expense's id, so two people filling it in make one expense |
| Those bills are reminded about daily from 09:00, only to the people chosen | The owner's choice of daily. Midnight is no time for a phone to buzz |
| Your settings load through `my_profile()` | Other people's rows give only what the screens show |
| Adding people by email has hourly limits | Counted in `email_lookups`, which never stores the address |
| One push per item, plus a Sunday summary. Email is off, daily, weekly, monthly or as it happens | The owner's choice |
| AI receipt readers first, OCR.space last | Plain text recognition misreads ₹, so its result asks to be checked |
| Test accounts get in by a short-lived pass | The live API tests must run while new accounts are closed |
| On phones a sheet closes when its top is pulled down (`useSheetDrag` in `src/components/ui.tsx`, the rules in `src/lib/drag.ts`) | The bar at the top looked draggable and did nothing. Only the top drags, so scrolling the content never closes a form. No drag library: this is the only drag in the app |

**Look.** Grey surfaces, one orange accent, and a torn paper bill for the Home balance and each expense total. The owner chose this so the app does not look like their others. Don't bring back purple, gradients, glow, the accent picker or the true-black theme. "You owe" is rose, so it never matches the orange button. The tokens are in `src/index.css`. Amounts are never cut off, names wrap, and every screen must work at 320 px.

## Where to look

| To change | Go to |
|---|---|
| Splits, balances, dates, rounding | `src/domain/`, with the tests beside each file |
| The expense form | `src/features/entry/` |
| Repeating expenses, and bills that change | `src/features/recurring/`, `src/routes/Recurring.tsx`, `src/lib/bills.ts` |
| Settling up and confirming | `src/features/settle/` |
| Loading, sync, offline queue | `src/lib/ledger.ts`, `src/domain/sync.ts`, `src/lib/outbox.ts`, `src/lib/once.ts` |
| Sign-in and your settings | `src/lib/auth.tsx` |
| Installing, updates, icon badge | `src/lib/pwa.ts`, `public/sw.js` |
| Email, push, digests, receipts, admin API | `netlify/functions/`, `netlify/lib/` |
| Tables, access rules, jobs | `supabase/schema.sql` |
| The fake database for tests | `tests/mock-supabase.ts` |

## Making a change

**Before a commit,** all of these pass:

```bash
npm run lint && npm run typecheck && npm test && npm run build && npm run test:e2e
```

The browser suite uses a fake database with no access rules. It cannot tell you that a column or function is blocked on the real one. `./scripts/db e2e` can.

**After a push,** wait for Netlify, then open the site in a private window. One "blocked inline script" message in the console is Netlify's own badge, not the app.

**A database change,** in this order, finishing each step before the next:

1. Decide what goes first. If the new app needs the change, the database goes first. If the change would break the app that is live, first release an app that works with both.
2. Note row counts, so you can compare afterwards.
3. Rehearse on the live database with nothing kept. Put `begin;`, `schema.sql`, `security-tests.sql` and `rollback;` in one file, in that order. The tests end in an error on purpose; `scripts/parse-raise.py` reads the result from it.
4. Get the owner's yes, then `./scripts/db apply`. The Supabase CLI refuses writes from an AI agent without `--yes`. Run the same command as in `scripts/db` with it added, only after that yes.
5. Compare the counts. Then run `./scripts/db audit` (every row PASS) and `./scripts/db attack` (0 failed).
6. `SITE_URL=https://splittywise.netlify.app ./scripts/db e2e`. It creates throwaway accounts on the live site and deletes them, so it needs the owner's yes too.

**Emails that Supabase sends** (confirm, reset, change address, invite) are pasted by hand into its dashboard from `supabase/email-templates/`. Changing the files alone changes nothing.

## Tried, or known traps

- The service worker taking over on a first visit is not an update. Reloading then wiped what a new visitor was typing.
- "Script error." with no detail in Safari comes from another site's script, such as an extension. The app ignores it on purpose.
- An iPhone never refreshes a home-screen icon. The app has to be removed and added again.
- An app left open across a database change can fail until it is reopened. Tell people to reopen it.
- `microphone=()` in the headers blocks voice entry for this site too. It must stay `microphone=(self)`.

## Left to do

**The owner**

- Close and reopen the app on every phone, friends' too. A copy opened before 2026-12-28 cannot load its settings.
- On a real phone, pull a sheet down by its top, both slowly and with a flick.
- On a real phone, signed in: check Home and Account → Notifications, tap **Send a test**, and scan one real receipt.

**Ideas, not started. Ask first**

- Bank messages: a payment SMS becomes "₹450, split it?", as in the owner's MyExpenseTracker. The largest of these.
- At 175% phone text size, some amounts still run off the edge.

## Keeping this file useful

Update it in the same commit as the work: the date, the check results, any new decision with its reason, and what is left. Correct old lines instead of adding a diary below them.
