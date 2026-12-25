# Switchboard

Switchboard is a chat app with one prompt box and two kinds of AI behind it. It sends each request to the cheapest one that can handle it:

- **[Jev](https://docs.typesafe.ai/)**, a decision model from TypeSafe AI. It can't write text, but it answers yes/no and rating questions quickly and very cheaply, with a confidence level.
- **A generative LLM**, called through the Anthropic API. It writes prose, code and explanations, and takes over whenever Jev is unsure.

## Benefits

- **Lower cost for simple questions.** Confident yes/no and rating answers never reach the LLM. At the prices set in the app, Jev's input tokens cost about 1% of the LLM's, and there is no written answer to pay for.
- **Smaller bills for long documents.** For targeted questions, only the relevant sections of a long attachment go to the LLM.
- **Visible confidence.** Quick answers show how sure Jev is. When it isn't sure enough, the LLM answers instead.
- **An explanation when you want one.** "Explain why" on any decision card gets a full written answer from the LLM.
- **No model picking.** There is one prompt box, and routing is automatic.
- **Keeps working without Jev.** If Jev is down or has no key, the LLM answers everything.
- **Savings you can see.** The app shows tokens used per answer and estimated net savings for the session, after Jev's cost.

Savings depend on your mix of prompts and are estimates. See [Known limits](#known-limits).

## How it works

```text
              Prompt + optional text file
                          |
                          v
              1. Heuristic gate (free)
                          |
      +-------------------+--------------------+
      | clearly asks      | anything else      | long attachment
      | for writing       |                    |
      |                   v                    v
      |           2. Jev router        2b. Jev trims the
      |             |          |           document
      |      unsure |          | confident     |
      v             v          v               |
   3. LLM <---------+    Decision card         |
      ^                        |               |
      |                        | "Explain why" |
      +------------------------+---------------+
```

### 1. Heuristic gate

Plain code with no AI call. The first matching rule wins:

| Rule | Route |
|---|---|
| Attached text is over about 1,500 tokens | Jev trims it, then the LLM answers |
| The prompt clearly asks for writing or code, and attached text is under about 200 tokens | LLM |
| Anything else | Jev router |

"Clearly" means the prompt starts with a verb such as *write*, *fix* or *summarize* (after openers like "please" or "can you"), isn't a plain question, and has no hint of a quick answer, such as "yes or no" or "rate". An unneeded Jev check costs far less than an unneeded LLM answer, so doubtful prompts go to Jev.

### 2. Jev router

One Jev call works out what kind of answer the prompt needs and tries to answer it. The user sees a decision card only if Jev is at least 90% confident in both. Otherwise the LLM answers.

If users click "Explain why" on more than 25% of cards, the cutoff rises to 94%. This starts after 20 cards.

### 2b. Document trimming

Long text is split into sections of about 500 tokens, and Jev scores how relevant each one is. Only sections scoring 0.75 or more go to the LLM, or the best three if none do. CSV files and JSON arrays are split between records.

Tasks that need the whole document, such as summaries and totals, skip trimming.

### 3. LLM

Streams a written answer. If Jev fails for any reason, requests come here with the full text.

## Setup

You need [Node.js](https://nodejs.org/) 22 or newer, a TypeSafe AI API key and an Anthropic API key.

1. Install the dependencies:

   ```
   npm install
   ```

2. Copy `.env.example` to `.env.local` and fill it in:

   | Variable | Purpose |
   |---|---|
   | `JEV_API_KEY` | TypeSafe AI key. Without it, the LLM answers everything. |
   | `JEV_API_URL` | Jev API address. Keep the default, `https://api.typesafe.ai`. |
   | `LLM_API_KEY` | Anthropic API key. |
   | `LLM_MODEL` | Required. The model ID to use, from Anthropic's model list. |

   Never commit `.env.local`. Git already ignores it.

3. Start the app and open http://localhost:3000:

   ```
   npm run dev
   ```

### Commands

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app for development |
| `npm run build` | Builds for production |
| `npm start` | Runs the production build |
| `npm test` | Runs the unit tests (no keys needed) |
| `npm run typecheck` | Checks TypeScript types |

## What to try

| Prompt | Expected route |
|---|---|
| "Is a tomato a fruit?" | Jev, if confident |
| "Rate this pitch from 1 to 5: ..." | Jev, if confident |
| "Can you write a haiku about rain?" | LLM |
| "What are the refund terms?" with a long contract attached | Jev trims, the LLM answers |

The line under each answer shows which model replied and how many tokens it used.

## API

`POST /api/chat` with `Content-Type: application/json`:

| Field | Type | Notes |
|---|---|---|
| `prompt` | string | Required, up to 100,000 characters |
| `contextText` | string | Attached text, up to 400,000 characters |
| `forceLlm` | boolean | Skips Jev and asks the LLM to explain its answer |
| `confidenceThreshold` | number | 0.5 to 1. Overrides the default cutoff. |
| `sessionId` | string | Groups requests for the running totals, up to 64 characters |

The response is a stream of server-sent events:

| Event | Data |
|---|---|
| `jev_card` | `answerType`, `value`, `confidence`, `tokensSaved` |
| `llm_chunk` | `text`, the next piece of the LLM's answer |
| `telemetry` | `request` and `session` token counts and savings |
| `error` | `message` |

Invalid requests get a normal JSON response with an `error` field and status 400 or 415.

## Project structure

```text
src/
  app/
    api/chat/route.ts       Checks requests and streams events
    page.tsx, layout.tsx    Page shell
  components/               Chat, message feed, decision card, savings display
  core/
    heuristicGate.ts        Step 1: free rules
    jevMetaRouter.ts        Step 2: Jev questions and confidence checks
    chunkFilter.ts          Step 2b: document splitting and trimming
    llmEscalator.ts         Step 3: LLM
    pipeline.ts             Connects the steps
    jevClient.ts            Jev connection and model version
  lib/sse.ts                Reads the event stream in the browser
  telemetry/tokenTracker.ts Token counts, prices and the adaptive cutoff
tests/                      Unit tests
```

### Changing the behavior

| To change | Edit |
|---|---|
| Which prompts skip Jev | `src/core/heuristicGate.ts` |
| Confidence cutoffs | `src/telemetry/tokenTracker.ts` |
| Section size and relevance cutoff | `src/core/chunkFilter.ts` |
| LLM model | `LLM_MODEL` in `.env.local` |
| LLM instructions | `src/core/llmEscalator.ts` |
| Jev model version | `src/core/jevClient.ts` |
| Prices used for savings estimates | `src/telemetry/tokenTracker.ts` |

Update the prices whenever you change a model.

## Known limits

- **Not yet tested with the live APIs.** It has been tested against local stand-ins. The confidence cutoffs are starting points and need checking against real prompts.
- **No conversation memory.** Each message is answered on its own, so follow-ups like "make it shorter" don't work.
- **Text files only.** PDFs, Word documents and images can't be attached.
- **Savings are estimates.** They assume a typical written answer is 150 tokens. "Tokens saved" counts LLM tokens avoided. The dollar figure also subtracts Jev's cost.
- **Totals are kept in memory** and reset when the server restarts.

## Privacy

Prompts and attached text are sent to TypeSafe AI, Anthropic or both, depending on the route. Switchboard doesn't store them. Its request log contains only routes, token counts and estimated savings.

## Before you deploy

`/api/chat` has no sign-in or rate limit, so anyone who can reach it can spend your API credit. Add both before putting it online.
