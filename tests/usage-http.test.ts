import assert from 'node:assert/strict'
import test from 'node:test'
import {
  COMMANDCODE_USAGE_ROUTE,
  createCommandCodeUsageReader,
  normalizeCommandCodeUsage,
  registerCommandCodeUsageRoute,
} from '../src/usage-http.ts'

test('normalizeCommandCodeUsage converts active account fiveHour and weekly windows to percentages', () => {
  const reset5h = Date.parse('2026-12-24T10:00:00.000Z')
  const resetWeek = Date.parse('2026-12-30T10:00:00.000Z')
  const snapshot = normalizeCommandCodeUsage({
    accounts: [
      {
        id: 'a1',
        label: 'Primary',
        configured: true,
        active: true,
        mark: '',
        cooldownUntil: 0,
        report: {
          failures: [],
          plan: { planId: 'pro', name: 'Pro', status: 'active', monthlyCredits: 100, currentPeriodEnd: 0 },
          credits: {
            monthlyCredits: 50,
            purchasedCredits: 0,
            freeCredits: 0,
            fiveHour: { used: 3, cap: 4, exceeded: false, resetAt: reset5h },
            weekly: { used: 1.5, cap: 10, exceeded: false, resetAt: resetWeek },
          },
        },
      },
    ],
  }, 1234)
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.planName, 'Pro')
  assert.equal(snapshot.accountLabel, 'Primary')
  assert.equal(snapshot.fetchedAtMs, 1234)
  assert.deepEqual(snapshot.windows?.fiveHour, {
    percent: 75,
    used: 3,
    cap: 4,
    exceeded: false,
    resetsAt: '2026-12-24T10:00:00.000Z',
  })
  assert.deepEqual(snapshot.windows?.weekly, {
    percent: 15,
    used: 1.5,
    cap: 10,
    exceeded: false,
    resetsAt: '2026-12-30T10:00:00.000Z',
  })
})

test('normalizeCommandCodeUsage reports not_configured when no account has a key', () => {
  const snapshot = normalizeCommandCodeUsage({
    accounts: [
      { id: 'default', label: 'Default', configured: false, active: false, mark: '', cooldownUntil: 0, report: { failures: [] } },
    ],
  }, 555)
  assert.equal(snapshot.ok, false)
  assert.equal(snapshot.code, 'not_configured')
})

test('createCommandCodeUsageReader caches within minIntervalMs and bypasses on force', async () => {
  let now = 1000
  let calls = 0
  const reader = createCommandCodeUsageReader({
    now: () => now,
    minIntervalMs: 30_000,
    reports: async () => {
      calls += 1
      return {
        accounts: [{
          id: 'default',
          label: 'Default',
          configured: true,
          active: true,
          mark: '',
          cooldownUntil: 0,
          report: { failures: [], credits: { monthlyCredits: 0, purchasedCredits: 0, freeCredits: 0, fiveHour: { used: calls, cap: 10, exceeded: false, resetAt: 0 } } },
        }],
      }
    },
  })
  const first = await reader.ensureFresh(false)
  now += 5000
  const second = await reader.ensureFresh(false)
  const forced = await reader.ensureFresh(true)
  assert.equal(calls, 2)
  assert.equal(first.windows?.fiveHour?.percent, 10)
  assert.equal(second.windows?.fiveHour?.percent, 10)
  assert.equal(forced.windows?.fiveHour?.percent, 20)
})

test('registerCommandCodeUsageRoute serves /commandcode-usage.json and honors ?refresh=1', async () => {
  let registered: { kind: string; path: string; handler: (req: { method?: string; url?: string }, res: { statusCode: number; setHeader: () => void; end: (b?: string) => void }) => Promise<void> } | undefined
  const webCtx = {
    effect: (fn: () => void) => fn(),
    get: (name: string) => (name === 'webServer' ? { register: (r: typeof registered) => { registered = r; return () => {} } } : undefined),
  }
  const reader = createCommandCodeUsageReader({
    reports: async () => ({
      accounts: [{
        id: 'default',
        label: 'Default',
        configured: true,
        active: true,
        mark: '',
        cooldownUntil: 0,
        report: { failures: [], credits: { monthlyCredits: 0, purchasedCredits: 0, freeCredits: 0, weekly: { used: 4, cap: 5, exceeded: false, resetAt: 0 } } },
      }],
    }),
  })
  registerCommandCodeUsageRoute({ inject: (_deps: unknown, cb: (c: unknown) => void) => cb(webCtx) } as never, reader)
  assert.equal(registered?.path, COMMANDCODE_USAGE_ROUTE)
  let body = ''
  const res = { statusCode: 0, setHeader() {}, end(chunk?: string) { body = chunk ?? '' } }
  await registered!.handler({ method: 'GET', url: `${COMMANDCODE_USAGE_ROUTE}?refresh=1` }, res)
  assert.equal(res.statusCode, 200)
  const parsed = JSON.parse(body) as { provider: string; snapshot: { ok: boolean; windows: { weekly: { percent: number } } } }
  assert.equal(parsed.provider, 'commandcode')
  assert.equal(parsed.snapshot.ok, true)
  assert.equal(parsed.snapshot.windows.weekly.percent, 80)
})
