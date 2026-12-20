# LinkedOut

**Killed: LinkedIn Sales Navigator, [$119.99/month](https://business.linkedin.com/sell/sales-navigator/compare-plans).**

Sales Navigator gives you a list of people. LinkedOut tells you **which one to contact**. Text it a goal over iMessage and it reads the top profiles side by side, picks one, says why it ruled out the others, finds a work email, writes the intro and sends you a contact card to tap and save.

**Try it:** text `K-U6VNX3` to **+1 (779) 625-1378** from an iPhone, then ask "who should I talk to at [company] about [goal]?" The number is Keiki's shared line; the code connects you to LinkedOut. This hosted copy runs on free tiers (Gemini instead of the demo's Claude, and about seven of those questions a day across everyone), so your messages go to Google, which may use them to improve its products.

```
you:  who should I talk to at Anthropic about new-grad ML roles?
you:  get their work email
you:  save them to my contacts          → a .vcf card in the thread
you:  export everyone you compared      → a .csv in the thread
you:  write them a short cold email
you:  receipt
```

**Measured on that exact conversation** (terminal run, live data, Dec 19, 2026): 8 Monid calls, 0 failed, **$0.00** in data, and 48,315 Claude Haiku 5.5 tokens.

Built for the *We Kill Hackathon* with [Keiki](https://onkeiki.com) (iMessage) and [Monid](https://monid.ai) (data).

## What Sales Navigator charges for vs. what you text

| Sales Navigator | Text LinkedOut |
|---|---|
| People search | "ML engineers at Anthropic in SF" |
| Working out who to contact: you open each profile | "who should I talk to at Stripe about a data role?" → one pick, with reasons |
| Full profiles | "tell me about the second one" |
| 50 InMail credits a month | "get their email" → a work email if public sources have one, marked verified or not |
| Lead lists | "export them" → a CSV file in the thread |
| Account research | "what's Anthropic been up to? any hiring news?" |

**What it does not replace:** saved-lead alerts, CRM sync, TeamLink and sending InMail inside LinkedIn. It never sends anything to the people it finds; you do.

Every data call goes to a **free** Monid endpoint, so data is billed at $0. Whoever hosts the agent pays for the model. Text `receipt` to see the calls, failures, billed cost and tokens measured for your chat.

## How it works

```
iMessage ──▶ Keiki ──signed turn──▶ /api/keiki (Next.js + AI SDK 7)
                                      │  model picks tools
                                      ├─ find_best_contact        1 search + up to 4 profiles in parallel
                                      ├─ find_people              Monid sft /free/linkedin/search
                                      ├─ describe_and_find_people Monid sft /free/people/search-by-description
                                      ├─ get_profile              Monid sft /free/linkedin/enrich
                                      ├─ find_work_email          Monid sft /free/people/enrich
                                      ├─ web_search               Monid tinyfish /free/search
                                      ├─ read_page                Monid tinyfish /free/fetch
                                      └─ save_contact, export_leads   .vcf / .csv sent through Keiki
           ◀── reply text ── Keiki ◀──┘
```

- `app/api/keiki/route.ts`: receives each turn, sends a tapback right away, keeps the typing bubble up while lookups run, and streams the model's reply back through Keiki.
- `lib/tools.ts`: the nine tools. Each one returns `{ found: false }` or `{ error }` rather than throwing, so the model can retry another way.
- `lib/files.ts`: contact cards and CSVs. A name, email or link that never appeared in the chat is refused, so a model slip can't put an invented address in your contacts.
- `lib/receipt.ts`: usage per conversation, from the cost Monid reports for each run. Answering `receipt` uses no model tokens.
- `lib/monid.ts`: a small client for Monid's REST API (`POST /v1/run`, polling `/v1/runs/:id`).
- `lib/agent.ts`: the model and the texting rules: plain text, short, never invent people or emails.
- `scripts/try.ts`: chat with the agent in your terminal without a phone.

## Run it

```sh
cp .env.example .env.local      # add MONID_API_KEY and ANTHROPIC_API_KEY (or OPENAI_API_KEY)
npm install
npm test                        # no keys or network needed
npm run try                     # chat in the terminal first
```

Then connect iMessage:

```sh
npm run dev                                   # terminal 1: app on :3000
npx @onkeiki/cli dev --port 3000              # terminal 2: public tunnel (needs cloudflared)
npx @onkeiki/cli init --dispatch-url https://<tunnel>/api/keiki   # terminal 3: create/link the agent
```

`init` signs you in to Keiki, points an external-harness agent at the URL and writes `KEIKI_SIGNING_SECRET` to `.env.local`. Restart `npm run dev`, attach an iMessage line to the agent in the Keiki dashboard, and text it.

To deploy instead, import the repo on Vercel, set `MONID_API_KEY` and `KEIKI_SIGNING_SECRET`, and rerun `init` with your `https://<app>.vercel.app/api/keiki` URL.

With no model key set, a deployment uses `openai/gpt-4.1-mini` on [Vercel AI Gateway](https://vercel.com/docs/ai-gateway)'s monthly free credit, which Vercel releases once a card is on file. To host it free without a card, set `GOOGLE_GENERATIVE_AI_API_KEY` from [Google AI Studio](https://aistudio.google.com/apikey); it runs `gemini-3.5-flash-lite`, and on that free tier Google may use the content to improve its products. Claude is on neither free tier, so set `ANTHROPIC_API_KEY` to run the model used in the demo and the measurements above. `AI_GATEWAY_MODEL` picks any other gateway model and overrides provider keys.

## Record the demo automatically

```sh
npx @onkeiki/cli init          # once: sign in, pick or create the agent
scripts/serve.sh               # app + tunnel, points the agent at the tunnel
scripts/record-demo.sh +1XXXXXXXXXX   # your Keiki line's number
```

`record-demo.sh` puts Messages beside a live log of the agent's tool calls, sends each demo text from the Messages app, waits for the agent to finish each reply and records the screen. The chat list is cropped out. The finished clip goes to `demo/linkedout-demo.mp4` and is sped up to fit X's 140-second limit if needed.

## Demo script

1. `who should I talk to at Anthropic about new-grad ML roles?`
2. `get their work email`
3. `save them to my contacts`
4. `write them a short cold email. I'm a CMU CS student, class of 2028, who builds AI agents`
5. `receipt`

## Limits

Free Monid tiers are rate limited per workspace: LinkedIn search and profile lookups are 30/day each, email lookups 30/day, and all sft tools together 300/day. Each "who should I talk to" question uses one search and up to four profile lookups, so a workspace gets about seven a day. Web search allows 500/hour. Only public profile data is returned. The agent is told never to guess emails. Receipts are kept in Upstash Redis when it is configured, otherwise in memory until the server restarts.

## License

MIT
