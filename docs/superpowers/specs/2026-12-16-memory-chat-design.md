# IncidentMind: a chat home screen

Date: 2026-12-16. Status: for approval.

## Why

Two complaints after the Hallmark polish: the chat box can't be found, and the console still reads as AI-made.

- The only chat today is "Ask about this incident". It stays hidden until Triage runs, sits under two long answers off-screen, and answers one question at a time: each answer replaces the last, and the model never sees earlier questions.
- What reads as generated is the composition and the content, which the polish kept on purpose:
  - three columns of boxed text at equal weight, so nothing leads;
  - the memory column dumps Hindsight's raw records (INC-1049 fills five of the first seven cards, with "| When: ... | Where: ..." strings);
  - two long triage answers side by side, with the fix that worked buried in a numbered list;
  - debug details used as chrome: the bank name, the model name, green dots, "12 memories, 1 lookup, 3.1s".

IncidentMind is a hackathon entry judged on its use of Hindsight memory and on UX. The screen's job: anyone can talk to the agent, watch it remember past incidents, and see where each answer came from.

## Decided with the owner

- The chat answers about **any past incident**, from team memory, not only the open alert.
- The chat is the **home screen**: the middle column opens on it. Opening an alert swaps the middle column for that alert's triage, and a Chat tab brings the conversation back.

## Approaches considered

| Approach | Trade-off | |
|---|---|---|
| Chat in the right column | Always visible beside an open alert, but narrow (about 360px) for long answers | not picked |
| **Chat as the home screen** | The first thing anyone sees, with room for answers; out of sight while an alert's tab is open | **picked** |
| Chat on its own page | Full width and simplest, but one more place to find, which was the original problem | not picked |

## Goals

1. Load the app and the chat is there: a heading, the composer, and suggested questions built from the real history.
2. Conversations are multi-turn: a follow-up such as "and what didn't work?" is answered in context.
3. Every answer cites incident IDs, and the right column shows the memories it was built from, one card per past incident, in plain sentences.
4. Triage stays, slimmer: the memory answer leads, and the no-memory answer appears only on request.
5. The header carries the product, not the plumbing.

## Non-goals

- A new look. The palette, faces, radius and spacing from the polish stay; this changes composition and content.
- The chat does not read the open alert. (Builder's call: the owner chose "any incident", and a chat whose meaning changes with the open tab is harder to trust.)
- Conversations are not retained into Hindsight; only resolutions teach it. (Builder's call: memory stays limited to vetted facts.)
- No streaming, no server-side chat storage, no accounts.

## Anti-goals

- A floating chat bubble in a corner.
- Answers that invent incidents or people, or run long. The prompt caps answers at about 120 words unless the user asks for detail.
- Losing the triage, compare or resolve flows. Resolve-and-retain is how the agent learns; it is the demo's core.

## The screen

```
IncidentMind                                          149 memories   Load team history
----------------------------------------------------------------------------------------
Firing now      Add alert | [ Chat ] [ ALERT-2215 ]          New chat | Sources
 S1 payments 5xx          |                                          |  INC-1049      Aug 19
 S2 notifier lag          | Ask about any past incident              |   Fixed by TTLs on ...
 S2 auth login            | Answers come from 149 memories across    |   People: David Okafor
 S3 synthetic             | 15 incidents.                            |  INC-1108      Nov 29
                          |  [What keeps breaking?]                  |   600-second expiry ...
Past incidents            |  [How did we fix INC-1112?]              |
 INC-1112        48 min   |  [What didn't work on payments-api?]     |
 INC-1108        26 min   |                                          |
 ...                      | You                                      |
                          |  How did we fix Redis OOM last time?     |
                          | IncidentMind                             |
                          |  Twice. In INC-1049 ...   [INC-1049]     |
                          | [ Ask about any past incident...  ] Send |
```

### Header

- The brand on the left. On the right, the memory count as plain text ("149 memories", or "Memory offline" in the error colour when Hindsight can't be reached), and one quiet "Load team history" button.
- Removed: the bank name, the model name, the status dots, and the "Team patterns" button, which becomes a suggested question.

### Middle column: tabs

- A tab row: "Chat", plus, once an alert has been opened, a tab named for it ("ALERT-2215"). Opening another alert replaces that tab. Standard tablist semantics.
- State lives in the URL: no hash or `#chat` is the chat, and `#ALERT-2215` is that alert. Back and forward move between them, a refresh reopens the same view, and the existing alert links keep working.

### Chat view

- **Empty thread:** the heading "Ask about any past incident", one line of facts ("Answers come from 149 memories across 15 incidents."), and up to four suggested questions as buttons, generated from `/api/history`:
  1. "What keeps breaking?" calls `/api/patterns` (Hindsight reflect) and shows the result as an IncidentMind message with no source cards. It is a normal turn in the thread, so a follow-up can build on it.
  2. "How did we fix {id}?" for the most recent past incident.
  3. "What didn't work on {service}?" for the service with the most past incidents.
  4. "Who knows {service}?" for the service of the longest incident.
  When memory is empty, the suggestions give way to "Your team memory is empty." and a primary "Load team history" button.
- **Thread:** a transcript, not bubbles. "You", then the question as plain text. "IncidentMind", then the answer on the light paper surface the memory answer already uses, through the existing markdown-lite renderer (commands in backticks). Under each answer, the incident IDs it cited, as the existing blue chips: hovering one lights that incident's source card, and clicking scrolls to it. An ID that memory never returned shows as plain text, not a chip. When an answer arrives, the thread scrolls to its start.
- **Composer:** sticks to the bottom of the middle column on desktop and tablet, and sits in the page flow on phones. A textarea that grows to four lines, the placeholder "Ask about any past incident", and a Send button. Enter sends; Shift+Enter adds a line. While waiting, Send is busy and a skeleton answer shows in the thread.
- **Error:** a failed turn says in one line what broke, with a "Try again" button that resends it.
- **New chat:** a quiet button at the right of the tab row empties the thread and brings the suggestions back.
- The thread survives a refresh (`sessionStorage`), but not a new tab.
- **Past incidents become questions:** clicking an item under Past incidents in the left column opens the Chat tab and asks "What happened in {id}, and how did we fix it?"
- The thread is a `role="log"` region, so screen readers hear each new answer.

### Alert view (triage)

- The alert card as today: severity, service, ID, time, title, signal line, context, logs, and the Triage button.
- The "Also show the answer without memory" checkbox goes; Triage runs with memory.
- The answer, on the paper surface, in this order: the summary and confidence; **Seen before** (matched incidents as chips, with why); **What to do** (immediate actions); **What didn't work** (avoid); **Who fixed it** (who to page); then one quiet line with the likely cause, the time to mitigate and the prevention.
- A "Compare with no memory" button under the answer runs triage without memory on demand and shows that answer beside it (stacked on narrow screens) in the existing dashed style, cached per alert.
- "What the agent looked up" (the trace) stays, collapsed.
- The resolve form stays, after triage.
- The "Ask about this incident" panel goes: the chat replaces it.
- Triage results are kept per alert for the session, so switching to Chat and back loses nothing.

### Right column: Sources

- The heading "Sources", with a count ("3 incidents").
- It shows the memories behind whatever the middle column shows: in Chat, the last answer's; on an alert, the triage's.
- One card per incident, grouped by `document_id`: the ID and date, then up to three distinct statements. Cited incidents come first, then the rest of what recall returned, at most six cards.
- Cleanup: "When:" and "Where:" fragments are dropped (the card shows the date), "Involving: ..." becomes a "People:" line, and exact or near-duplicate statements collapse into one.
- Memories with no incident (Hindsight's own observations) group under one card, "Patterns Hindsight noticed".
- Empty: "Ask a question or triage an alert, and the memories behind the answer show here." Loading: the existing skeleton cards.

### Tablet and phones

From 761 to 1200px, today's arrangement stays: Sources drops below the middle column.

Up to 760px, one column: the header, Firing now, the middle column (tabs and view), Sources, then Past incidents. The composer stays in the page flow.

## Backend

- `POST /api/chat` takes `{"messages": [{"role": "user" | "assistant", "content": "..."}]}`: 1 to 12 messages, the last one from the user, each at most 2,000 characters. It returns `{"answer", "sources": [memory dicts], "cited": [ids], "uncited_ids": [ids]}`.
- `IncidentAgent.chat(messages)`:
  - recalls with the last user message plus the one before it, so a short follow-up still finds its incident;
  - makes one model call with no tool calls (recall runs before it, so there is no function-calling step to fail), with a system prompt (answer only from the memories given, in about 120 words; cite incident IDs; say plainly when memory doesn't cover it; never name a person the memories don't mention), the memories block, and the last six turns;
  - without Groq, answers with Hindsight reflect and returns the recalled sources;
  - `cited` lists the incident IDs in the answer that recall returned; `uncited_ids` lists any other INC-ID the answer names;
  - if recall fails, the endpoint returns an error, and the UI shows the error state.
- `GET /api/patterns` stays, and serves "What keeps breaking?".
- `POST /api/ask` and `IncidentAgent.ask` are removed: the chat replaces them, and no test or doc uses them.
- Tests come first, with the existing `FakeGroq` and `LocalMemory`:
  - an answer cites recalled incidents and returns their sources;
  - a follow-up sends the earlier turns to the model;
  - an ID that memory never returned lands in `uncited_ids`;
  - offline mode answers from memory without the model.

## Checks

- The test suite passes, new tests included.
- Hallmark's linter, static tier and render tier against the live server (`/`, `/#chat`, `/#ALERT-2207`), app scope: 0 Floor, 0 Reflex.
- In a browser against the real Hindsight bank and Groq: ask, follow up, hover a citation, switch tabs, refresh, triage, compare, resolve; at desktop, tablet and phone widths.

## Builder's calls, from the read-through

- New CSS rules use the 4px spacing scale. The existing spacing stays as Hallmark notes under the polish stamp, which gains one line saying the layout changed after that run, at the owner's request. A full re-space is a separate job.
- The items above marked "Builder's call", and the one-call chat (no tool loop), are decisions made without the owner; each can be reversed cheaply.

## Left to the builder

Spacing and sizes within the existing tokens, the exact skeleton shapes, the wording of empty and error lines within the rules above, and the order of work.
