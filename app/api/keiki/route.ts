import { writeFileSync } from 'node:fs'
import { createKeikiHandler, keikiDelivered } from '@onkeiki/ai-sdk'
import { waitUntil } from '@vercel/functions'
import { stepCountIs, streamText, type ModelMessage } from 'ai'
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

    // Texting the join code again starts a fresh conversation: the model only sees what came after it.
    const fresh = sinceLastJoinCode(messages)

    const ownTools = makeTools({ busy })
    return streamText({
      model,
      instructions: [instructions, keikiInstructions].filter(Boolean).join('\n\n'),
      messages: fresh,
      tools: { ...(await tools()), ...ownTools },
      // Stop once the reply tool has delivered, so no follow-up text gets sent as an extra message.
      stopWhen: [stepCountIs(12), keikiDelivered],
      prepareStep,
      abortSignal,
      onStepFinish: ({ toolCalls, text }) => {
        // Plain text from the model is delivered as a message too.
        if (text.trim()) console.log(`💬 LinkedOut: ${text.trim().replace(/\n+/g, ' / ')}`)
        for (const call of toolCalls) {
          const input = call.input as Record<string, unknown>
          if (call.toolName in ownTools) console.log(`🔧 ${call.toolName} ${JSON.stringify(input)}`)
          else if (call.toolName === 'reply' && typeof input?.text === 'string') {
            console.log(`💬 LinkedOut: ${input.text.replace(/\n+/g, ' / ')}`)
          }
        }
      },
      onFinish: () => {
        // Lets scripts/record-demo.sh know the reply is out.
        if (process.env.DEMO_MARKER) writeFileSync(process.env.DEMO_MARKER, String(Date.now()))
      },
    })
  },
})

const JOIN_CODE = /^(\[[^\]]*\]\s*)?K-[A-Z0-9]{4,10}\s*$/

function textOf(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  return message.content.map((part) => ('text' in part && typeof part.text === 'string' ? part.text : '')).join('')
}

function sinceLastJoinCode(messages: ModelMessage[]): ModelMessage[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && JOIN_CODE.test(textOf(messages[i]).trim())) return messages.slice(i)
  }
  return messages
}
