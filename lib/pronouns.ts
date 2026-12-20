import { generateText, type LanguageModel, type TextStreamPart, type ToolSet } from 'ai'

// Profiles rarely state pronouns and small models guess them from names, even when told not to. Asking is not enough,
// so each reply is checked before it is delivered and rewritten only when it contains a guess.

const GENDERED = /\b(he|him|his|himself|she|her|hers|herself)\b/i

export const guessesPronouns = (text: string) => GENDERED.test(text)

export async function neutralize(text: string, model: LanguageModel): Promise<string> {
  if (!guessesPronouns(text)) return text
  try {
    const { text: rewritten } = await generateText({
      model,
      instructions:
        'Rewrite the text so it never uses he, him, his, she, her or hers: use the person\'s name or they/them/their, and fix verb agreement. ' +
        'Change nothing else. Keep every name, email, link, number and line break. Output only the text.',
      prompt: text,
      maxOutputTokens: 2000,
    })
    const links = text.match(/\S+@\S+|linkedin\.com\/\S+/g) ?? []
    return rewritten.trim() && links.every((l) => rewritten.includes(l)) ? rewritten.trim() : text
  } catch {
    return text // A slip in wording is better than no reply.
  }
}

/** streamText transform: holds each text block until it is complete, then passes on the checked version. */
export const neutralPronouns =
  (model: LanguageModel) =>
  <T extends ToolSet>() => {
    const blocks = new Map<string, string>()
    return new TransformStream<TextStreamPart<T>, TextStreamPart<T>>({
      async transform(part, controller) {
        if (part.type === 'text-delta') {
          blocks.set(part.id, (blocks.get(part.id) ?? '') + part.text)
          return
        }
        if (part.type === 'text-end') {
          const text = blocks.get(part.id)
          blocks.delete(part.id)
          if (text) controller.enqueue({ type: 'text-delta', id: part.id, text: await neutralize(text, model) } as TextStreamPart<T>)
        }
        controller.enqueue(part)
      },
    })
  }
