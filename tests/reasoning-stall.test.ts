/** Streaming reasoning repetition-loop early-stop tests (#137). */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createReasoningStallDetector, REASONING_STALL_MIN_CHARS } from '../src/reasoning-stall.ts'
import { settleStreamResponse } from '../src/stream-response.ts'
import type { StreamTrace } from '../src/stream-trace.ts'
import type { RequestTiming } from '../src/request-timing.ts'

function makeTrace() {
  const events: Array<{ event: string; fields: Record<string, unknown> }> = []
  const trace: StreamTrace = {
    enabled: true,
    record(event, fields) { events.push({ event, fields: { ...fields } }) },
    close() {},
  }
  return { trace, events }
}

function makeTiming(): RequestTiming {
  return {
    first() {},
    finish() { return {} as never },
  } as unknown as RequestTiming
}

test('detects periodic English repetition loop once volume threshold is reached', () => {
  const detector = createReasoningStallDetector()
  const unit = 'Let me write. Go. OK. '
  let matched = undefined
  for (let i = 0; i < 1200; i++) {
    matched = detector.push(unit)
    if (matched) break
  }
  assert.ok(matched, 'expected periodic loop to be detected')
  assert.equal(matched.kind, 'periodic')
  assert.ok(matched.reasoningChars >= REASONING_STALL_MIN_CHARS)
  assert.ok(matched.coverage >= 0.8)
  assert.ok(matched.repetitions >= 24)
})

test('detects periodic Chinese repetition loop', () => {
  const detector = createReasoningStallDetector()
  const unit = '让我再想想。好的。继续。'
  let matched = undefined
  for (let i = 0; i < 2000; i++) {
    matched = detector.push(unit)
    if (matched) break
  }
  assert.ok(matched, 'expected CJK periodic loop to be detected')
  assert.equal(matched.kind, 'periodic')
  assert.ok(matched.reasoningChars >= REASONING_STALL_MIN_CHARS)
})

test('detects non-periodic shuffled short-phrase loop (2026-11-13 trace pattern)', () => {
  const detector = createReasoningStallDetector()
  const phrases = ['Let me write.', 'Go.', 'OK.', 'Let me write.']
  let matched = undefined
  // Pseudo-random non-periodic shuffling of 3 phrases.
  let seed = 1337
  for (let i = 0; i < 4000; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    const phrase = phrases[seed % phrases.length]!
    matched = detector.push(`${phrase} `)
    if (matched) break
  }
  assert.ok(matched, 'expected shuffled phrase loop to be detected')
  assert.equal(matched.kind, 'phrase-loop')
  assert.ok(matched.coverage >= 0.85)
})

test('detects non-periodic shuffled long-clause loop (2026-12-25 trace pattern)', () => {
  const seeds = [
    'Let me look at the live screenshot at 1920x1026: the tab row starts at the left edge and the white space sits to the right.',
    'In the reference the tab bar bottom border line extends to the right edge too, while the category links row stays centered.',
    'Wait — maybe the user means the white space above the category links row rather than the tab bar fill color.',
    'The "Explore the catalog" text is at x≈1135-1285 and the "Get More" button is at x≈1305-1405.',
    'The tab row bottom border line extends from x≈835 to x≈1405 and the tabs are absolutely positioned at left 0.',
    'Let me capture a screenshot at 1920x1026 with the installed style and compare it against the reference image.',
    'So the user is asking about the white space to the right of the tabs inside the tab bar, not the page background.',
    'Actually, maybe the white space comes from the horizontal-tabs container spanning the full width of the card.',
    'Let me inspect the actual DOM for elements that might create a white space to the right of the tabs.',
    'The bottom border line at y≈125 passes under the "Get More" button and stops at the card edge.',
    'The white space to the right of the tabs is from x≈1023 to x≈1175, which is about 152 pixels.',
    'In the probe, the horizontal tabs are 570px wide with padding 48px 0 6px and the border spans the card.',
  ]
  let state = 0xC0FFEE
  const next = () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff
    return state
  }
  let text = ''
  while (text.length < 26_000) text += `${seeds[next() % seeds.length]} `
  const detector = createReasoningStallDetector()
  let matched = undefined
  for (let offset = 0; offset < text.length; offset += 100) {
    matched = detector.push(text.slice(offset, offset + 100))
    if (matched) break
  }
  assert.ok(matched, 'expected shuffled long-clause loop to be detected')
  assert.equal(matched.kind, 'clause-loop')
  assert.ok(matched.reasoningChars >= REASONING_STALL_MIN_CHARS)
  assert.ok(matched.coverage >= 0.5)
  assert.ok(matched.repetitions >= 24)
})

test('does not trigger on fresh reasoning that repeats a few long clauses below threshold', () => {
  const detector = createReasoningStallDetector()
  const recurring = 'Let me verify the tab row border extends from x≈835 to x≈1405 and the category links row stays centered.'
  const prefixes = ['Wardrobe', 'Outfits', 'Catalog', 'Get More', 'Explore', 'Search', 'Header', 'Filter', 'Card', 'Grid']
  for (let step = 0; step < 400; step++) {
    const fresh = [
      `${prefixes[step % prefixes.length]} panel step ${step}: verify element_${step}.tsx and branch ${step * 7 % 89}.`,
      `Wait. If width_${step} is ${step + 12}px then margin_${step} = ${(step * 2654435761) >>> 0}.`,
      `OK. Moving to the next check ${step + 1} with constraint alpha_${step} < beta_${step + 3}.`,
    ].join(' ')
    const paragraph = step % 12 === 0 ? `${fresh} ${recurring}` : fresh
    assert.equal(detector.push(`${paragraph}\n`), undefined)
  }
})

test('does not trigger below minimum volume threshold', () => {
  const detector = createReasoningStallDetector()
  const unit = 'Let me write. Go. OK. '
  const count = Math.floor((REASONING_STALL_MIN_CHARS - 200) / unit.length)
  for (let i = 0; i < count; i++) {
    assert.equal(detector.push(unit), undefined)
  }
})

test('does not false-positive on 40K+ chars of legitimate deep reasoning with code and transitions', () => {
  const detector = createReasoningStallDetector()
  for (let step = 0; step < 300; step++) {
    const paragraph = [
      `Step ${step}: Let me check module_${step}.ts and verify branch ${step * 7 % 97}.`,
      `Wait. If input_${step} has length ${step + 12}, then hash_${step} = ${(step * 2654435761) >>> 0}.`,
      `OK. Moving to edge case ${step + 1} with constraint alpha_${step} < beta_${step + 3}.`,
    ].join(' ')
    assert.equal(detector.push(`${paragraph}\n`), undefined)
  }
})

for (const protocol of ['openai', 'cli'] as const) {
  test(`${protocol}: settleStreamResponse stops early with REASONING_LIMIT and cancels upstream reader`, async () => {
    let chunksProduced = 0
    let streamCancelled = false
    const encoder = new TextEncoder()
    const unit = 'Let me write. Go. OK. '.repeat(40)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksProduced += 1
        const payload = protocol === 'openai'
          ? { choices: [{ delta: { reasoning_content: unit } }] }
          : { type: 'reasoning-delta', text: unit }
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
      },
      cancel() {
        streamCancelled = true
      },
    })
    const { trace, events } = makeTrace()
    const seen: string[] = []
    await assert.rejects(async () => {
      for await (const chunk of settleStreamResponse(new Response(body), {
        protocol,
        signal: undefined,
        maxTokens: 131_072,
        apiBase: 'https://api.commandcode.ai',
        streamIdleTimeoutMs: 30_000,
        responseMetadata: { protocol, headers: {} },
        trace,
        timing: makeTiming(),
        cleanup() {},
      })) {
        seen.push(chunk.type)
      }
    }, (error: unknown) => {
      const e = error as { code: string; message: string }
      assert.equal(e.code, 'REASONING_LIMIT')
      assert.match(e.message, /repetition loop|重复循环/)
      return true
    })
    assert.equal(seen.includes('finish'), false, 'must not emit success finish')
    assert.equal(streamCancelled, true, 'must cancel underlying reader to stop upstream billing')
    assert.ok(chunksProduced < 40, `should abort well before 65K tokens, produced ${chunksProduced} chunks`)
    assert.equal(events.some(e => e.event === 'reasoning-stall'), true)
  })
}

test('settleStreamResponse does not abort repeated reasoning after visible answer content has started', async () => {
  const encoder = new TextEncoder()
  const lines = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'Answer starts here.' } }] })}\n\n`,
    ...Array.from({ length: 30 }, () => `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Let me write. Go. OK. '.repeat(40) } }] })}\n\n`),
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
  ]
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line))
      controller.close()
    },
  })
  const { trace, events } = makeTrace()
  const chunks: string[] = []
  for await (const chunk of settleStreamResponse(new Response(body), {
    protocol: 'openai',
    signal: undefined,
    maxTokens: 131_072,
    apiBase: 'https://api.commandcode.ai',
    streamIdleTimeoutMs: 30_000,
    responseMetadata: { protocol: 'openai', headers: {} },
    trace,
    timing: makeTiming(),
    cleanup() {},
  })) {
    chunks.push(chunk.type)
  }
  assert.equal(chunks.includes('finish'), true)
  assert.equal(events.some(e => e.event === 'reasoning-stall'), false)
})
