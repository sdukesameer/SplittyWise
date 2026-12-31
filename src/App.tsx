import { lazy, Suspense, useEffect, type ReactNode } from 'react'
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { CloudOff } from 'lucide-react'
import { AppDataProvider, useAppData } from './lib/app-data'
import { onBeforeSignOut, useAuth } from './lib/auth'
import { disablePush, syncPush } from './lib/push'
import { initErrorReports } from './lib/report'
import { readDevicePref, writeDevicePref } from './lib/settings'
import { errorMessage, supabase } from './lib/supabase'
import { today } from './lib/today'
import { openAdd } from './lib/ui-store'
import { CrashScreen } from './components/CrashScreen'
import { Logo } from './components/Logo'
import { Shell } from './components/Shell'
import { Button, ConfirmHost, Empty, Spinner, Toaster } from './components/ui'
import { ExpenseHost } from './features/entry/ExpenseHost'
import { redeemPendingInvite } from './features/invite/InviteSheet'
import { LockGate } from './features/lock/LockGate'
import { runDueRecurring } from './features/recurring/run'
import { OpenBill } from './features/recurring/WaitingBills'
import { SearchHost } from './features/search/SearchHost'
import { SettleHost } from './features/settle/SettleHost'
import { AuthScreen, ResetPassword } from './routes/Auth'
import Home from './routes/Home'
import Groups from './routes/Groups'

const Friend = lazy(() => import('./routes/Friend'))
const Group = lazy(() => import('./routes/Group'))
const GroupSettings = lazy(() => import('./routes/GroupSettings'))
const Expense = lazy(() => import('./routes/Expense'))
const Activity = lazy(() => import('./routes/Activity'))
const Insights = lazy(() => import('./routes/Insights'))
const Account = lazy(() => import('./routes/Account'))
const Recurring = lazy(() => import('./routes/Recurring'))
const Categories = lazy(() => import('./routes/Categories'))
const Trash = lazy(() => import('./routes/Trash'))
const Help = lazy(() => import('./routes/Help'))
const Admin = lazy(() => import('./routes/Admin'))

let reporter: string | undefined
initErrorReports(() => reporter)
// While still signed in: the next person on this phone must not get this
// account's notifications.
onBeforeSignOut(disablePush)

export function App() {
  const { ready, user, recovery } = useAuth()
  useEffect(() => {
    reporter = user?.id
  }, [user?.id])

  return (
    <>
      <CrashScreen>
        {!ready ? (
          <Splash />
        ) : !user ? (
          <AuthScreen />
        ) : recovery ? (
          <ResetPassword />
        ) : (
          <LockGate>
            <AppDataProvider key={user.id} fallback={(error, retry) => (error ? <CannotLoad error={error} retry={retry} /> : <Splash />)}>
              <SignedIn />
            </AppDataProvider>
          </LockGate>
        )}
      </CrashScreen>
      <Toaster />
      <ConfirmHost />
    </>
  )
}

function SignedIn() {
  return (
    <>
      <OnOpen />
      <Routes>
        <Route element={<Shell />}>
          <Route index element={<Home />} />
          <Route path="friends" element={<Navigate to="/" replace />} />
          <Route path="friends/:id" element={<Page><Friend /></Page>} />
          <Route path="groups" element={<Groups />} />
          <Route path="groups/:id" element={<Page><Group /></Page>} />
          <Route path="groups/:id/settings" element={<Page><GroupSettings /></Page>} />
          <Route path="expense/:id" element={<Page><Expense /></Page>} />
          <Route path="bill/:id" element={<OpenBill />} />
          <Route path="activity" element={<Page><Activity /></Page>} />
          <Route path="insights" element={<Page><Insights /></Page>} />
          <Route path="account" element={<Page><Account /></Page>} />
          <Route path="settings/notifications" element={<Page><Account /></Page>} />
          <Route path="recurring" element={<Page><Recurring /></Page>} />
          <Route path="categories" element={<Page><Categories /></Page>} />
          <Route path="trash" element={<Page><Trash /></Page>} />
          <Route path="help" element={<Page><Help /></Page>} />
          <Route path="admin" element={<Page><Admin /></Page>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      <ExpenseHost />
      <SettleHost />
      <SearchHost />
    </>
  )
}

function Splash() {
  return (
    <div className="grid min-h-dvh place-items-center" role="status" aria-label="Loading">
      <Logo className="size-16" />
    </div>
  )
}

function CannotLoad({ error, retry }: { error: Error; retry: () => void }) {
  const { signOut } = useAuth()
  return (
    <div className="grid min-h-dvh place-items-center">
      <Empty
        icon={<CloudOff className="size-6" />}
        title="Could not load your balances"
        action={
          <div className="flex flex-col gap-2">
            <Button onClick={retry}>Try again</Button>
            <Button variant="ghost" onClick={() => void signOut()}>
              Sign out
            </Button>
          </div>
        }
      >
        {errorMessage(error)}
      </Empty>
    </div>
  )
}

function Page({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="grid h-60 place-items-center">
          <Spinner />
        </div>
      }
    >
      {children}
    </Suspense>
  )
}

/** What happens once each time the app opens, signed in. */
function OnOpen() {
  const { me, refresh } = useAppData()
  const qc = useQueryClient()
  const navigate = useNavigate()

  // Home-screen shortcuts: ?add=1 and ?scan=1, read once and then removed.
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    if (!p.has('add') && !p.has('scan')) return
    openAdd({ scan: p.get('scan') === '1' })
    p.delete('add')
    p.delete('scan')
    navigate({ pathname: window.location.pathname, search: p.toString() }, { replace: true })
  }, [navigate])

  useEffect(() => {
    void redeemPendingInvite(qc, me)
    void syncPush()

    // The database runs these on a schedule. Once a day the app asks too, so
    // a project without pg_cron still works. Each only touches your own rows
    // and is safe to repeat.
    if (readDevicePref('dailyRun', '') === me + today()) return
    writeDevicePref('dailyRun', me + today())
    void (async () => {
      await Promise.allSettled([supabase.rpc('purge_trash'), supabase.rpc('run_due_settle_reminders'), supabase.rpc('run_due_month_summary')])
      await runDueRecurring(refresh)
    })()
    // Once per person, not whenever a callback changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me])

  return null
}
