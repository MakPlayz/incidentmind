# Chat Home Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a chat about any past incident the console's home screen, with sources grouped per incident and a slimmer triage, keeping the current look.

**Architecture:** A stateless `POST /api/chat` recalls from Hindsight, then makes one Groq call with the memories and the last six turns. The page becomes three small ES modules (`static/js/util.js`, `sources.js`, `chat.js`) plus `static/app.js` for routing, lists and triage. The open view lives in the URL hash: `#chat` or none for the chat, `#ALERT-…` for an alert.

**Tech Stack:** FastAPI, Pydantic, hindsight-client, Groq SDK, vanilla JS ES modules, pytest, `node --test`, Playwright (scratchpad venv), Hallmark `sloplint.mjs`.

**Spec:** `docs/superpowers/specs/2026-12-16-memory-chat-design.md`

## Global Constraints

- Keep the polish's palette, faces, radius and tokens; new CSS spacing uses the 4px scale.
- The chat answers about any past incident from team memory; it never reads the open alert and is never retained into Hindsight.
- `/api/chat`: 1 to 12 messages, the last from the user, each at most 2,000 characters; answers about 120 words.
- Incident IDs match `INC-\d+` or `ALERT-\d+` (resolved alerts are memories too).
- One Groq call per chat turn, no tools.
- A transcript, not bubbles; no floating chat widget.
- Copy: sentence case, curly apostrophes, no middle-dot meta strings.
- Hallmark, app scope: 0 Floor and 0 Reflex on the static tier (`--kept`) and the render tier for `/`, `/#chat`, `/#ALERT-2207`.
- The repo stays private; keys live only in `.env`.

## Review Focus

1. A chat turn fails (Groq 429 or timeout, Hindsight down): the turn shows the error and Try again, and the failed turn is never sent as history. Pinned in Task 2 (`toApiMessages drops failed turns and trims long answers`).
2. A long reflect answer ("What keeps breaking?") sits in the history: it is trimmed to 2,000 characters instead of causing a 422. Pinned in Task 2 (same test).
3. An empty memory bank: the chat still answers honestly, with no sources and no crash. Pinned in Task 1 (`test_chat_with_empty_memory`).
4. A stale or unknown hash (`#ALERT-9999` after a restart drops user-added alerts): the chat shows, with no error. Pinned in Task 2 (`parseRoute` test).
5. A Hindsight record made only of metadata fragments: no empty statement rows. Pinned in Task 2 (`cleanStatement of metadata only is empty`).

---

### Task 1: Chat endpoint

**Files:**
- Modify: `app/agent.py` (add `CHAT_SYSTEM`, `_IDS`, `IncidentAgent.chat`; delete `IncidentAgent.ask`)
- Modify: `app/main.py` (add `ChatMessage`, `ChatIn`, `POST /api/chat`; delete `AskIn` and `POST /api/ask`)
- Test: `tests/test_agent.py`

**Interfaces:**
- Produces: `IncidentAgent.chat(messages: list[dict[str, str]]) -> dict` returning `{"answer": str, "sources": list[dict], "cited": list[str], "uncited_ids": list[str]}`. Raises `ValueError` when the last message is not the user's; `MemoryError_` propagates.
- Produces: `POST /api/chat` with body `{"messages": [{"role": "user" | "assistant", "content": str}]}` and the same response; `ValueError` maps to 422, anything else to `_fail(exc, "Chat")`.

- [ ] **Step 1: Write the failing tests** (add `import pytest` at the top)

```python
Q = "How did we fix the payments-api connection pool exhaustion during the Diwali sale?"

def test_chat_cites_recalled_incidents(tmp_path):
    agent = make_agent(tmp_path, [msg(content="We raised the pool in INC-1067.")])
    r = agent.chat([{"role": "user", "content": Q}])
    assert r["sources"][0]["document_id"] == "INC-1067"
    assert r["cited"] == ["INC-1067"] and r["uncited_ids"] == []
    sent = agent.groq.calls[0]
    assert "tools" not in sent and "INC-1067" in sent["messages"][0]["content"]

def test_chat_follow_up_keeps_context(tmp_path):
    agent = make_agent(tmp_path, [msg(content="Restarting pods did not help (INC-1067).")])
    turns = [{"role": "user", "content": Q},
             {"role": "assistant", "content": "We raised the pool in INC-1067."},
             {"role": "user", "content": "And what didn't work?"}]
    r = agent.chat(turns)
    assert any(s["document_id"] == "INC-1067" for s in r["sources"])
    assert [m["content"] for m in agent.groq.calls[0]["messages"][1:]] == [t["content"] for t in turns]

def test_chat_flags_ids_memory_never_returned(tmp_path):
    agent = make_agent(tmp_path, [msg(content="See INC-1067 and INC-9999, then ALERT-2207.")])
    r = agent.chat([{"role": "user", "content": Q}])
    assert r["cited"] == ["INC-1067"] and r["uncited_ids"] == ["INC-9999", "ALERT-2207"]

def test_chat_offline_answers_from_memory(tmp_path):
    agent = make_agent(tmp_path, [])
    agent.groq = None
    r = agent.chat([{"role": "user", "content": Q}])
    assert "INC-1067" in r["answer"] and r["sources"]

def test_chat_with_empty_memory(tmp_path):
    agent = make_agent(tmp_path, [msg(content="Memory has nothing on this.")])
    agent.memory.docs = []
    r = agent.chat([{"role": "user", "content": Q}])
    assert r["sources"] == [] and r["cited"] == []
    assert "(no relevant memories found)" in agent.groq.calls[0]["messages"][0]["content"]

def test_chat_needs_a_question_last(tmp_path):
    with pytest.raises(ValueError):
        make_agent(tmp_path, []).chat([{"role": "assistant", "content": "hi"}])
```

- [ ] **Step 2: Run them and see them fail**

Run: `.venv/Scripts/python -m pytest -q tests -k chat`
Expected: 6 failed, `AttributeError: 'IncidentAgent' object has no attribute 'chat'`.

- [ ] **Step 3: Implement `IncidentAgent.chat` in `app/agent.py`**

The recall query is the last two user messages joined by a newline. `known` is the recalled `document_id`s plus every ID in the recalled text. Offline (`self.groq is None`), the answer is `self.memory.reflect(query)`. Online, one `self._chat(...)` call with `[{"role": "system", "content": CHAT_SYSTEM + "\n\nTeam memories:\n" + _memories_block(mems)}] + turns[-6:]`. IDs in the answer come from `_IDS = re.compile(r"\b(?:INC|ALERT)-\d+\b")`, de-duplicated in order of appearance. `CHAT_SYSTEM` is exactly:

```python
CHAT_SYSTEM = f"""You are IncidentMind, the on-call copilot for the {config.COMPANY} SRE team.
Answer the engineer's question using ONLY the team memories below. Keep it to about 120 words
unless they ask for detail: plain sentences, commands in backticks. Cite the incident ID
(INC-xxxx or ALERT-xxxx) for every fact you use. If the memories don't cover the question,
say so plainly. Never name a person the memories don't mention."""
```

Delete `IncidentAgent.ask`.

- [ ] **Step 4: Add the route in `app/main.py`**

`ChatMessage(role: Literal["user", "assistant"], content: str = Field(min_length=1, max_length=2000))` and `ChatIn(messages: list[ChatMessage] = Field(min_length=1, max_length=12))`. Delete `AskIn` and `/api/ask`.

- [ ] **Step 5: Run the whole suite**

Run: `.venv/Scripts/python -m pytest -q tests`
Expected: `15 passed`.

- [ ] **Step 6: Commit** `app/agent.py app/main.py tests/test_agent.py`: "Add /api/chat: answers about any past incident from memory".

---

### Task 2: Page logic modules

**Files:**
- Create: `package.json` at the repo root, `{"private": true, "type": "module"}` plus a `test:js` script, so Node reads `static/js` as ES modules
- Create: `static/js/util.js` (move `$`, `esc`, `md`, `api`, `toast`, `spinner`, `busy`, `planSkeleton`, `memorySkeleton` out of `app.js` unchanged; add `parseRoute`, `reducedMotion`; nothing runs at import time)
- Create: `static/js/sources.js` (pure `cleanStatement`, `groupSources`; DOM in Task 3)
- Create: `static/js/chat.js` (pure `suggestQuestions`, `toApiMessages`; DOM in Task 4)
- Test: `tests/js/ui.test.mjs`

**Interfaces:**
- Produces: `parseRoute(hash: string, alertIds: string[]) -> {view: "chat"} | {view: "alert", id: string}`; `reducedMotion() -> boolean`.
- Produces: `cleanStatement(text: string) -> {text: string, people: string[]}`.
- Produces: `groupSources(mems: Memory[], cited: string[] = [], max = 6) -> {doc: string | null, date: string | null, statements: string[], people: string[]}[]`, where `Memory` is `{text, type, document_id, occurred}`: at most `max` incident cards, plus one patterns card (`doc: null`) last.
- Produces: `suggestQuestions(history: {id, date, service, time_to_resolve_min}[]) -> {label: string, kind: "patterns" | "ask"}[]`.
- Produces: `toApiMessages(thread: {role, content, failed?}[]) -> {role, content}[]`.

- [ ] **Step 1: Write the failing tests** with `node:test` and `node:assert/strict`:

```js
test("cleanStatement drops When/Where and lifts people", () =>
  assert.deepEqual(cleanStatement("Redis keys had no TTL. | When: 2026-08-19 | Where: auth-service | Involving: David Okafor (Identity)"),
    { text: "Redis keys had no TTL.", people: ["David Okafor (Identity)"] }));
test("cleanStatement of metadata only is empty", () =>
  assert.equal(cleanStatement("When: 2026-08-19 | Where: auth-service").text, ""));
test("groupSources: one card per incident, cited first, duplicates collapsed, patterns last", () => {
  const cards = groupSources([
    { text: "A fact about INC-1108.", type: "world", document_id: "INC-1108", occurred: "2026-11-29" },
    { text: "Redis keys had no TTL. | When: 2026-08-19", type: "world", document_id: "INC-1049", occurred: "2026-08-19" },
    { text: "Redis keys had no TTL.", type: "experience", document_id: "INC-1049", occurred: "2026-08-19" },
    { text: "Keys without TTL keep recurring.", type: "observation", document_id: null, occurred: null },
  ], ["INC-1049"]);
  assert.deepEqual(cards.map((c) => c.doc), ["INC-1049", "INC-1108", null]);
  assert.deepEqual(cards[0].statements, ["Redis keys had no TTL."]);
});
test("groupSources keeps six incident cards and three statements each", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ text: `Fact ${i}.`, type: "world", document_id: `INC-${1000 + i}`, occurred: null }));
  const five = ["One.", "Two.", "Three.", "Four.", "Five."].map((text) => ({ text, type: "world", document_id: "INC-1000", occurred: null }));
  const cards = groupSources([...five, ...many]);
  assert.equal(cards.length, 6);
  assert.deepEqual(cards[0].statements, ["One.", "Two.", "Three."]);
});
test("suggestQuestions builds from real history", () => assert.deepEqual(suggestQuestions([
    { id: "INC-1112", date: "2026-12-01", service: "ledger-db", time_to_resolve_min: 48 },
    { id: "INC-1083", date: "2026-09-10", service: "bank-gateway", time_to_resolve_min: 133 },
    { id: "INC-1053", date: "2026-07-01", service: "bank-gateway", time_to_resolve_min: 64 },
    { id: "INC-1042", date: "2026-05-01", service: "payments-api", time_to_resolve_min: 71 },
  ]).map((s) => s.label),
  ["What keeps breaking?", "How did we fix INC-1112?", "What didn’t work on bank-gateway?", "Who knows payments-api?"]));
test("suggestQuestions with no history offers only patterns", () =>
  assert.deepEqual(suggestQuestions([]).map((s) => s.kind), ["patterns"]));
test("toApiMessages drops failed turns and trims long answers", () => {
  const out = toApiMessages([
    { role: "user", content: "q1", failed: "Groq rate limit" },
    { role: "user", content: "What keeps breaking?" },
    { role: "assistant", content: "x".repeat(5000) },
    { role: "user", content: "And on payments-api?" },
  ]);
  assert.deepEqual(out.map((m) => m.content.length), [20, 2000, 20]);
});
test("toApiMessages keeps the last 12", () => {
  const out = toApiMessages(Array.from({ length: 15 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `t${i}` })));
  assert.equal(out.length, 12);
  assert.equal(out.at(-1).content, "t14");
});
test("parseRoute: chat by default, alerts by id, unknown ids fall back to chat", () => {
  const ids = ["ALERT-2207"];
  assert.deepEqual(parseRoute("", ids), { view: "chat" });
  assert.deepEqual(parseRoute("#chat", ids), { view: "chat" });
  assert.deepEqual(parseRoute("#ALERT-2207", ids), { view: "alert", id: "ALERT-2207" });
  assert.deepEqual(parseRoute("#ALERT-9999", ids), { view: "chat" });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `node --test "tests/js/*.test.mjs"`
Expected: fails with `ERR_MODULE_NOT_FOUND` for `static/js/sources.js`.

- [ ] **Step 3: Implement the pure functions**

`cleanStatement` splits on `/\s*\|\s*/`, drops fragments matching `/^(when|where)\s*:/i`, lifts `/^involving\s*:\s*(.+)/i` into `people`, and joins the rest with a space. `groupSources` groups by `document_id` (the `null` key holds observations); orders cited docs first in `cited` order, then first-seen, with the `null` card last; collapses statements by a normalised key (lowercase, non-alphanumerics to one space), also dropping one whose key sits inside a kept longer one; keeps 3 statements per card and `max` incident cards (the patterns card is extra); the card's date is its first non-null `occurred`. `suggestQuestions`: "What keeps breaking?" (`patterns`); "How did we fix {latest id}?"; "What didn’t work on {service with most incidents}?" (ties: first seen); "Who knows {service of the longest incident whose service isn't the previous one}?". Skip any that the history can't fill. `toApiMessages` drops turns with `failed`, slices content to 2,000 characters and keeps the last 12.

- [ ] **Step 4: Run them and see them pass**

Run: `node --test "tests/js/*.test.mjs"`
Expected: `# pass 9`, `# fail 0`.

- [ ] **Step 5: Commit** `static/js tests/js`: "Add page logic: sources grouping, suggestions, routing".

---

### Task 3: Shell: header, tabs, routing, sources column

**Files:**
- Modify: `static/index.html`, `static/app.js` (becomes an ES module importing `./js/*.js`), `static/style.css`
- Modify: `app/main.py`: `mimetypes.add_type("text/javascript", ".js")` before mounting `/static`, since Python on Windows maps `.js` to `text/plain` and browsers refuse module scripts served that way
- Tasks 3 to 5 change the same three files; built together, they land as one commit after Task 5's check.
- Extend: `static/js/sources.js` with the DOM functions

**Interfaces:**
- Consumes: `parseRoute`, `groupSources`, util helpers (Task 2).
- Produces: `renderSources(mems: Memory[] | null, cited?: string[])` (`null` shows the hint) and `focusMemory(doc: string | null, scroll?: boolean)` in `sources.js`; `bindCitations(root: Element)` wiring `.chip[data-doc]` hover and click to `focusMemory`.
- Produces: `route()` in `app.js`, run on boot after `loadAlerts()` and on `hashchange`.

- [ ] **Step 1: Header.** Replace the status pills and the Team patterns button with `<p class="mem-total" id="mem-total" role="status">`, which `loadStatus()` fills with "149 memories", or "Memory offline" with class `off`. Keep `#btn-seed`. Delete `#dlg-patterns` and its handler.
- [ ] **Step 2: Middle column.** A `role="tablist"` row: `button#tab-chat` "Chat", `button#tab-alert` (hidden until an alert opens; its label is the alert ID), and a quiet `button#btn-new-chat` "New chat" on the right, shown only on the chat tab. Panels: `#chat-view` (filled in Task 4) and `#alert-view`, holding today's `#incident`. Delete `#empty`, `#ask-panel` and `#chk-compare`. Tab clicks set `location.hash` (`chat`, or the alert ID); Left and Right arrows move between tabs.
- [ ] **Step 3: Right column.** The heading "Sources", with `#mem-count` reading "N incidents". The hint reads "Ask a question or triage an alert, and the memories behind the answer show here." Cards come from `groupSources`, using `<p class="stmt">` for statements and `<p class="people">People: …</p>`. The `null` card is titled "Patterns Hindsight noticed".
- [ ] **Step 4: Styles** for `.mem-total`, `.tabs`, `.tab[aria-selected="true"]` and the source cards, on the 4px scale; delete the `.status` and `.link` rules.
- [ ] **Step 5: Verify in the browser.** `/` shows the Chat tab selected and the alert tab hidden. Clicking an alert gives `#ALERT-2215` with its tab selected, Back returns to Chat, and a refresh on `#ALERT-2215` reopens it. No console errors; `node --test "tests/js/*.test.mjs"` and pytest still pass.
- [ ] **Step 6: Commit:** "Chat-first shell: tabs in the URL, sources column, quieter header".

---

### Task 4: Chat view

**Files:**
- Modify: `static/js/chat.js` (DOM), `static/index.html` (chat markup), `static/style.css`, `static/app.js` (past incidents)

**Interfaces:**
- Consumes: `api`, `md`, `esc`, `busy`, `reducedMotion`; `renderSources`, `bindCitations`; `suggestQuestions`, `toApiMessages`.
- Produces: `initChat({ seed: () => Promise<void> })`, `askChat(question: string)`, `showChatSources()` (re-renders the last answer's sources when the chat tab opens), `setMemoryFacts(count: number | null, incidents: number)`.

- [ ] **Step 1: Markup.**
  - `#chat-intro`: an h2 "Ask about any past incident", `p#chat-facts` ("Answers come from 149 memories across 15 incidents."), and `div#suggest`.
  - `ol#thread`, with `role="log" aria-live="polite"`.
  - `form#composer`: `textarea#chat-input` with a visually hidden label "Your question" and placeholder "Ask about any past incident", plus `button#btn-send` "Send".
- [ ] **Step 2: Behaviour.**
  - **Sending:** Enter sends unless Shift is held or `event.isComposing`. Sending is ignored while a turn is pending. The textarea grows to 4 lines.
  - **Thread:** saved in `sessionStorage` under `im-chat-v1`. A turn reads "You" then the question; "IncidentMind" then the answer on the paper surface through `md()`, with chips for `cited` (wired by `bindCitations`).
  - **Waiting:** a skeleton answer shows, and Send is busy.
  - **Failure:** the user turn gets `failed`, and a row with the message and "Try again" resends it.
  - **Suggestions:** "What keeps breaking?" sends `GET /api/patterns` and stores `{role: "assistant", content: text}`. With 0 memories, "Your team memory is empty." and a primary "Load team history" calling `seed` replace the suggestions.
  - **Housekeeping:** "New chat" clears the thread and storage. Each new answer scrolls its start into view, honouring `reducedMotion()`.
  - **Past incidents:** items become buttons. Clicking one sets `location.hash = "chat"`, then calls `askChat("What happened in {id}, and how did we fix it?")`.
- [ ] **Step 3: Styles.**
  - The transcript: `.turn`, a `.who` label a step smaller in the body face, and `.answer-paper` reusing the paper tokens.
  - `.suggest` is a column of `.btn` that may shrink with an ellipsis.
  - `.composer` sticks to the bottom of the column, and is `position: static` up to 760px.
- [ ] **Step 4: Verify live** against the `kestrelpay-sre` bank and Groq.
  - Ask the Task 1 question: the answer cites INC-1067, and its card leads Sources.
  - Follow up with "And what didn't work?": the answer stays on INC-1067.
  - "What keeps breaking?" answers. A refresh keeps the thread, and New chat clears it.
  - A Playwright route returning 502 for `/api/chat` shows the error row, and Try again succeeds once the route is released.
  - Clicking a past incident asks about it.
- [ ] **Step 5: Commit:** "Chat view: multi-turn chat about any past incident".

---

### Task 5: Slimmer triage

**Files:**
- Modify: `static/app.js`, `static/index.html`, `static/style.css`

**Interfaces:**
- Consumes: `renderSources`, `bindCitations` (Task 3); `/api/triage` as today.
- Produces: `state.triage: Record<alertId, {mem?: TriageResult, nomem?: TriageResult}>`.

- [ ] **Step 1: `renderPlan` order and labels,** from the spec: summary with the confidence; "Seen before" (chips and why, with memory only); "What to do" (ordered); "What didn’t work"; "Who fixed it" (`who_to_page`, with memory only); then a quiet `<dl class="tail">` with "Likely cause", "Time to mitigate" and "Prevent it".
  - Drop the `#mem-meta` text; keep the notes.
- [ ] **Step 2: Compare on demand.** Triage requests only `use_memory: true`. `button#btn-compare` "Compare with no memory" under the answer requests `use_memory: false`, reveals `#col-nomem` (stacked under 1200px), and caches it.
- [ ] **Step 3: Restore on return.** Opening an alert with a cached result re-renders its plan, sources, trace and resolve panel. Sources on the alert tab are `renderSources(r.memories, matchedIds)`.
- [ ] **Step 4: Verify live.**
  - Triage ALERT-2215: the answer leads with Seen before.
  - Compare shows the generic answer beside it.
  - Chat and back keeps both.
  - Resolving a test alert still retains it, and the toast shows.
- [ ] **Step 5: Commit:** "Triage leads with what memory knows; compare on demand".

---

### Task 6: Checks, docs, push

**Files:**
- Modify: `README.md` (UI lines that mention Team patterns or the ask box; the `node --test "tests/js/*.test.mjs"` command), `static/style.css` (stamp lines)

- [ ] **Step 1: Stamp lines.**
  - Under the Hallmark stamp, add a plain comment: the layout changed after the polish, at the owner's request (chat home screen, see the spec path).
  - Add `/* Hallmark · dropped #ask-form, #chk-compare, #dlg-patterns, #empty, the status pills · the chat home screen replaces them, at the owner's request */`.
  - Remove the stale "reworded Pick an alert" line.
- [ ] **Step 2: Run every check.**
  - `.venv/Scripts/python -m pytest -q tests` → 15 passed.
  - `node --test "tests/js/*.test.mjs"` → 9 pass.
  - `sloplint.mjs static --genre modern-minimal --kept` → 0 FAIL, 0 REFLEX.
  - `sloplint.mjs --render --scope app --genre modern-minimal --url http://localhost:8000/ --url "http://localhost:8000/#chat" --url "http://localhost:8000/#ALERT-2207"` → clean.
- [ ] **Step 3: Playwright** at 1600, 1000, 390 and 320 wide.
  - No horizontal scroll at any width.
  - The phone order is header, Firing now, middle column, Sources, Past incidents.
  - The composer is sticky on desktop and in the page flow on a phone.
- [ ] **Step 4: Commit and push:** "Docs and checks for the chat home screen", then `git push`.
