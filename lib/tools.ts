import { tool } from 'ai'
import { z } from 'zod'
import { MonidError, runMonid } from './monid'

// Every tool runs a free Monid endpoint, so the agent costs $0 in data per text.
// Tools return { found: false } or { error } instead of throwing, so the model can retry another way.

type Hooks = { busy?: () => () => void }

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
    pronouns: 'not stated: refer to this person by name or as they/them',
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

export function makeTools(hooks: Hooks = {}) {
  return {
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
          const body = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== ''))
          if (!body.limit) body.limit = 6
          return { people: people(await runMonid('sft', '/free/linkedin/search', { body })) }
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
            await runMonid('sft', '/free/people/search-by-description', { body: { description, limit: limit ?? 6 } }),
          ),
        })),
    }),

    get_profile: tool({
      description:
        'Get the full public LinkedIn profile behind a profile URL: headline, bio, work history with dates, ' +
        'education and skills. Use it before writing a personalized intro, or when asked about someone.',
      inputSchema: z.object({ url: z.string().describe('https://www.linkedin.com/in/<handle>') }),
      execute: ({ url }) =>
        guarded(hooks, async () => trimProfile(await runMonid('sft', '/free/linkedin/enrich', { body: { url } }))),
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
          return (await runMonid('sft', '/free/people/enrich', { body }, 150_000)) as Record<string, unknown>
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
          const out = (await runMonid('tinyfish', '/free/search', {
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
      description: 'Read the text of up to 3 web pages (company careers or about page, a blog post, an article).',
      inputSchema: z.object({ urls: z.array(z.string()).min(1).max(3) }),
      execute: ({ urls }) =>
        guarded(hooks, async () => {
          const out = (await runMonid('tinyfish', '/free/fetch', { body: { urls, format: 'markdown' } })) as {
            results?: Array<{ url?: string; title?: string; text?: string }>
            errors?: unknown[]
          }
          return {
            pages: (out?.results ?? []).map((r) => ({ url: r.url, title: r.title, text: r.text?.slice(0, 4000) })),
            errors: out?.errors,
          }
        }),
    }),
  }
}
