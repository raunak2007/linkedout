import { writeFileSync } from 'node:fs'
import { createKeikiHandler } from '@onkeiki/ai-sdk'
import { waitUntil } from '@vercel/functions'
import { stepCountIs, streamText } from 'ai'
import { instructions, model } from '@/lib/agent'
import { makeTools } from '@/lib/tools'

// Monid lookups can take up to a minute each; give a turn room to run several.
export const maxDuration = 300

// Keiki POSTs one signed turn per inbound message. The handler verifies it,
// acknowledges right away and keeps the model running with waitUntil.
export const POST = createKeikiHandler({
  waitUntil,
  onTurn: async ({ turn, client, instructions: keikiInstructions, messages, tools, prepareStep, abortSignal }) => {
    // Tapback the message so the user knows it landed. Reactions do not count as outbound messages.
    const last = turn.messages.at(-1)
    console.log(`\n📱 user: ${last?.text ?? ''}`)
    if (last?.messageId) {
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

    return streamText({
      model,
      instructions: [instructions, keikiInstructions].filter(Boolean).join('\n\n'),
      messages,
      tools: { ...(await tools()), ...makeTools({ busy }) },
      stopWhen: stepCountIs(12),
      prepareStep,
      abortSignal,
      onStepFinish: ({ toolCalls }) => {
        for (const call of toolCalls) {
          if (!call.toolName.startsWith('keiki')) console.log(`🔧 ${call.toolName} ${JSON.stringify(call.input)}`)
        }
      },
      onFinish: ({ text }) => {
        if (text) console.log(`💬 LinkedOut: ${text.length > 140 ? text.slice(0, 140) + '…' : text}`)
        // Lets scripts/record-demo.sh know the reply is out.
        if (process.env.DEMO_MARKER) writeFileSync(process.env.DEMO_MARKER, String(Date.now()))
      },
    })
  },
})
