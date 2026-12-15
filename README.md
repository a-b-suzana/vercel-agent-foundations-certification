# Ship It Shop — Vercel Agent Foundations Certification

A Next.js storefront for the Vercel Swag Store API with two AI agents built on top of it for the [Vercel Agent Foundations Certification](https://ship-sf-agent-foundations-docs.vercel.app/docs) assignment "Store Agents":

- **Shopping agent** (customers, chat panel on the storefront): finds products, shows details, and files returns.
- **Admin agent** (employees, `/admin`, password protected): answers support, returns, inventory and sales questions from back-office data, and does its arithmetic in a Vercel Sandbox.

The storefront itself (products, search, cart, promotions) comes from the starter template and was kept as is.

## What each agent does

### Shopping agent

| Tool | What it does |
| --- | --- |
| `searchProducts` | Searches the catalog by text and/or category, with paging. Tries singular forms of plural words, because the store search is literal. |
| `getAllCategories` | Lists the real categories. The agent only filters by categories this tool returned. |
| `getProductDetails` | One product by id or slug, with live availability. |
| `returnOrder` | Takes an order number and a reason. Checks the order, then starts a **separate background workflow** and confirms to the shopper at once. |

Results are shown as components in the chat (product cards, detail panel, return progress card) with loading, empty and error states. The agent answers only from tool results and redirects unrelated requests back to the store. Both chats have **New chat** and **Previous chats** controls; a failed turn offers **Try again**, except after a return was requested, where a retry would risk filing a second return.

### Returns workflow

`lib/workflows/return-flow.ts` runs four steps: look up the order, notify the customer, pre-authorize the refund, file the return. Each is its own step, so a failure in a later step is retried **without repeating** the earlier ones. The store has no idempotency keys, so the workflow also guards the side effects itself:

- A start-hook token per order and item set means the same request cannot start a second return run. The token is kept for 30 days (the platform maximum), so a repeat of the same order and items is refused for that long; the shopper is told a return was already requested.
- A transient store problem (network, 429, 5xx) is retried by the step, and if it still fails the workflow waits and retries that same step a few more times. Steps that already finished are never run again.
- A store rejection (400, 404, 422) ends the run as a normal result, `needs_attention`, that lists what had already happened. If nothing had happened yet (for example the order lookup failed), the shopper can ask again and a new run starts. If the customer notice or the refund pre-authorization had already happened, a new attempt is refused and the shopper is told exactly what was done and that the store team has to follow up. The same refusal applies if a run fails or is cancelled unexpectedly, because what it completed is then unknown.
- Only `fulfilled` orders are accepted (checked before anything is started, and again inside the workflow).
- The filing step first looks for a return it already filed for this request, so a retry after a lost response reuses it.

So once the customer notice or the refund pre-authorization has happened, this app does not do it again, whether a step is retried, the run stops, or the shopper asks again. **One risk remains:** if the pre-authorization request reaches the store but its response is lost, a retry repeats it. The store offers no idempotency key and no way to look up earlier pre-authorizations. Returns made through this app also do not show up in the store's back-office returns list, so they cannot be used to detect a duplicate.

The customer notification is the starter's `notifyReturnInProcess`, which only logs. No email is sent.

### Admin agent

Read-only tools over the back-office API: support tickets, returns history, inventory stock, sales (plus catalog search and categories). The agent never claims to change stock, resolve tickets or issue refunds. For any calculation or join across datasets it uses a `bash` tool that runs in a **persistent named Vercel Sandbox** (network denied). Fetched data is saved there as files, and results containing `NaN`, `undefined` or `Infinity` are flagged instead of being reported.

Memory: a file in the same sandbox. It is read at the start of every admin conversation and given to the agent, and the agent can add to it (preferences, corrections, business context). A new conversation with no memory works normally.

### Durability

Both chats run as Vercel Workflows. Model calls and tools are steps that retry transient failures (network, 429, 5xx). Sandbox steps retry transient sandbox failures, and a failed read never overwrites saved memory.

Recovery: a page refresh, a closed panel or a dropped connection brings back the whole conversation and reconnects to a turn that was still running, so it finishes once and is not started again. A reply that is still running resumes for up to 30 minutes.

Return runs are separate background workflows. Each side effect (customer notice, refund pre-authorization, filing) is its own step, so a retry does not repeat a completed one. A repeated request for the same order and items is refused for 30 days (see Returns workflow).

## Tech stack

- Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS v4, shadcn/ui
- AI SDK 7 (`ai`, `@ai-sdk/react`, `@ai-sdk/workflow`) through Vercel AI Gateway (`openai/gpt-5-mini`)
- Vercel Workflow (`workflow`) and Vercel Sandbox (`@vercel/sandbox`)
- pnpm >= 11, Node.js 22+ (24 recommended)

## Setup

```bash
pnpm install
pnpm dev
```

Before `pnpm dev`, create a `.env.local` file in the project root containing the variables from the table below (at least `BYPASS_SECRET`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET`).

Open [http://localhost:3000](http://localhost:3000). The shopping chat opens from the robot icon in the header. The admin agent is at [http://localhost:3000/admin](http://localhost:3000/admin).

For the AI Gateway and Sandbox, link the project and pull the development environment (this provides Vercel OIDC credentials):

```bash
vercel link
vercel env pull
```

Without linking you can set `AI_GATEWAY_API_KEY` instead, but the Sandbox needs the Vercel OIDC token from the link.

## Environment variables

Names and meanings only. Never commit values; `.env*` files are gitignored.

| Variable | Required | Purpose |
| --- | --- | --- |
| `BYPASS_SECRET` | Yes | Store API deployment-protection access value, sent as the `x-vercel-protection-bypass` header and query parameter on server-side store calls. Server-only. |
| `ADMIN_PASSWORD` | Yes | The password employees enter at `/admin/login`. Server-only. |
| `ADMIN_SESSION_SECRET` | Yes | Random secret used to sign the admin session cookie (HMAC). Server-only. Use a long random value. |
| `API_BASE_URL` | No | Store API base URL. Defaults to `https://vercel-agentic-swag-store-api.vercel.app/api`. |
| `AI_GATEWAY_API_KEY` | Local only, optional | AI Gateway key for local runs. Deployed projects use Vercel OIDC automatically. |
| `VERCEL_OIDC_TOKEN` | Set by `vercel env pull` | Credentials for the Sandbox and AI Gateway when running locally. |
| `ADMIN_SANDBOX_NAME` | No | Name of the persistent admin sandbox. Defaults to `shipshop-admin-memory`. Use another name to test with a fresh sandbox. |
| `NEXT_PUBLIC_SITE_URL` | No | Public site URL for metadata. Not a secret. |

No secret has a `NEXT_PUBLIC_` prefix and none is sent to the browser. Tool results and chat messages never contain the store access value or the admin password.

## Admin access

`/admin/login` checks the password against `ADMIN_PASSWORD` and sets a signed, `httpOnly` cookie (8 hours). `proxy.ts` redirects unauthenticated page requests to the login page and answers `401` for `/api/admin/*`, and each admin route checks the session again. The password is never stored in the cookie.

## Known limits

- On a free AI Gateway account the model allows about **5 requests per minute**, which a single tool-using turn can use up. Wait a minute between questions if you see a "did not reply" message.
- Chat history is kept **in the browser only**, not on the server and not shared across devices. The shopping chat's current conversation is kept in this tab's session storage and its previous chats in local storage (about 10 chats). The admin chat keeps both in session storage only, so they disappear when the tab closes and are cleared on sign-out, because they can contain back-office data. If storage is blocked, the chat still works without history.
- Each question is still its own workflow run, with the full history sent along. Saved history is capped at 40 messages per chat, and very large back-office results are shortened in the saved copy (the agent can read the full data from its sandbox file).
- A run older than 30 minutes is not resumed; if an answer takes that long, it is lost on refresh.
- Returns, pre-authorizations and tickets created against the live store cannot be undone from this app.

## Project structure

```
app/
  (store)/                      storefront (home, search, product pages)
  admin/                        /admin dashboard + /admin/login
  api/chat/                     shopping chat (start) and [id]/stream (reconnect)
  api/admin/chat/               admin chat (start) and [id]/stream (reconnect)
  api/returns/[id]/             status of a background return run (return runs only)
proxy.ts                        guards /admin/* and /api/admin/*
lib/
  agent.ts, tools.ts            shopping agent: instructions, model, tools
  shopping-types.ts             shapes of shopping tool results (shared with the UI)
  admin-agent.ts                admin instructions (with saved memory + today's date)
  admin-agent-tools.ts          admin tools: read tools, bash, saveMemory
  admin-tools.ts                back-office read tools
  admin-sandbox.ts              sandbox create/run/memory helpers
  admin-output-check.ts         flags NaN/undefined/Infinity in computed output
  admin-session.ts, admin-auth.ts, admin-guard.ts, admin-actions.ts   admin sign-in
  workflows/
    chat-flow.ts                shopping chat workflow
    admin-chat-flow.ts          admin chat workflow
    return-flow.ts              background return workflow
  api.ts                        typed store API client (server-only)
components/
  agent-chat.tsx, admin-agent-chat.tsx    chat UIs
  chat/                         generative UI: product results, return card, tool activity
```

## Scripts

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the dev server on http://localhost:3000 |
| `pnpm build` | Production build |
| `pnpm start` | Serve the production build |

There is no automated test suite in the repository. The agents were checked by running them against the live store (including forced store failures through a local proxy, mid-stream disconnects, refreshes, stop, a closed mobile panel, and a return card restored after a refresh).

## Deployment

Deploy on [Vercel](https://vercel.com) from this repository. Set `BYPASS_SECRET`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` in the project's environment variables for Production (and Preview if used). The AI Gateway and Sandbox authenticate with Vercel OIDC automatically. Redeploy after changing Production values. `images.remotePatterns` in `next.config.mjs` allows the Vercel Blob hosts that serve product images.
