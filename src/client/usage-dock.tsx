/**
 * Composer dock usage meter for the `commandcode` route.
 *
 * Mirrors `opencode-go`, `claude-code`, and `antigravity-native`: a compact
 * inline pill in `conversation.composer.dock` that shows only when the active
 * session model is served by `commandcode`, polls `/commandcode-usage.json`,
 * and opens a click-through detail dialog with Refresh and "Open panel".
 *
 * @module dsh-commandcode-provider/client/usage-dock
 */

import { useEffect, useRef, useState } from 'react'
import type { SessionModelSelectionProjection } from './session-cost.ts'

export const USAGE_DOCK_ID = 'commandcode-usage'
export const COMMANDCODE_USAGE_ROUTE = '/commandcode-usage.json'
const COMMANDCODE_PROVIDER = 'commandcode'
const POLL_MS = 30_000
const RING_R = 5.5
const RING_C = 2 * Math.PI * RING_R

interface DockUsageWindow {
  percent: number
  used?: number
  cap?: number
  exceeded?: boolean
  resetsAt: string | null
}

interface DockUsageSnapshot {
  ok: boolean
  code?: string
  message?: string
  planName?: string
  accountLabel?: string
  windows?: {
    fiveHour?: DockUsageWindow
    weekly?: DockUsageWindow
  }
  fetchedAtMs?: number
}

export interface CommandCodeUsageDockInjected {
  openPanel?: (() => void) | undefined
}

export interface CommandCodeUsageDockProps extends CommandCodeUsageDockInjected {
  useProjection?: (key: 'modelSelection') => SessionModelSelectionProjection | undefined
  modelSelection?: SessionModelSelectionProjection
}

function clampPct(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.min(100, Math.max(0, n))
}

function toneColor(pct: number): string {
  if (pct >= 90) return 'var(--dsw-alias-state-error-primary, #d94646)'
  if (pct >= 70) return 'var(--dsw-alias-state-warn-primary, #d99b26)'
  return 'var(--dsw-alias-state-success-primary, #2e9e68)'
}

function formatRemaining(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return 'soon'
  const mins = Math.max(1, Math.round(ms / 60_000))
  if (mins < 60) return `${mins}m`
  const hrs = Math.floor(mins / 60)
  const rm = mins % 60
  if (hrs < 24) return rm > 0 ? `${hrs}h ${rm}m` : `${hrs}h`
  const days = Math.floor(hrs / 24)
  const rh = hrs % 24
  return rh > 0 ? `${days}d ${rh}h` : `${days}d`
}

function activeProvider(selection: SessionModelSelectionProjection | undefined): string | undefined {
  return (selection?.next ?? selection?.lastUsed)?.provider
}

function Ring({ percent }: { percent: number }) {
  const pct = clampPct(percent)
  const filled = (RING_C * pct) / 100
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true" style={{ flexShrink: 0 }}>
      <circle
        cx={7}
        cy={7}
        r={RING_R}
        fill="none"
        stroke="var(--dsw-alias-border-l4, rgba(128,128,128,0.28))"
        strokeWidth={2}
      />
      <circle
        cx={7}
        cy={7}
        r={RING_R}
        fill="none"
        stroke={toneColor(pct)}
        strokeWidth={2}
        strokeDasharray={`${filled} ${RING_C}`}
        strokeLinecap="round"
        transform="rotate(-90 7 7)"
      />
    </svg>
  )
}

function CommandCodeUsagePill({ openPanel }: { openPanel?: (() => void) | undefined }) {
  const [state, setState] = useState<{ snapshot: DockUsageSnapshot | null; now: number; loading: boolean }>({
    snapshot: null,
    now: Date.now(),
    loading: false,
  })
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ left: 16, bottom: 60 })
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)

  const load = async (force = false): Promise<void> => {
    setState((prev) => ({ ...prev, loading: true }))
    try {
      const url = force ? `${COMMANDCODE_USAGE_ROUTE}?refresh=1` : COMMANDCODE_USAGE_ROUTE
      const res = await fetch(url, { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json() as { snapshot?: DockUsageSnapshot; now?: number }
      setState({
        snapshot: data?.snapshot ?? null,
        now: Number(data?.now) || Date.now(),
        loading: false,
      })
    } catch (error: unknown) {
      setState({
        snapshot: { ok: false, code: 'host_unreachable', message: String(error instanceof Error ? error.message : error) },
        now: Date.now(),
        loading: false,
      })
    }
  }

  useEffect(() => {
    void load(false)
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void load(false)
    }, POLL_MS)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (target && (panelRef.current?.contains(target) || triggerRef.current?.contains(target))) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const snap = state.snapshot
  const five = snap?.ok === true ? snap.windows?.fiveHour : undefined
  const week = snap?.ok === true ? snap.windows?.weekly : undefined

  const toggle = () => {
    if (!open && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect()
      const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - 312))
      setPos({ left, bottom: Math.max(12, window.innerHeight - rect.top + 8) })
    }
    setOpen((value) => !value)
  }

  const renderItem = (label: string, win: DockUsageWindow | undefined) => {
    if (!win) return null
    const pct = Math.round(clampPct(win.percent))
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <Ring percent={pct} />
        <span>{`${label} ${pct}%`}</span>
      </span>
    )
  }

  const renderRow = (label: string, win: DockUsageWindow | undefined) => {
    if (!win) return null
    const pct = clampPct(win.percent)
    const resetMs = win.resetsAt ? Date.parse(win.resetsAt) - state.now : Number.NaN
    return (
      <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span>{label}</span>
          <strong style={{ color: toneColor(pct) }}>{`${Math.round(pct)}%`}</strong>
        </div>
        <div style={{ height: 4, borderRadius: 999, background: 'var(--dsw-alias-border-l4, rgba(128,128,128,0.22))', overflow: 'hidden' }}>
          <div style={{ width: `${pct}%`, height: '100%', background: toneColor(pct) }} />
        </div>
        <span style={{ fontSize: 11, color: 'var(--dsw-alias-label-tertiary)' }}>
          {Number.isFinite(resetMs) && resetMs > 0 ? `Resets in ${formatRemaining(resetMs)}` : 'No reset time reported'}
        </span>
      </div>
    )
  }

  const dialog = open
    ? (
      <div
        ref={panelRef}
        role="dialog"
        aria-label="Command Code usage"
        style={{
          position: 'fixed',
          left: pos.left,
          bottom: pos.bottom,
          width: 300,
          zIndex: 1000,
          padding: 12,
          borderRadius: 12,
          border: '0.5px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.3))',
          background: 'var(--dsw-specific-menu, var(--dsw-alias-bg-layer-3, #fff))',
          boxShadow: '0 8px 24px rgba(0,0,0,0.18)',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          fontSize: 12,
          color: 'var(--dsw-alias-label-primary)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <strong style={{ fontSize: 13 }}>
            {snap?.planName ? `Command Code · ${snap.planName}` : 'Command Code usage'}
          </strong>
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={state.loading}
            style={{
              height: 24,
              padding: '0 8px',
              borderRadius: 6,
              border: '0.5px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.3))',
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary)',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {state.loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {snap?.ok === true ? (
          five || week ? (
            <>
              {renderRow('5-hour window', five)}
              {renderRow('Week window', week)}
            </>
          ) : (
            <span style={{ color: 'var(--dsw-alias-label-tertiary)' }}>No rolling quota windows reported.</span>
          )
        ) : (
          <span style={{ color: 'var(--dsw-alias-label-tertiary)' }}>
            {snap?.message ?? (state.loading ? 'Loading usage…' : 'Usage unavailable.')}
          </span>
        )}
        {openPanel ? (
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              openPanel()
            }}
            style={{
              alignSelf: 'flex-start',
              height: 24,
              padding: '0 8px',
              borderRadius: 6,
              border: '0.5px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.3))',
              background: 'transparent',
              color: 'var(--dsw-alias-label-secondary)',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            Open full panel
          </button>
        ) : null}
      </div>
    )
    : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-composer-stat="commandcode"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Command Code usage"
        onClick={toggle}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          height: 24,
          padding: '0 8px',
          borderRadius: 999,
          border: '0.5px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.28))',
          background: 'var(--dsw-alias-bg-layer-2, transparent)',
          color: 'var(--dsw-alias-label-secondary)',
          fontSize: 11,
          lineHeight: '16px',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
        }}
      >
        <span style={{ fontWeight: 500 }}>CC</span>
        {snap?.ok === true ? (
          <>
            {renderItem('5h', five)}
            {renderItem('Week', week)}
            {!five && !week ? <span>ready</span> : null}
          </>
        ) : (
          <span>{state.loading ? 'loading' : 'unavailable'}</span>
        )}
      </button>
      {dialog}
    </>
  )
}

export function CommandCodeUsageDock(props: CommandCodeUsageDockProps) {
  const modelSelection = typeof props.useProjection === 'function'
    ? props.useProjection('modelSelection')
    : props.modelSelection
  if (activeProvider(modelSelection) !== COMMANDCODE_PROVIDER) return null
  return <CommandCodeUsagePill openPanel={props.openPanel} />
}
