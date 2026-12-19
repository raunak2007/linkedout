// Minimal client for Monid's REST API (https://monid.ai/docs).
// POST /v1/run starts a run; async providers answer RUNNING and are polled at /v1/runs/:id.

const BASE = (process.env.MONID_API_BASE_URL ?? 'https://api.monid.ai').replace(/\/+$/, '') + '/v1'

type RunInput = { body?: Record<string, unknown>; queryParams?: Record<string, unknown> }

type Run = {
  runId?: string
  status?: string
  output?: unknown
  providerResponse?: { httpStatus?: number; error?: unknown; body?: unknown }
  cost?: { value?: number }
}

/** What one finished call was billed. */
export type RunReport = { endpoint: string; ok: boolean; costUsd: number }

export class MonidError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

function key(): string {
  const k = process.env.MONID_API_KEY?.trim()
  if (!k) throw new MonidError('MONID_API_KEY is not set')
  return k
}

async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${key()}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  if (!res.ok) throw new MonidError(`Monid ${path} ${res.status}: ${text.slice(0, 300)}`, res.status)
  return JSON.parse(text) as T
}

/** Runs one Monid endpoint and returns its output. Throws MonidError on failure; status 404 means "nothing found". */
export async function runMonid(
  provider: string,
  endpoint: string,
  input: RunInput,
  { timeoutMs = 120_000, onRun }: { timeoutMs?: number; onRun?: (report: RunReport) => void } = {},
): Promise<unknown> {
  let costUsd = 0
  let ok = false
  try {
    const output = await start(provider, endpoint, input, timeoutMs, (usd) => (costUsd = usd))
    ok = true
    return output
  } catch (err) {
    // A 404 is a lookup that worked and found nobody.
    ok = err instanceof MonidError && err.status === 404
    throw err
  } finally {
    onRun?.({ endpoint, ok, costUsd })
  }
}

async function start(provider: string, endpoint: string, input: RunInput, timeoutMs: number, billed: (usd: number) => void): Promise<unknown> {
  const started = Date.now()
  let run = await call<Run>('POST', '/run', { provider, endpoint, input })
  while (run.status === 'RUNNING' || run.status === 'PENDING' || run.status === 'QUEUED') {
    if (Date.now() - started > timeoutMs) throw new MonidError(`${endpoint} timed out`)
    await new Promise((r) => setTimeout(r, 2000))
    run = await call<Run>('GET', `/runs/${encodeURIComponent(run.runId ?? '')}`)
  }
  billed(run.cost?.value ?? 0)
  if (run.status !== 'COMPLETED') throw new MonidError(`${endpoint} ended ${run.status}`)
  const http = run.providerResponse?.httpStatus
  if (typeof http === 'number' && http >= 400) {
    const detail = JSON.stringify(run.providerResponse?.error ?? run.output ?? '').slice(0, 300)
    throw new MonidError(`${endpoint} returned ${http}: ${detail}`, http)
  }
  if (process.env.MONID_LOG === '1') {
    console.log(`   ↳ monid ${provider}${endpoint}  $${run.cost?.value ?? "?"}  ${((Date.now() - started) / 1000).toFixed(1)}s`)
  }
  return run.output
}
