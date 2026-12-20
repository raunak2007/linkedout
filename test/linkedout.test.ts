import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { chooseModel, FREE_MODEL } from '../lib/agent'
import { toCsv, toVCard, ungrounded } from '../lib/files'
import { guessesPronouns } from '../lib/pronouns'
import { addUsage, formatReceipt, getUsage, isReceiptRequest, resetUsage } from '../lib/receipt'
import { makeTools, type OutFile } from '../lib/tools'

const realFetch = globalThis.fetch
afterEach(() => void (globalThis.fetch = realFetch))
process.env.MONID_API_KEY = 'test'
delete process.env.UPSTASH_REDIS_REST_URL
delete process.env.KV_REST_API_URL

type Body = { endpoint: string; input: { body: Record<string, unknown> } }
function fakeMonid(answer: (b: Body) => { output?: unknown; http?: number; cost?: number }) {
  const calls: Body[] = []
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Body
    calls.push(body)
    const { output, http = 200, cost = 0 } = answer(body)
    return Response.json({ status: 'COMPLETED', output, cost: { value: cost }, providerResponse: { httpStatus: http } })
  }) as typeof fetch
  return calls
}
// Tools are called directly, without a model.
const call = (t: unknown, input: unknown) => (t as { execute: (i: unknown, o: unknown) => Promise<any> }).execute(input, {})
const person = (n: number) => ({ name: `Person ${n}`, title: 'Recruiter', linkedinUrl: `https://www.linkedin.com/in/p${n}` })

test('vCard escapes separators and newlines, and flags unverified emails', () => {
  const card = toVCard({ name: 'Ana Maria Silva', company: 'A, B; C', title: 'x\nEND:VCARD', email: 'a@b.co' })
  assert.match(card, /^N:Silva;Ana Maria;;;\r$/m)
  assert.match(card, /^ORG:A\\, B\\; C\r$/m)
  assert.equal(card.match(/^END:VCARD/gm)?.length, 1)
  assert.match(card, /email not verified/)
})

test('CSV quotes cells and defuses formulas', () => {
  const csv = toCsv([{ name: '=HYPERLINK("x")', title: 'a, b' }])
  assert.match(csv, /"'=HYPERLINK\(""x""\)","a, b"/)
})

test('ungrounded catches an invented email', () => {
  const lead = { name: 'Ana Silva', email: 'ana@b.co', linkedinUrl: 'https://linkedin.com/in/ana/' }
  assert.deepEqual(ungrounded(lead, '1. Ana Silva https://linkedin.com/in/ana'), ['ana@b.co'])
})

test('receipt totals what was measured and resets', async () => {
  await addUsage('c', { calls: 2, dataUsd: 0.002 })
  await addUsage('c', { calls: 1, failed: 1, tokensIn: 1000, tokensOut: 50 })
  const text = formatReceipt(await getUsage('c'))
  assert.match(text, /Monid calls: 3 \(1 failed\)/)
  assert.match(text, /\$0\.0020/)
  assert.match(text, /1,050/)
  await resetUsage('c')
  assert.match(formatReceipt(await getUsage('c')), /Nothing/)
})

test('only a bare receipt request skips the model', () => {
  for (const t of ['receipt', 'Receipt!', 'show me my receipt']) assert.ok(isReceiptRequest(t), t)
  for (const t of ['find receipt startups', 'receipt for Ana']) assert.ok(!isReceiptRequest(t), t)
})

test('find_best_contact compares four profiles and survives one failing', async () => {
  const runs: boolean[] = []
  fakeMonid(({ endpoint, input }) => {
    if (endpoint.endsWith('search')) return { output: { people: [1, 2, 3, 4, 5, 6].map(person) } }
    return String(input.body.url).endsWith('p2') ? { http: 500 } : { output: { person: { bio: 'Hires new grads' } } }
  })
  const out = await call(makeTools({ onRun: (r) => runs.push(r.ok) }).find_best_contact, { company: 'Acme', title: 'Recruiter' })
  assert.equal(out.candidates.length, 4)
  assert.match(out.candidates[1].note, /unavailable/)
  assert.equal(out.alsoMatched, 2)
  assert.deepEqual([runs.length, runs.filter((ok) => !ok).length], [5, 1])
})

test('find_best_contact widens a title that matches nobody', async () => {
  const calls = fakeMonid(({ endpoint, input }) => {
    if (!endpoint.endsWith('search')) return { output: { person: {} } }
    return input.body.title === 'Recruiter' ? { output: { people: [person(1)] } } : { http: 404 }
  })
  const out = await call(makeTools().find_best_contact, { company: 'Acme', title: 'University Recruiter', location: '' })
  assert.ok(!('location' in calls[0].input.body), 'empty filters are dropped')
  assert.equal(out.candidates.length, 1)
  assert.equal(calls[1].input.body.title, 'Recruiter')
})

test('files go out only with details found in the chat', async () => {
  const sent: OutFile[] = []
  const tools = makeTools({ conversation: 'Ana Silva, ana@b.co', sendFile: async (f) => !!sent.push(f) })
  assert.match((await call(tools.save_contact, { name: 'Ana Silva', email: 'ana.silva@b.co' })).error, /never found/)
  assert.deepEqual(await call(tools.save_contact, { name: 'Ana Silva', email: 'ana@b.co' }), { sent: 'ana-silva.vcf' })
  assert.equal(sent.length, 1)
})

test('short links count as found, and files get full ones', () => {
  const lead = { name: 'Ana Silva', linkedinUrl: 'linkedin.com/in/ana' }
  assert.deepEqual(ungrounded({ ...lead, linkedinUrl: 'https://www.linkedin.com/in/ana' }, 'Ana Silva\nlinkedin.com/in/ana'), [])
  assert.match(toVCard(lead), /URL:https:\/\/linkedin\.com\/in\/ana/)
})

test('guessed pronouns are caught, ordinary words are not', () => {
  for (const t of ['Her profile says', 'ask him', 'if she replies']) assert.ok(guessesPronouns(t), t)
  for (const t of ['Their profile', 'Sheila at Hershey', 'the history there']) assert.ok(!guessesPronouns(t), t)
})

test('a deployment without model keys uses the free gateway model, and AI_GATEWAY_MODEL beats a Claude key', () => {
  const id = (env: Record<string, string>) => {
    const m = chooseModel(env)
    return typeof m === 'string' ? m : `${m.provider} ${m.modelId}`
  }
  assert.equal(id({}), FREE_MODEL)
  assert.equal(id({ ANTHROPIC_API_KEY: 'k', AI_GATEWAY_MODEL: 'openai/gpt-4.1-mini' }), 'openai/gpt-4.1-mini')
  assert.match(id({ ANTHROPIC_API_KEY: 'k', GOOGLE_GENERATIVE_AI_API_KEY: 'k' }), /^google.* gemini-3\.5-flash-lite$/)
  assert.match(id({ ANTHROPIC_API_KEY: 'k' }), /^anthropic.* claude-haiku-5-5$/)
  assert.match(id({ OPENAI_API_KEY: 'k' }), /^openai.* gpt-4\.1-mini$/)
})
