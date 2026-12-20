import { writeFileSync } from 'node:fs'
import { createKeikiHandler } from '@onkeiki/ai-sdk'
import { waitUntil } from '@vercel/functions'
import { stepCountIs, streamText } from 'ai'
import { FALLBACK, instructions, MAX_OUTPUT_TOKENS, MAX_STEPS, model, UNAVAILABLE, WELCOME } from '@/lib/agent'
import { checkConversation, checkGlobal, compactMessages, JOIN_CODE, textOf } from '@/lib/guard'
import { neutralPronouns } from '@/lib/pronouns'
import { addUsage, formatReceipt, getUsage, isReceiptRequest, resetUsage } from '@/lib/receipt'
import { makeTools } from '@/lib/tools'

// Monid lookups can take up to a minute each; give a turn room to run a few.
export const maxDuration = 300

// Keiki POSTs one signed turn per inbound message. The handler verifies it, acknowledges right away and keeps the
// model running with waitUntil. Returning nothing completes the turn without a model call.
export const POST = createKeikiHandler({
  waitUntil,
  onTurn: async ({ turn, client, messages, prepareStep, abortSignal }) => {
    const last = turn.messages.at(-1)
    console.log(`\n📱 user: ${(last?.text ?? '').slice(0, 200)}`)

    // Spend limits first: a blocked text costs no model tokens.
    const verdict = checkConversation(turn)
    const global = verdict.ok ? await checkGlobal() : verdict
    const blocked = !verdict.ok ? verdict : !global.ok ? global : undefined
    if (blocked) {
      console.log('⛔ rate limited')
      if (blocked.notice) await client.message(blocked.notice, { idempotencyKey: `${turn.turnId}-limit` })
      return
    }

    // A receipt is arithmetic, so it skips the model.
    const text = (last?.text ?? '').trim()
    if (isReceiptRequest(text)) {
      await client.message(formatReceipt(await getUsage(turn.conversationId)), { idempotencyKey: `${turn.turnId}-receipt` })
      if (process.env.DEMO_MARKER) writeFileSync(process.env.DEMO_MARKER, String(Date.now()))
      return
    }
    if (JOIN_CODE.test(text)) {
      await resetUsage(turn.conversationId).catch(() => {})
      await client.message(WELCOME, { idempotencyKey: `${turn.turnId}-welcome` })
      return
    }

    // Tapback the message so the user knows it landed. Reactions do not count as outbound messages.
    if (last?.messageId && !turn.heldBack) {
      void client.action({ action: 'react', messageId: last.messageId, emoji: 'like' }, { idempotencyKey: `${turn.turnId}-ack` }).catch(() => {})
    }

    // Keep the typing bubble up while a lookup runs.
    let active = 0
    let timer: ReturnType<typeof setInterval> | undefined
    const busy = () => {
      if (active++ === 0) {
        void client.typing().catch(() => {})
        timer = setInterval(() => void client.typing().catch(() => {}), 5000)
      }
      return () => {
        if (--active === 0 && timer) clearInterval(timer)
      }
    }

    // Accounting must never break a reply.
    const track = (delta: Parameters<typeof addUsage>[1]) => waitUntil(addUsage(turn.conversationId, delta).catch(() => {}))
    let files = 0
    const compact = compactMessages(messages)
    const ownTools = makeTools({
      busy,
      conversation: compact.map(textOf).join('\n'),
      onRun: ({ ok, costUsd }) => track({ calls: 1, failed: ok ? 0 : 1, dataUsd: costUsd }),
      sendFile: async ({ filename, contentType, text }) => {
        // Keiki's dashboard preview holds replies back and fails the whole turn on any channel action.
        if (turn.heldBack) return false
        const sent = await client.sendFile({
          data: new TextEncoder().encode(text),
          filename,
          contentType,
          idempotencyKey: `${turn.turnId}-file-${files++}`,
        })
        if (!sent.ok) console.log(`⚠️ file not sent: ${sent.code} ${sent.status}`)
        return sent.ok
      },
    })
    // Only our own tools and instructions: Keiki's extra channel tools and instructions would add tokens to every step.
    // Plain text from the model is delivered as the reply.
    return streamText({
      model,
      instructions,
      messages: compact,
      tools: ownTools,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      stopWhen: stepCountIs(MAX_STEPS),
      prepareStep,
      experimental_transform: neutralPronouns(model),
      abortSignal,
      onStepFinish: ({ toolCalls, text }) => {
        for (const call of toolCalls) console.log(`🔧 ${call.toolName} ${JSON.stringify(call.input)}`)
        if (text.trim()) console.log(`💬 LinkedOut: ${text.trim().replace(/\n+/g, ' / ')}`)
      },
      // Keiki only records a failed turn, so without this the text would go unanswered.
      onError: async ({ error }) => {
        console.error('⚠️ model error', error instanceof Error ? error.message : error)
        if (!abortSignal.aborted) await client.message(UNAVAILABLE, { idempotencyKey: `${turn.turnId}-unavailable` }).catch(() => {})
      },
      onFinish: async ({ totalUsage, steps }) => {
        track({ tokensIn: totalUsage.inputTokens ?? 0, tokensOut: totalUsage.outputTokens ?? 0 })
        if (!abortSignal.aborted && !steps.some((step) => step.text.trim())) {
          console.log('⚠️ empty reply, sending the fallback')
          await client.message(FALLBACK, { idempotencyKey: `${turn.turnId}-fallback` })
        }
        console.log(`   tokens in ${totalUsage.inputTokens ?? '?'} / out ${totalUsage.outputTokens ?? '?'}`)
        // Lets scripts/record-demo.sh know the reply is out (local only; Vercel's filesystem is read-only).
        if (process.env.DEMO_MARKER) writeFileSync(process.env.DEMO_MARKER, String(Date.now()))
      },
    })
  },
})
