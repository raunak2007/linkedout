// Chat with the agent in your terminal, no Keiki or phone needed:
//   npm run try                      (interactive)
//   npm run try -- "find ML engineers at Anthropic"   (one message)
import 'dotenv/config'
import { config } from 'dotenv'
import { createInterface } from 'node:readline/promises'
import { generateText, stepCountIs, type ModelMessage } from 'ai'

config({ path: '.env.local' })

const { instructions, model } = await import('../lib/agent')
const { makeTools } = await import('../lib/tools')

const history: ModelMessage[] = []
const tools = makeTools({
  busy: () => {
    process.stdout.write('  …typing\n')
    return () => {}
  },
})

async function send(text: string) {
  history.push({ role: 'user', content: text })
  const result = await generateText({ model, instructions, messages: history, tools, stopWhen: stepCountIs(12) })
  for (const step of result.steps) {
    for (const call of step.toolCalls) console.log(`  [tool] ${call.toolName} ${JSON.stringify(call.input)}`)
  }
  history.push(...result.response.messages)
  console.log(`\nLinkedOut: ${result.text}\n`)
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
