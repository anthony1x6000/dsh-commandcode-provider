/**
 * Same-origin JSON route (`GET /commandcode-usage.json`) exposing cached
 * Command Code rolling quota windows (5-hour and weekly) for the composer dock
 * meter and host plugins such as dsh-usage-guard and
 * dsh-cross-provider-subagents.
 *
 * @module dsh-commandcode-provider/usage-http
 */

import type { Context } from '@deepseek-ai/cordis'
import type { CommandCodeAccountsReport } from './usage-wire.ts'

export const COMMANDCODE_USAGE_ROUTE = '/commandcode-usage.json'
const DEFAULT_MIN_INTERVAL_MS = 30_000

export interface NormalizedUsageWindow {
  percent: number
  used: number
  cap: number
  exceeded: boolean
  resetsAt: string | null
}

export interface CommandCodeUsageSnapshot {
  ok: boolean
  code?: string
  message?: string
  planName?: string
  accountLabel?: string
  windows?: {
    fiveHour?: NormalizedUsageWindow
    weekly?: NormalizedUsageWindow
  }
  fetchedAtMs: number
  source: 'commandcode'
}

interface HttpRequestLike {
  method?: string
  url?: string
}

interface HttpResponseLike {
  statusCode: number
  setHeader(name: string, value: string | number): void
  end(body?: string): void
}

interface WebServerLike {
  register(route: {
    kind: 'exact'
    path: string
    handler: (req: HttpRequestLike, res: HttpResponseLike) => Promise<void> | void
  }): () => void
}

function normalizeWindow(
  raw: { used: number; cap: number; exceeded: boolean; resetAt: number } | undefined,
): NormalizedUsageWindow | undefined {
  if (raw === undefined) return undefined
  const percent = raw.cap > 0
    ? Math.min(100, Math.max(0, Math.round((raw.used / raw.cap) * 1000) / 10))
    : raw.exceeded ? 100 : 0
  const resetsAt = raw.resetAt > 0 && Number.isFinite(raw.resetAt)
    ? new Date(raw.resetAt).toISOString()
    : null
  return {
    percent,
    used: raw.used,
    cap: raw.cap,
    exceeded: raw.exceeded,
    resetsAt,
  }
}

export function normalizeCommandCodeUsage(
  accountsReport: CommandCodeAccountsReport | undefined,
  fetchedAtMs: number = Date.now(),
): CommandCodeUsageSnapshot {
  const accounts = accountsReport?.accounts ?? []
  const configured = accounts.filter((account) => account.configured)
  if (configured.length === 0) {
    return {
      ok: false,
      code: 'not_configured',
      message: 'No Command Code API key configured.',
      fetchedAtMs,
      source: 'commandcode',
    }
  }
  const selected = configured.find((account) => account.active) ?? configured[0]!
  const report = selected.report
  if (report.blocked !== undefined) {
    return {
      ok: false,
      code: report.blocked,
      message: report.failures.join('; ') || `Command Code usage blocked (${report.blocked}).`,
      accountLabel: selected.label,
      fetchedAtMs,
      source: 'commandcode',
    }
  }
  const fiveHour = normalizeWindow(report.credits?.fiveHour)
  const weekly = normalizeWindow(report.credits?.weekly)
  const windows: NonNullable<CommandCodeUsageSnapshot['windows']> = {}
  if (fiveHour !== undefined) windows.fiveHour = fiveHour
  if (weekly !== undefined) windows.weekly = weekly
  return {
    ok: true,
    ...(report.plan?.name ? { planName: report.plan.name } : {}),
    accountLabel: selected.label,
    windows,
    fetchedAtMs,
    source: 'commandcode',
  }
}

export interface CommandCodeUsageReader {
  get(): CommandCodeUsageSnapshot
  ensureFresh(force?: boolean): Promise<CommandCodeUsageSnapshot>
}

export function createCommandCodeUsageReader(options: {
  reports: () => Promise<CommandCodeAccountsReport>
  minIntervalMs?: number
  now?: () => number
}): CommandCodeUsageReader {
  const { reports, minIntervalMs = DEFAULT_MIN_INTERVAL_MS, now = () => Date.now() } = options
  let snapshot: CommandCodeUsageSnapshot = {
    ok: false,
    code: 'pending',
    message: 'Usage has not been fetched yet.',
    fetchedAtMs: 0,
    source: 'commandcode',
  }
  let inflight: Promise<CommandCodeUsageSnapshot> | undefined

  const refresh = async (): Promise<CommandCodeUsageSnapshot> => {
    const startedAt = now()
    try {
      const report = await reports()
      snapshot = normalizeCommandCodeUsage(report, startedAt)
    } catch (error: unknown) {
      snapshot = {
        ok: false,
        code: 'fetch_error',
        message: error instanceof Error ? error.message : String(error),
        fetchedAtMs: startedAt,
        source: 'commandcode',
      }
    }
    return snapshot
  }

  const ensureFresh = async (force = false): Promise<CommandCodeUsageSnapshot> => {
    const age = now() - snapshot.fetchedAtMs
    if (!force && snapshot.fetchedAtMs > 0 && age >= 0 && age < minIntervalMs) return snapshot
    if (inflight === undefined) {
      inflight = refresh().finally(() => { inflight = undefined })
    }
    await inflight
    return snapshot
  }

  return {
    get: () => snapshot,
    ensureFresh,
  }
}

export function registerCommandCodeUsageRoute(
  ctx: Context,
  reader: CommandCodeUsageReader,
  provider: string = 'commandcode',
): void {
  let registered = false
  const mount = (hostCtx: Context): void => {
    if (registered) return
    const server = (hostCtx as unknown as { get?: (name: string) => unknown }).get?.('webServer') as WebServerLike | undefined
    if (server === undefined || typeof server.register !== 'function') return
    registered = true
    hostCtx.effect(() => server.register({
      kind: 'exact',
      path: COMMANDCODE_USAGE_ROUTE,
      handler: async (req, res) => {
        const method = req?.method ?? 'GET'
        if (method !== 'GET' && method !== 'HEAD') {
          res.statusCode = 405
          res.setHeader('allow', 'GET, HEAD')
          res.end()
          return
        }
        const force = /(?:^|[?&])refresh=1(?:&|$)/.test(req?.url ?? '')
        const snapshot = await reader.ensureFresh(force)
        const body = JSON.stringify({ now: Date.now(), provider, snapshot })
        res.statusCode = 200
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'no-store')
        res.setHeader('content-length', Buffer.byteLength(body))
        if (method === 'HEAD') res.end()
        else res.end(body)
      },
    }), 'dsh-commandcode-provider: usage json route')
  }
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['webServer' as never], (webCtx) => { mount(webCtx) })
    mount(ctx)
  } else {
    mount(ctx)
  }
}
