# Front Door

An AI agent that visits a small business website the way a first-time customer does, and tells the owner what that customer could not find.

Every customer comes with the same five questions: when are you open, how do I reach you, where are you, what does it cost, how do I book or order. Front Door starts at the home page, follows links like a person would, tests the booking and ordering links, and writes a one-page scorecard for the owner in plain words, with the fixes that matter most first.

Every step is traced to [Sentry Agent Tracing](https://docs.sentry.io/product/agents/getting-started/): one agent span per site, a span for every model call (model, tokens, finish reason, the messages), and a span for every tool call (arguments, result, red when it fails), with the outgoing web requests nested under the tool that made them. The naive first version was built on purpose to see what the traces would show; see [What the traces showed](#what-the-traces-showed).

![The web page after checking Harbor Street Bikes: the agent's steps on the left, the scorecard on the right](docs/web-1440.png)

**Demo video:** https://youtu.be/NdNbPZgLdh8

## Try it

Needs Node 22.18 or newer (the scripts run `.ts` files directly) and pnpm.

```sh
pnpm install
pnpm check            # checks the three sample sites, no keys needed
pnpm start            # the web page at http://127.0.0.1:4321/ (watch the steps live)
pnpm test             # 18 tests, including the spans Sentry receives
```

With no keys a scripted model stands in, so you can see the whole loop (and a trace, if you add a DSN) without spending anything. For the real agent:

```sh
export ANTHROPIC_API_KEY=...     # Claude does the browsing and the judging
export SENTRY_DSN=...            # a free Sentry Developer plan includes Agent Tracing
pnpm check                       # the three sample sites
pnpm check https://example.com/  # any real site
```

Scorecards land in `reports/` (one HTML page per site) and every run's totals are appended to `reports/runs.json`. To compare the naive version with the current one:

```sh
FRONT_DOOR_TOOLS=raw pnpm check   # before: raw HTML tools
pnpm check                        # after: lean tools
pnpm compare                      # Markdown table of the latest run of each site in each mode
```

Options by environment: `CLAUDE_MODEL` (default `claude-sonnet-5-5`), `FRONT_DOOR_TOOLS` (`lean`, the default, or `raw` for the naive raw-HTML tools), `SENTRY_ENVIRONMENT`, `SENTRY_RELEASE` (defaults to `front-door@v2-lean` or `front-door@v1-raw`, so Sentry can compare the two).

## The sample sites

Three imaginary businesses in an imaginary town, served locally from `fixtures/`, each with a problem real small business sites have:

| Site | What a customer trips on |
|---|---|
| Harbor Street Bikes | Built with a page builder: every page carries about 280 KB of inline builder script. The hours are only in an image. "Book a repair" goes to a page that does not exist. No prices. |
| Juniper Family Dental | The home page and the hours page disagree (8 to 5 against 7:30 to 4:30, Friday open against closed). Booking means printing a PDF form and faxing it. |
| Kettle & Crumb | Nearly right: hours, phone, menu with prices. But "Order ahead" points at a site that does not answer. |

## How it is built

- `src/agent.ts`: the loop. Claude gets three tools (`fetch_page`, `check_link`, `report`) and up to 14 model calls. Each run is wrapped in a `gen_ai.invoke_agent` span, each model call in a `gen_ai.chat` span, each tool call in a `gen_ai.execute_tool` span, with the attribute names from Sentry's manual instrumentation guide. `Sentry.setConversationId` groups each site check in the Conversations view.
- `src/tools.ts`: the tools. `fetch_page` returns what a customer sees (title, readable text, every link as a full address, images with no alt text) instead of raw HTML. `check_link` treats a dead link as a finding for the report, not a failed tool.
- `src/instrument.ts` and `src/sentry-options.ts`: `Sentry.init`, loaded first with `node --import`. Tracing at 100%, prompts and tool results recorded (the pages are public websites), the automatic Anthropic integration off.
- Guard rails in `src/tools.ts`: `fetch_page` stays on the site being checked, neither tool reaches a private or local address, bodies stop at 2 MB, long pages keep their start and their footer, phone and email links count as working.
- `src/report.ts`: the owner's scorecard page, one self-contained HTML file (font and a 6 KB Motion build inlined; open-source credits in [CREDITS.md](CREDITS.md)).
- `src/server.ts` (`pnpm start`): a local page where you type an address or pick a sample shop and watch each model call and tool call arrive (server-sent events), then read the scorecard. Every check from the page is traced like a CLI run.
- `src/scripted.ts`: the stand-in model for runs without a key.
- `test/`: the tools against the sample sites, the agent loop with a fake model, and the spans themselves, captured from the Sentry SDK's transport and checked for the right parents, attributes, token totals and error status.

Sentry 11 instruments the Anthropic SDK on its own. Front Door switches that integration off (`src/sentry-options.ts`) and creates every span by hand instead, so the agent, model and tool spans are one consistent set and carry the agent's own attributes (site, tool mode, score). With both on, every model call showed up twice and its tokens were counted twice; `test/real-sdk.test.ts` runs the agent through the real SDK against a fake API on localhost and fails if that comes back.

Each model call also marks the end of the conversation so far as a prompt-cache breakpoint, so the pages already read are billed as cache reads on the next call (`gen_ai.usage.cache_read.input_tokens` on the chat span).

## What the traces showed

The obvious way to build this agent hands the model each page's raw HTML. Front Door keeps that naive version on a switch (`FRONT_DOOR_TOOLS=raw`, release `front-door@v1-raw`) and traces it next to the lean one. The real runs (Claude `claude-sonnet-5-5`, Dec 12, 2026) showed:

| | Raw HTML (v1) | Lean pages (v2) |
|---|---|---|
| Input tokens, Harbor Street Bikes | 433,829 | 8,122 |
| Input tokens, all three sites | 446,704 | 20,361 |
| Biggest single model call | 345,452 | 2,779 |
| Harbor score, questions answered | 10, 0 of 5 | 38, 2 of 5 |

1. **Wasted tokens.** On Harbor Street Bikes each `fetch_page` result was 120,000 characters, the cut-off, and the chat span after three of them read 345,452 input tokens. The lean run of the same site took 8,122 for the whole check.
2. **A wrong answer the agent could not have got right.** The cut-off landed inside the page builder's script, before the page body, so the model never saw the phone number, the address or a single link, and reported all five answers missing. With no links, it guessed addresses (`/contact`, `/prices`, `/about`); two were 404s. The `gen_ai.tool.call.result` on the span showed why at a glance: not a word of visible text.
3. **A crash in the tracing code.** The first raw run's Harbor check went red with `TypeError: Cannot read properties of undefined (reading 'length')`. On the 87,000-token prompt Claude replied with a `thinking` block, and the function that converts messages to Sentry's `gen_ai` format treated it as a tool result. Thinking is now recorded as a `reasoning` part (and `gen_ai.usage.output_tokens.reasoning` on the chat span); a test covers it.

The relative-link trap in the naive `check_link` (a link like `/new-patients.html` passed straight through fails as `Invalid URL`) never fired: Claude resolved every relative link itself. Every `check_link` span still carries `front_door.link_works`, `front_door.link_status` and `front_door.link_error`, because a dead link is a successful call (a green span), so one Explore query (`gen_ai.tool.name:check_link front_door.link_works:false`) lists every link the agent called dead, by release.

The fix, all in `src/tools.ts`: read the page the way a customer does (text, links resolved to full addresses, images missing alt text) and resolve every address against the site's address. Both versions stay in the code so anyone can reproduce the before and after traces.

## License

MIT. The sample sites, their businesses and their text are made up for this project.
