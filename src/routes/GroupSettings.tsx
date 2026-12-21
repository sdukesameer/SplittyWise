import { useMemo, useRef, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router-dom'
import { ImagePlus, Link2, LogOut, Trash2, UserPlus, X } from 'lucide-react'
import { useAppData } from '@/lib/app-data'
import { confirmDialog } from '@/lib/confirm'
import { prepareImage, readableSize } from '@/lib/image'
import { useSignedUrls } from '@/lib/ledger'
import { supabase } from '@/lib/supabase'
import { toast } from '@/lib/toast'
import { openSettle } from '@/lib/ui-store'
import { groupStrangers, groupSummary } from '@/domain/balances'
import { money } from '@/domain/money'
import { ordinalDay } from '@/domain/recurring'
import { SPLIT_MODES } from '@/domain/splits'
import type { Group, SplitMode, Uuid } from '@/domain/types'
import { AddMembersSheet, NameSheet, saveGroup, SettleDaySheet, WhiteboardSheet } from '@/features/groups/GroupForms'
import { InviteSheet } from '@/features/invite/InviteSheet'
import { Avatar } from '@/components/Avatar'
import { BackBar } from '@/components/BackBar'
import { SettingRow, SettingsSection } from '@/components/Section'
import { Balance, Button, IconButton, PickerRow, Segmented, Switch } from '@/components/ui'

export default function GroupSettings() {
  const { id = '' } = useParams()
  const { L } = useAppData()
  const g = L.groups[id]
  if (!g) return <Navigate to="/groups" replace />
  return <Settings key={id} g={g} />
}

function Settings({ g }: { g: Group }) {
  const { L, me, person, refresh } = useAppData()
  const navigate = useNavigate()
  const [sheet, setSheet] = useState<'name' | 'day' | 'board' | 'people' | 'invite' | null>(null)
  const close = () => setSheet(null)

  const members = L.members[g.id] ?? []
  const summary = useMemo(() => groupSummary(L, g.id), [L, g.id])
  const strangers = groupStrangers(L, g.id)
  const owner = g.created_by === me
  const mode = L.memberRows.find((m) => m.group_id === g.id && m.user_id === me)?.default_split_mode ?? 'equal'
  const board = (g.whiteboard ?? '').trim()

  const set = async (patch: Partial<Group>, said: string) => {
    const problem = await saveGroup(g.id, patch, refresh)
    if (problem) toast(problem, 'error')
    else toast(said)
  }

  const setMode = async (next: SplitMode) => {
    const { error } = await supabase.from('group_members').update({ default_split_mode: next }).eq('group_id', g.id).eq('user_id', me)
    if (error) return toast(error.message, 'error')
    await refresh()
    toast('Your default split is saved')
  }

  const removeMember = async (id: Uuid) => {
    const p = person(id)
    const net = summary.nets[id] ?? 0
    const ok = await confirmDialog({
      title: `Remove ${p.full_name}?`,
      message:
        net !== 0
          ? `They ${net > 0 ? 'are still owed' : 'still owe'} ${money(net)} in this group. Removing them does not clear it. Their expenses stay on record.`
          : 'They are settled up here, so nothing is outstanding. Their expenses stay on record.',
      confirmLabel: 'Remove',
      danger: true,
    })
    if (!ok) return
    const { error } = await supabase.from('group_members').delete().eq('group_id', g.id).eq('user_id', id)
    if (error) return toast(error.message, 'error')
    await refresh()
    toast(`${p.full_name} removed`)
  }

  const leave = async () => {
    const net = summary.myNet
    // Refused rather than warned: leaving with a balance would strand a debt
    // nobody could settle from either side.
    if (net !== 0) {
      const settle = await confirmDialog({
        title: 'You cannot leave yet',
        message: `You ${net > 0 ? 'are owed' : 'owe'} ${money(net)} in this group. Settle up with everyone here first.`,
        confirmLabel: 'Settle up',
      })
      if (settle) openSettle({ kind: 'group', groupId: g.id })
      return
    }
    const ok = await confirmDialog({ title: `Leave ${g.name}?`, message: 'You are settled up here. The expenses stay on record for everyone else.', confirmLabel: 'Leave group', danger: true })
    if (!ok) return
    const { error } = await supabase.from('group_members').delete().eq('group_id', g.id).eq('user_id', me)
    if (error) return toast(error.message, 'error')
    navigate('/groups', { replace: true })
    await refresh()
    toast(`You left ${g.name}`)
  }

  const destroy = async () => {
    const outstanding = Object.values(summary.nets).some((v) => v !== 0)
    const ok = await confirmDialog({
      title: `Delete ${g.name}?`,
      message: `This cannot be undone. Every expense and payment in this group is deleted for everyone in it${
        outstanding ? ', and the balances still outstanding simply disappear.' : '.'
      }`,
      confirmLabel: 'Delete for everyone',
      danger: true,
    })
    if (!ok) return
    const { error } = await supabase.from('groups').delete().eq('id', g.id)
    if (error) return toast(error.message, 'error')
    navigate('/groups', { replace: true })
    await refresh()
    toast(`${g.name} deleted`)
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <BackBar to={`/groups/${g.id}`} label={g.name} />
      <h1 className="text-2xl font-semibold">Group settings</h1>

      <section className="card divide-y divide-line overflow-hidden">
        <CoverRow g={g} />
        <PickerRow label="Name and icon" value={`${g.emoji ?? ''} ${g.name}`} onClick={() => setSheet('name')} />
        <PickerRow label="Settle-up day" value={g.settle_up_day ? `The ${ordinalDay(g.settle_up_day)} of every month` : 'Not set'} empty={!g.settle_up_day} onClick={() => setSheet('day')} />
        <PickerRow label="Whiteboard" value={board ? board.split('\n')[0] : 'Shared notes'} empty={!board} onClick={() => setSheet('board')} />
      </section>

      <SettingsSection title={members.length === 1 ? '1 member' : `${members.length} members`}>
        <div className="-mx-1 divide-y divide-line">
          {members.map((id) => (
            <div key={id} className="flex items-center gap-3 px-1 py-2.5">
              <Avatar id={id} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{person(id).full_name}</span>
                <span className="block truncate text-xs text-ink-3">{person(id).email}</span>
              </span>
              <Balance net={summary.nets[id] ?? 0} owed={id === me ? 'are owed' : 'is owed'} owe={id === me ? 'owe' : 'owes'} />
              {owner && id !== me && (
                <IconButton label={`Remove ${person(id).full_name}`} className="size-8" onClick={() => removeMember(id)}>
                  <X className="size-4" />
                </IconButton>
              )}
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button size="sm" variant="soft" icon={<UserPlus className="size-4" />} onClick={() => setSheet('people')}>
            Add people
          </Button>
          <Button size="sm" variant="secondary" icon={<Link2 className="size-4" />} onClick={() => setSheet('invite')}>
            Invite link
          </Button>
        </div>
      </SettingsSection>

      {strangers.length > 0 && (
        <SettingsSection title="Not friends yet" description="People here you could be splitting with elsewhere.">
          <div className="space-y-2">
            {strangers.map((id) => (
              <Stranger key={id} id={id} groupId={g.id} />
            ))}
          </div>
        </SettingsSection>
      )}

      <SettingsSection title="How it splits">
        <SettingRow title="Simplify debts" description="Combine debts so the group settles in the fewest payments.">
          <Switch label="Simplify debts" checked={g.simplify_debts !== false} onChange={(on) => set({ simplify_debts: on }, on ? 'Simplifying debts' : 'Showing debts as they are')} />
        </SettingRow>
        <SettingRow title="Whole rupees" description="Round each share for paying in cash. Whoever paid absorbs the leftover.">
          <Switch label="Split to whole rupees" checked={g.rounding === 'rupee'} onChange={(on) => set({ rounding: on ? 'rupee' : 'paise' }, on ? 'Splitting to whole rupees' : 'Splitting to the paise')} />
        </SettingRow>
        <div className="border-t border-line pt-3.5">
          <p className="font-medium">Your default split</p>
          <p className="mt-0.5 mb-3 text-sm text-ink-3">What a new expense here starts on. Only for you.</p>
          <div className="rail">
            <Segmented value={mode} onChange={setMode} options={SPLIT_MODES.map((m) => ({ value: m.key, label: m.label }))} />
          </div>
        </div>
      </SettingsSection>

      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" icon={<LogOut className="size-4" />} onClick={leave}>
          Leave group
        </Button>
        {owner && (
          <Button variant="danger" icon={<Trash2 className="size-4" />} onClick={destroy}>
            Delete group
          </Button>
        )}
      </div>

      {sheet === 'name' && <NameSheet group={g} onClose={close} />}
      {sheet === 'day' && <SettleDaySheet group={g} onClose={close} />}
      {sheet === 'board' && <WhiteboardSheet group={g} onClose={close} />}
      {sheet === 'people' && <AddMembersSheet group={g} onClose={close} onInvite={() => setSheet('invite')} />}
      <InviteSheet open={sheet === 'invite'} onClose={close} group={g} />
    </div>
  )
}

function CoverRow({ g }: { g: Group }) {
  const { me, refresh } = useAppData()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const urls = useSignedUrls('covers', [g.cover_path])
  const url = g.cover_path ? urls[g.cover_path] : undefined

  const upload = async (file: File) => {
    setBusy(true)
    try {
      const blob = await prepareImage(file, { maxDim: 1000 })
      const path = `${me}/${g.id}-${Date.now()}.jpg`
      const up = await supabase.storage.from('covers').upload(path, blob, { contentType: 'image/jpeg', upsert: false })
      if (up.error) throw up.error
      const problem = await saveGroup(g.id, { cover_path: path }, refresh)
      if (problem) throw new Error(problem)
      if (g.cover_path) void supabase.storage.from('covers').remove([g.cover_path])
      toast(`Cover updated · ${readableSize(blob.size)}`)
    } catch (err) {
      toast((err as Error).message || 'Could not use that image', 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-center gap-4 p-4">
      <span className="grid h-14 w-24 shrink-0 place-items-center overflow-hidden rounded-2xl bg-surface-3 text-ink-3">
        {url ? <img src={url} alt="" className="size-full object-cover" /> : <ImagePlus className="size-5" />}
      </span>
      <span className="min-w-0 flex-1 text-sm">
        <span className="block font-medium">Cover photo</span>
        <span className="text-xs text-ink-3">Shown behind the group’s name</span>
      </span>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void upload(file)
        }}
      />
      <Button size="sm" variant="secondary" loading={busy} onClick={() => input.current?.click()}>
        {g.cover_path ? 'Replace' : 'Add'}
      </Button>
    </div>
  )
}

function Stranger({ id, groupId }: { id: Uuid; groupId: Uuid }) {
  const { person, refresh } = useAppData()
  const [busy, setBusy] = useState(false)
  const p = person(id)

  const add = async () => {
    setBusy(true)
    const { data, error } = await supabase.rpc('add_group_peer_as_friend', { p_group_id: groupId, p_user_id: id })
    // 'already' is no failure: this screen simply had not caught up.
    const fine = data?.ok || data?.error === 'already'
    if (error || !fine) {
      setBusy(false)
      return toast(error?.message ?? (data?.error === 'not_shared' ? 'They are not in this group any more' : 'Could not add them'), 'error')
    }
    await refresh()
    toast(`${p.full_name} is now a friend`)
  }

  return (
    <div className="flex items-center gap-3">
      <Avatar id={id} />
      <span className="min-w-0 flex-1 truncate font-medium">{p.full_name}</span>
      <Button size="sm" variant="soft" loading={busy} onClick={add}>
        Add friend
      </Button>
    </div>
  )
}
