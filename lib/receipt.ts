// Measured usage per conversation, so "receipt" answers with what was actually billed, not an estimate.
// Kept in Upstash Redis when configured (the same store as the global cap), otherwise in this process's memory.

export type Usage = { calls: number; failed: number; dataUsd: number; tokensIn: number; tokensOut: number }

// LinkedIn's own list price for Sales Navigator Core, monthly billing (checked Dec 19, 2026).
// https://business.linkedin.com/sell/sales-navigator/compare-plans
export const SALES_NAVIGATOR_USD = 119.99

const EMPTY: Usage = { calls: 0, failed: 0, dataUsd: 0, tokensIn: 0, tokensOut: 0 }
const TTL_SECONDS = 30 * 86_400

// On globalThis so Next's dev reloads do not wipe it.
const memory: Map<string, Usage> = ((globalThis as { __linkedoutUsage?: Map<string, Usage> }).__linkedoutUsage ??= new Map())

function redis() {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN
  if (!url || !token) return undefined
  return async (commands: unknown[][]) => {
    const res = await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(commands),
    })
    if (!res.ok) throw new Error(`Redis ${res.status}`)
    return (await res.json()) as Array<{ result: unknown }>
  }
}

const keyOf = (conversationId: string) => `linkedout:usage:${conversationId}`

export async function addUsage(conversationId: string, delta: Partial<Usage>): Promise<void> {
  const run = redis()
  if (!run) {
    const total = { ...(memory.get(conversationId) ?? EMPTY) }
    for (const k of Object.keys(EMPTY) as Array<keyof Usage>) total[k] += delta[k] ?? 0
    memory.set(conversationId, total)
    return
  }
  const key = keyOf(conversationId)
  await run([
    ...Object.entries(delta).map(([field, by]) => ['HINCRBYFLOAT', key, field, by]),
    ['EXPIRE', key, TTL_SECONDS],
  ])
}

export async function getUsage(conversationId: string): Promise<Usage> {
  const run = redis()
  if (!run) return { ...(memory.get(conversationId) ?? EMPTY) }
  const [{ result }] = await run([['HGETALL', keyOf(conversationId)]])
  const flat = (result as string[] | null) ?? []
  const usage = { ...EMPTY }
  for (let i = 0; i < flat.length; i += 2) {
    if (flat[i] in usage) usage[flat[i] as keyof Usage] = Number(flat[i + 1])
  }
  return usage
}

export async function resetUsage(conversationId: string): Promise<void> {
  memory.delete(conversationId)
  await redis()?.([['DEL', keyOf(conversationId)]])
}

export const isReceiptRequest = (text: string) => /^\s*(show\s+(me\s+)?(the\s+|my\s+)?)?receipt\s*[.!?]*\s*$/i.test(text)

export function formatReceipt(u: Usage): string {
  if (!u.calls && !u.tokensIn) return 'Nothing on your receipt yet. Text me who you want to reach.'
  const failed = u.failed ? ` (${u.failed} failed)` : ''
  return [
    '🧾 This chat so far',
    `Monid calls: ${u.calls}${failed}`,
    `Data billed: $${u.dataUsd.toFixed(u.dataUsd > 0 && u.dataUsd < 0.01 ? 4 : 2)}`,
    `Model tokens: ${(u.tokensIn + u.tokensOut).toLocaleString('en-US')} (billed to whoever hosts me)`,
    `LinkedIn Sales Navigator Core: $${SALES_NAVIGATOR_USD}/mo`,
  ].join('\n')
}
