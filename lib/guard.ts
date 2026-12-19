import type { ModelMessage } from 'ai'
import type { KeikiTurn } from '@onkeiki/channels'

// Spend controls. Everything here runs before the model, so a blocked turn costs 0 tokens.

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name])
  return Number.isFinite(v) && v > 0 ? v : fallback
}

export const LIMITS = {
  perHour: num('LIMIT_PER_HOUR', 8), // texts one conversation can send per hour
  perDay: num('LIMIT_PER_DAY', 25), // ...and per 24 hours
  globalPerDay: num('LIMIT_GLOBAL_PER_DAY', 300), // all conversations together (needs Upstash, see below)
  maxInputChars: num('MAX_INPUT_CHARS', 400), // longer texts are cut
  historyMessages: num('HISTORY_MESSAGES', 12), // earlier turns the model sees
  historyChars: num('HISTORY_CHARS', 1200), // per earlier message
}

export type Verdict = { ok: true } | { ok: false; notice?: string }

/** Per-conversation rate limit from Keiki's timestamped history. Only the first over-limit text gets a notice. */
export function checkConversation(turn: KeikiTurn): Verdict {
  const now = Date.now()
  const times = turn.history
    .filter((h) => h.role === 'user' && h.at)
    .map((h) => Date.parse(h.at!))
    .filter((t) => Number.isFinite(t))
  // This turn's own messages may or may not already be in history; count them as one more text.
  const lastHour = times.filter((t) => now - t < 3_600_000).length + 1
  const lastDay = times.filter((t) => now - t < 86_400_000).length + 1
  if (lastDay > LIMITS.perDay) {
    return lastDay === LIMITS.perDay + 1 ? { ok: false, notice: "You've hit today's limit for LinkedOut. Try again tomorrow." } : { ok: false }
  }
  if (lastHour > LIMITS.perHour) {
    return lastHour === LIMITS.perHour + 1 ? { ok: false, notice: "That's a lot of texts in an hour. Give me a bit and try again." } : { ok: false }
  }
  return { ok: true }
}

/**
 * Global daily cap across all conversations, so rotating phone numbers can't get around the per-conversation limit.
 * Uses Upstash Redis over REST when UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are set (free tier is plenty);
 * without them it is skipped, and your Anthropic spend limit is the backstop.
 */
export async function checkGlobal(): Promise<Verdict> {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN
  if (!url || !token) return { ok: true }
  const key = `linkedout:turns:${new Date().toISOString().slice(0, 10)}`
  try {
    const res = await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify([
        ['INCR', key],
        ['EXPIRE', key, 172800],
      ]),
    })
    const [{ result: count }] = (await res.json()) as Array<{ result: number }>
    if (count > LIMITS.globalPerDay) {
      return count === LIMITS.globalPerDay + 1 ? { ok: false, notice: 'LinkedOut is at capacity for today. Try again tomorrow.' } : { ok: false }
    }
  } catch {
    // A Redis outage should not take the agent down; the spend limit still applies.
  }
  return { ok: true }
}

export function textOf(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content
  if (!Array.isArray(message.content)) return ''
  return message.content.map((part) => ('text' in part && typeof part.text === 'string' ? part.text : '')).join('')
}

export const JOIN_CODE = /^(\[[^\]]*\]\s*)?K-[A-Z0-9]{4,10}\s*$/

/**
 * Shrinks what the model reads: starts after the latest join code (texting it again = fresh chat), keeps the last few
 * messages, drops images and files, and caps each message's length. Tool calls from earlier turns are not resent.
 */
export function compactMessages(messages: ModelMessage[]): ModelMessage[] {
  let start = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && JOIN_CODE.test(textOf(messages[i]).trim())) {
      start = i
      break
    }
  }
  const kept = messages
    .slice(start)
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, text: textOf(m).trim() }))
    .filter((m) => m.text)
    .slice(-LIMITS.historyMessages)
  // The model API wants the conversation to open with the user.
  while (kept.length && kept[0].role !== 'user') kept.shift()

  return kept.map((m, i) => {
    const last = i === kept.length - 1
    const cap = last && m.role === 'user' ? LIMITS.maxInputChars : LIMITS.historyChars
    const text = m.text.length > cap ? m.text.slice(0, cap) + ' […]' : m.text
    return { role: m.role, content: text } as ModelMessage
  })
}
