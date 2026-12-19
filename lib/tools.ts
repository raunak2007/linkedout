import { tool } from 'ai'
import { z } from 'zod'
import { fileName, toCsv, toVCard, ungrounded, type Lead } from './files'
import { MonidError, runMonid, type RunReport } from './monid'

// Every tool runs a free Monid endpoint, so data is billed at $0 per text.
// Tools return { found: false } or { error } instead of throwing, so the model can retry another way.

export type OutFile = { filename: string; contentType: string; text: string }

type Hooks = {
  busy?: () => () => void
  /** Called after every Monid call with what it was billed. */
  onRun?: (report: RunReport) => void
  /** Sends a file into the conversation; resolves false if it was not delivered. */
  sendFile?: (file: OutFile) => Promise<boolean>
  /** The conversation so far, used to check that files only contain details that were really found. */
  conversation?: string
}

async function guarded<T>(hooks: Hooks, fn: () => Promise<T>): Promise<T | { found: false; note: string } | { error: string }> {
  const done = hooks.busy?.() ?? (() => {})
  try {
    return await fn()
  } catch (err) {
    if (err instanceof MonidError && err.status === 404) {
      return { found: false, note: 'No match. Try fewer filters, a different spelling, or another tool.' }
    }
    if (err instanceof MonidError && err.status === 429) {
      return { error: 'Daily free limit reached for this lookup. Tell the user to try again later.' }
    }
    return { error: err instanceof Error ? err.message : String(err) }
  } finally {
    done()
  }
}

type Person = { name?: string; title?: string; company?: string; location?: string; headline?: string; linkedinUrl?: string | null }

function people(output: unknown): Person[] {
  const list = (output as { people?: Person[] })?.people ?? (Array.isArray(output) ? (output as Person[]) : [])
  return list.map(({ name, title, company, location, linkedinUrl }) => ({ name, title, company, location, linkedinUrl }))
}

type Profile = Record<string, unknown> & {
  experience?: Array<Record<string, unknown>>
  education?: Array<Record<string, unknown>>
  skills?: unknown[]
  bio?: string
}

function trimProfile(output: unknown) {
  const p = ((output as { person?: Profile })?.person ?? output) as Profile
  return {
    name: p.name,
    pronouns: PRONOUN_RULE,
    headline: p.headline,
    title: p.title,
    company: p.company,
    location: p.location,
    followers: p.followers,
    linkedinUrl: p.linkedinUrl,
    bio: typeof p.bio === 'string' ? p.bio.slice(0, 600) : undefined,
    experience: p.experience?.slice(0, 6),
    education: p.education?.slice(0, 3),
    skills: p.skills?.slice(0, 12),
  }
}

const leadSchema = z.object({
  name: z.string().min(1).max(120),
  title: z.string().max(200).optional(),
  company: z.string().max(200).optional(),
  location: z.string().max(200).optional(),
  linkedinUrl: z.string().max(300).optional(),
  email: z.string().max(200).optional(),
  emailVerified: z.boolean().optional().describe('true only if the email lookup said it was verified'),
})

/** Models sometimes send "" for a filter they mean to skip, which Monid rejects. */
const present = (filters: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined && v !== ''))

const PRONOUN_RULE = 'Nobody here has stated pronouns. Write their name or they/them/their. Do not write he, his, him, she or her.'

const PROFILES_TO_COMPARE = 4

export function makeTools(hooks: Hooks = {}) {
  let found = hooks.conversation ?? ''
  const run = async (provider: string, endpoint: string, input: Parameters<typeof runMonid>[2], timeoutMs?: number) => {
    const output = await runMonid(provider, endpoint, input, { timeoutMs, onRun: hooks.onRun })
    found += '\n' + JSON.stringify(output)
    return output
  }
  const deliver = async (leads: Lead[], file: OutFile) => {
    const missing = leads.flatMap((l) => ungrounded(l, found))
    if (missing.length) return { error: `Not sent. These were never found in this chat: ${missing.join(', ')}. Look them up first or leave them out.` }
    if (!hooks.sendFile) return { error: 'Files cannot be sent here.' }
    return (await hooks.sendFile(file)) ? { sent: file.filename } : { error: 'The file could not be delivered.' }
  }

  return {
    find_best_contact: tool({
      description:
        'Work out WHO the user should contact at a company for a specific goal. Searches people, reads the full profiles of ' +
        `the top ${PROFILES_TO_COMPARE} at once and returns them side by side, so you can pick one and rule the others out. ` +
        'Use it for "who should I talk to at X about Y" or "right person for Y". Do not call find_people or get_profile as well.',
      inputSchema: z.object({
        company: z.string().describe('Full current employer name'),
        title: z.string().describe("Job title most likely to own this goal, e.g. 'University Recruiter'. Keep it short."),
        location: z.string().optional(),
      }),
      execute: (input) =>
        guarded(hooks, async () => {
          const search = (filters: Record<string, string | undefined>) =>
            run('sft', '/free/linkedin/search', { body: { ...present(filters), limit: 8 } }).then(people, (err) => {
              if (err instanceof MonidError && err.status === 404) return []
              throw err
            })
          let matches = await search(input)
          // Niche titles often match nobody. Widen once, to the last word of the title ("University Recruiter" -> "Recruiter").
          const broader = input.title.trim().split(/\s+/).at(-1)!
          if (!matches.length && broader !== input.title.trim()) matches = await search({ company: input.company, title: broader })
          const shortlist = matches.filter((p) => p.linkedinUrl).slice(0, PROFILES_TO_COMPARE)
          if (!shortlist.length) return { found: false as const, note: 'Nobody matched. Try a broader title.' }
          const candidates = await Promise.all(
            shortlist.map(async (person) => {
              try {
                const { bio, headline, experience } = trimProfile(
                  await run('sft', '/free/linkedin/enrich', { body: { url: person.linkedinUrl } }),
                )
                return { ...person, headline, bio: bio?.slice(0, 400), experience: experience?.slice(0, 3) }
              } catch {
                return { ...person, note: 'Full profile unavailable; judge on title only and say so.' }
              }
            }),
          )
          return { writingRule: PRONOUN_RULE, candidates, alsoMatched: matches.length - shortlist.length }
        }),
    }),

    save_contact: tool({
      description:
        'Text the user a contact card (.vcf) they can tap to save to their phone. Use when they say "save them" or "send me ' +
        'their contact". Only pass details already found in this chat.',
      inputSchema: leadSchema,
      execute: (lead) =>
        guarded(hooks, () => deliver([lead], { filename: fileName(lead.name, 'vcf'), contentType: 'text/vcard', text: toVCard(lead) })),
    }),

    export_leads: tool({
      description:
        'Text the user a CSV of people found in this chat, ready for a spreadsheet or CRM. Use for "export", "send me the list". ' +
        'Only pass people and details already found in this chat. Copy each title and linkedinUrl exactly as shown earlier.',
      inputSchema: z.object({ leads: z.array(leadSchema).min(1).max(25) }),
      execute: ({ leads }) =>
        guarded(hooks, () => deliver(leads, { filename: 'linkedout-leads.csv', contentType: 'text/csv', text: toCsv(leads) })),
    }),

    find_people: tool({
      description:
        'Search public LinkedIn profiles by current title, company, location and/or keywords (at least one). ' +
        'Returns up to 10 people with name, title, company, location and linkedinUrl. Fast (~6s). ' +
        'Filters narrow the result, so if nothing comes back drop keywords first, then location.',
      inputSchema: z.object({
        title: z.string().optional().describe("Current job title, e.g. 'Head of Growth'"),
        company: z.string().optional().describe('Full current employer name, e.g. "Anthropic"'),
        location: z.string().optional().describe('City or country, e.g. "San Francisco"'),
        keywords: z.string().optional().describe('Plain words that must all appear in the profile'),
        limit: z.number().int().min(1).max(10).optional(),
      }),
      execute: (input) =>
        guarded(hooks, async () => {
          const body = present(input)
          if (!body.limit) body.limit = 6
          return { people: people(await run('sft', '/free/linkedin/search', { body })) }
        }),
    }),

    describe_and_find_people: tool({
      description:
        'Find people from a plain-English description when the structured search is too rigid, e.g. ' +
        '"seed-stage fintech founders in NYC who used to work at Stripe". Up to 10 people. Slow (~1 min): ' +
        'prefer find_people when a title/company filter works.',
      inputSchema: z.object({
        description: z.string().min(3).max(500),
        limit: z.number().int().min(1).max(10).optional(),
      }),
      execute: ({ description, limit }) =>
        guarded(hooks, async () => ({
          people: people(
            await run('sft', '/free/people/search-by-description', { body: { description, limit: limit ?? 6 } }),
          ),
        })),
    }),

    get_profile: tool({
      description:
        'Get the full public LinkedIn profile behind a profile URL: headline, bio, work history with dates, ' +
        'education and skills. Use it before writing a personalized intro, or when asked about someone.',
      inputSchema: z.object({ url: z.string().describe('https://www.linkedin.com/in/<handle>') }),
      execute: ({ url }) =>
        guarded(hooks, async () => trimProfile(await run('sft', '/free/linkedin/enrich', { body: { url } }))),
    }),

    find_work_email: tool({
      description:
        "Find a person's work email so the user can reach them without paying for InMail. Pass their " +
        'LinkedIn URL (preferred) or firstName + lastName + companyDomain. Can take up to a minute. ' +
        'Returns email, whether it was verified, and employer.',
      inputSchema: z.object({
        url: z.string().optional(),
        firstName: z.string().optional(),
        lastName: z.string().optional(),
        companyDomain: z.string().optional().describe('e.g. anthropic.com'),
      }),
      execute: (input) =>
        guarded(hooks, async () => {
          const body = input.url
            ? { url: input.url }
            : { firstName: input.firstName, lastName: input.lastName, companyDomain: input.companyDomain }
          return (await run('sft', '/free/people/enrich', { body }, 150_000)) as Record<string, unknown>
        }),
    }),

    web_search: tool({
      description:
        'Search the live web or news. Use for company research (funding, launches, hiring), recent news about ' +
        'a person, or to find a company\'s domain. Returns titles, urls and snippets.',
      inputSchema: z.object({
        query: z.string(),
        news: z.boolean().optional().describe('true for recent news articles'),
      }),
      execute: ({ query, news }) =>
        guarded(hooks, async () => {
          const out = (await run('tinyfish', '/free/search', {
            queryParams: { query, ...(news ? { domain_type: 'news' } : {}) },
          })) as { results?: Array<Record<string, unknown>> }
          const results = (out?.results ?? []).slice(0, 6).map(({ title, url, snippet, site_name, published_date, date }) => ({
            title,
            url,
            snippet,
            site: site_name,
            date: published_date ?? date,
          }))
          return { results }
        }),
    }),

    read_page: tool({
      description: 'Read the text of up to 2 web pages (company careers or about page, a blog post, an article).',
      inputSchema: z.object({ urls: z.array(z.string()).min(1).max(2) }),
      execute: ({ urls }) =>
        guarded(hooks, async () => {
          const out = (await run('tinyfish', '/free/fetch', { body: { urls, format: 'markdown' } })) as {
            results?: Array<{ url?: string; title?: string; text?: string }>
            errors?: unknown[]
          }
          return {
            pages: (out?.results ?? []).map((r) => ({ url: r.url, title: r.title, text: r.text?.slice(0, 2500) })),
            errors: out?.errors,
          }
        }),
    }),
  }
}
