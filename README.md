# LinkedOut

**Kill LinkedIn Premium.** LinkedOut is an agent you text on iMessage. It finds the right people, reads their full profiles, gets their work email and writes the intro: the things people pay Premium and Sales Navigator $40–$100/month for.

Built for the *We Kill Hackathon* with [Keiki](https://onkeiki.com) (iMessage) and [Monid](https://monid.ai) (data).

## What Premium charges for vs. what you text

| You pay LinkedIn for | Text LinkedOut |
|---|---|
| Sales Navigator people search | "ML engineers at Anthropic in SF" |
| Full profiles past the paywall | "tell me about the second one" |
| InMail credits | "get her email" → a verified work email, if public sources have one |
| Account insights | "what's Anthropic been up to? any hiring news?" |
| Writing the message | "write me a connection note" / "draft a cold email asking for a referral" |

Every data call goes to a **free** Monid endpoint, so the data costs $0 per text. You pay only for the model.

## How it works

```
iMessage ──▶ Keiki ──signed turn──▶ /api/keiki (Next.js + AI SDK 7)
                                      │  model picks tools
                                      ├─ find_people              Monid sft /free/linkedin/search
                                      ├─ describe_and_find_people Monid sft /free/people/search-by-description
                                      ├─ get_profile              Monid sft /free/linkedin/enrich
                                      ├─ find_work_email          Monid sft /free/people/enrich
                                      ├─ web_search               Monid tinyfish /free/search
                                      └─ read_page                Monid tinyfish /free/fetch
           ◀── reply text ── Keiki ◀──┘
```

- `app/api/keiki/route.ts`: receives each turn, sends a tapback right away, keeps the typing bubble up while lookups run, and streams the model's reply back through Keiki.
- `lib/tools.ts`: the six tools. Each one returns `{ found: false }` or `{ error }` rather than throwing, so the model can retry another way.
- `lib/monid.ts`: a ~50-line client for Monid's REST API (`POST /v1/run`, polling `/v1/runs/:id`).
- `lib/agent.ts`: the model and the texting rules: plain text, short, never invent people or emails.
- `scripts/try.ts`: chat with the agent in your terminal without a phone.

## Run it

```sh
cp .env.example .env.local      # add MONID_API_KEY and ANTHROPIC_API_KEY (or OPENAI_API_KEY)
npm install
npm run try                     # chat in the terminal first
```

Then connect iMessage:

```sh
npm run dev                                   # terminal 1: app on :3000
npx @onkeiki/cli dev --port 3000              # terminal 2: public tunnel (needs cloudflared)
npx @onkeiki/cli init --dispatch-url https://<tunnel>/api/keiki   # terminal 3: create/link the agent
```

`init` signs you in to Keiki, points an external-harness agent at the URL and writes `KEIKI_SIGNING_SECRET` to `.env.local`. Restart `npm run dev`, attach an iMessage line to the agent in the Keiki dashboard, and text it.

To deploy instead: push to Vercel, set the same env vars there and rerun `init` with your `https://<app>.vercel.app/api/keiki` URL.

## Record the demo automatically

```sh
npx @onkeiki/cli init          # once: sign in, pick or create the agent
scripts/serve.sh               # app + tunnel, points the agent at the tunnel
scripts/record-demo.sh +1XXXXXXXXXX   # your Keiki line's number
```

`record-demo.sh` puts Messages beside a live log of the agent's tool calls, sends each demo text from the Messages app, waits for the agent to finish each reply and records the screen. The chat list is cropped out. The finished clip goes to `demo/linkedout-demo.mp4` and is sped up to fit X's 140-second limit if needed.

## Demo script

1. `find me recruiters at Anthropic in the US`
2. `tell me about the second one`
3. `get their work email`
4. `what's Anthropic hiring for right now?`
5. `write a short cold email asking about new-grad ML roles. I'm a CMU CS student who built <your project>`

## Limits

Free Monid tiers are rate limited per workspace: LinkedIn search and profile lookups are 30/day each, email lookups 30/day, and all sft tools together 300/day. Web search allows 500/hour. Only public profile data is returned. The agent never guesses emails.

## License

MIT
