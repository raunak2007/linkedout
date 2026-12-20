// Chat with the agent in your terminal, no Keiki or phone needed:
//   npm run try                      (interactive)
//   npm run try -- "find ML engineers at Anthropic"   (one message)
import 'dotenv/config'
import { config } from 'dotenv'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { generateText, stepCountIs, type ModelMessage } from 'ai'

config({ path: '.env.local' })

const { FALLBACK, instructions, model, MAX_STEPS, MAX_OUTPUT_TOKENS } = await import('../lib/agent')
const { compactMessages, textOf } = await import('../lib/guard')
const { makeTools } = await import('../lib/tools')
const { neutralize } = await import('../lib/pronouns')
const { addUsage, formatReceipt, getUsage, isReceiptRequest } = await import('../lib/receipt')

const history: ModelMessage[] = []
const CHAT = 'terminal'

async function send(text: string) {
  if (isReceiptRequest(text)) return console.log(`\nLinkedOut: ${formatReceipt(await getUsage(CHAT))}\n`)
  history.push({ role: 'user', content: text })
  const messages = compactMessages(history)
  const tools = makeTools({
    conversation: messages.map(textOf).join('\n'),
    busy: () => {
      process.stdout.write('  …typing\n')
      return () => {}
    },
    onRun: ({ ok, costUsd }) => void addUsage(CHAT, { calls: 1, failed: ok ? 0 : 1, dataUsd: costUsd }),
    sendFile: async ({ filename, text }) => {
      const path = join(mkdtempSync(join(tmpdir(), 'linkedout-')), filename)
      writeFileSync(path, text)
      console.log(`  [file] ${path}`)
      return true
    },
  })
  const result = await generateText({
    model,
    instructions,
    messages,
    tools,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    stopWhen: stepCountIs(MAX_STEPS),
  })
  for (const step of result.steps) {
    for (const call of step.toolCalls) console.log(`  [tool] ${call.toolName} ${JSON.stringify(call.input)}`)
  }
  const reply = (await neutralize(result.text.trim(), model)) || FALLBACK
  await addUsage(CHAT, { tokensIn: result.totalUsage.inputTokens ?? 0, tokensOut: result.totalUsage.outputTokens ?? 0 })
  history.push({ role: 'assistant', content: reply })
  console.log(`\nLinkedOut: ${reply}\n  (tokens in ${result.totalUsage.inputTokens} / out ${result.totalUsage.outputTokens})\n`)
}

const oneShot = process.argv.slice(2).join(' ').trim()
if (oneShot) {
  await send(oneShot)
} else {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
  rl.setPrompt('you: ')
  rl.prompt()
  for await (const raw of rl) {
    const line = raw.trim()
    if (line === 'exit') break
    if (line) {
      if (!process.stdin.isTTY) console.log(line)
      rl.pause()
      await send(line)
      rl.resume()
    }
    rl.prompt()
  }
  rl.close()
}
