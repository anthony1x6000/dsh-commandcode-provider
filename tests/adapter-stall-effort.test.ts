import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { collect, FINISH_STREAM, makeAdapter, userMessage } from './adapter-fixtures.ts'

const MODEL = 'deepseek/deepseek-v4.1-flash'

const STALLED_STREAM = 'data: {"type":"reasoning-delta","text":"Let me write. Go. OK."}\n\n'
  + 'data: {"type":"finish","finishReason":"length","totalUsage":{"inputTokens":854,"outputTokens":65536,"outputTokenDetails":{"reasoningTokens":65536}}}\n\n'

function scriptedAdapter(script: string[]) {
  const efforts: unknown[] = []
  const adapter = makeAdapter({
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      if (init?.body === undefined) return new Response('{}', { status: 404 })
      efforts.push((JSON.parse(String(init.body)) as { params: { reasoning_effort?: unknown } }).params.reasoning_effort)
      return new Response(script.shift() ?? FINISH_STREAM, { status: 200 })
    }) as typeof fetch,
  })
  const run = async (extra: Partial<GenerateOptions> = {}) => {
    const call = collect(adapter.stream({
      provider: 'commandcode', model: MODEL, messages: [userMessage('hi')],
      sessionId: 'session-a' as NonNullable<GenerateOptions['sessionId']>, ...extra,
    }))
    await call.catch((error: unknown) => assert.equal((error as { code?: string }).code, 'REASONING_LIMIT'))
  }
  return { efforts, run }
}

test('retries after a reasoning loop step the effort down, then restore it after a success', async () => {
  const { efforts, run } = scriptedAdapter([STALLED_STREAM, STALLED_STREAM, STALLED_STREAM, FINISH_STREAM])
  for (let call = 0; call < 5; call++) await run()
  assert.deepEqual(efforts, [undefined, 'low', 'off', 'off', undefined])
})

test('a reasoning loop never raises a caller-chosen effort', async () => {
  const { efforts, run } = scriptedAdapter([STALLED_STREAM])
  const reasoningEffort = 'low' as NonNullable<GenerateOptions['reasoningEffort']>
  await run({ reasoningEffort })
  await run({ reasoningEffort })
  assert.deepEqual(efforts, ['low', 'off'])
})

test('a reasoning loop does not lower the effort of other sessions', async () => {
  const { efforts, run } = scriptedAdapter([STALLED_STREAM])
  await run()
  await run({ sessionId: 'session-b' as NonNullable<GenerateOptions['sessionId']> })
  assert.deepEqual(efforts, [undefined, undefined])
})
