<p><img src="static/img/icon.svg" alt="IncidentMind logo" width="96"></p>

# IncidentMind: the on-call copilot that remembers every incident

> When production is down at 3 AM, the fix is usually already known. It's buried in a
> postmortem from two months ago, or in the head of the engineer who isn't on call tonight.

IncidentMind is an incident-response agent built on **[Hindsight](https://hindsight.ai)** memory.
It retains every incident your team resolves: the error signature, the root cause, the exact
commands that fixed it, **what did not work**, and who fixed it. When a new alert fires, it recalls
that history and gives a triage plan grounded in your team's experience, not generic advice.
Every resolution is retained, so each repeat incident gets resolved faster.

Built for **HackwithHyderabad 4.0: AI Agents That Learn Using Hindsight**.

---

## The 60-second story

1. **Alert fires:** `payments-api 5xx rate 31% after v2.41 deploy`.
2. **Without memory**, the same LLM says *"check recent deploys, check DB health, consider a rollback"*.
   That's correct but useless at 3 AM.
3. **With Hindsight memory**, IncidentMind says:
   *"This is the 4th occurrence of the replicas × pool > pgbouncer `max_client_conn` pattern
   (INC-1042, INC-1067, INC-1103). v2.41 runs 18 replicas × 35 = 630 > 600. Set the HPA back or raise
   pgbouncer `max_client_conn`. **Do NOT do a rolling restart**: in INC-1042 it caused a thundering herd.
   Page Priya Raman (SRE) and Sneha Kulkarni (DBA). Expected mitigation: ~15 min."*
4. The responder resolves it and rates the suggestion. That outcome is **retained**.
5. A brand-new kind of incident (OpenSearch disk watermark) has no precedent. The agent says so and
   sets confidence to *low*. After it's resolved once, the next one recalls the fix immediately.

The bundled history shows the learning curve this produces: repeat incidents dropped from
**71 → 19 → 14 min** (pgbouncer), **118 → 21 min** (Kafka poison message) and
**64 → 12 min** (partner rate limits) once the knowledge was remembered.

## How Hindsight memory is used

| Hindsight operation | Where | What it does |
|---|---|---|
| `create_bank` (with `mission` and `disposition`) | `app/memory.py` `ensure_bank` | One bank per team (`kestrelpay-sre`). The mission tells Hindsight what to extract: error signatures, root causes, commands, failed attempts, responders. |
| `retain_batch` | **Load team history** button → `/api/seed` | Retains 15 realistic postmortems with their **real timestamps** (Aug–Dec 2026), `document_id` = incident ID, and `service:*` tags. |
| `recall` | Every chat turn and every triage (automatic), plus the `search_incident_memory` tool | Multi-strategy retrieval (semantic, keyword, graph and temporal). The memories behind each answer appear under **Sources**, one card per past incident. |
| `reflect` | `reflect_on_history` tool, plus the **What keeps breaking?** question in the chat | Hindsight reasons across *all* incidents, e.g. "which failure patterns keep recurring and what single fix would remove the most pages?" |
| `retain` | **Resolve & retain** → `/api/resolve` | The actual fix, what didn't work, time to resolve, and whether the agent's triage was helpful are stored as new experience. This is how the agent learns. |

The home screen is a **chat about any past incident** (`POST /api/chat`): each turn recalls from
Hindsight, then makes one grounded model call with the memories and the last six turns, and every
incident ID it cites links to its source card. On an alert, **Compare with no memory** runs the same
model, with the same prompt shape, without history, beside the memory answer. That makes Hindsight's
contribution directly visible.

## Architecture

```
Browser (static/)  ──►  FastAPI (app/main.py)
                          │
                          ├── IncidentAgent (app/agent.py)
                          │     1. auto-recall on the alert           ─┐
                          │     2. Groq tool loop (≤3 rounds):         │  Hindsight
                          │        search_incident_memory → recall     ├─ memory bank
                          │        reflect_on_history     → reflect    │
                          │     3. structured JSON triage plan         │
                          │     4. resolve → retain                   ─┘
                          └── Memory (app/memory.py): HindsightMemory | LocalMemory (offline dev only)
```

**Reliability and edge cases** (these are covered by `tests/test_agent.py`):
- Tool calling with open models can fail. A `tool_use_failed` error, malformed tool arguments, an
  unknown tool name, or a prose (non-JSON) answer each degrades to a JSON-mode call over the memories
  already gathered. The responder always gets a plan, and the UI shows a warning note.
- If Hindsight is unreachable, the error is returned to the model as a tool result, and the UI shows it.
- With no relevant memory, the agent is told to say so and lower its confidence. It never invents incident IDs.
- Every API input is validated with Pydantic, and every bit of model or memory text is HTML-escaped before rendering.
- `LocalMemory` is a keyword-search stand-in for developing without credentials. The header pill
  always shows which backend is live, so it's never passed off as Hindsight.

## Run it

```bash
python -m venv .venv
.venv\Scripts\activate            # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env            # then fill in the keys
uvicorn app.main:app --port 8000
```

Open http://localhost:8000 → **Load team history** → pick an alert → **Triage**.

### Hindsight

- **Hindsight Cloud (recommended):** sign up at https://ui.hindsight.vectorize.io, add the promo code
  `MEMHACK1218` under Billing, and create an API key. Set `HINDSIGHT_URL=https://api.hindsight.ai`
  and `HINDSIGHT_API_KEY=...`.
- **Self-hosted (Docker):**
  ```bash
  docker run -it --pull always --name hindsight -p 8888:8888 -p 9999:9999 ^
    -e HINDSIGHT_API_LLM_PROVIDER=groq -e HINDSIGHT_API_LLM_API_KEY=%GROQ_API_KEY% ^
    -v hindsight-data:/home/hindsight/.pg0 images.hindsight.ai/hindsight:latest
  ```
  Then set `HINDSIGHT_URL=http://localhost:8888`. The Hindsight UI is at http://localhost:9999.
  Note: Hindsight's fact extraction is token-heavy, and Groq's free tier (8k tokens/min) will
  rate-limit seeding. Use Hindsight Cloud or a paid or other LLM key for the Hindsight server.

### LLM

`GROQ_API_KEY` from https://console.groq.com. The default model is `openai/gpt-oss-120b`;
`qwen/qwen3-32b` also works (`GROQ_MODEL`).

### Tests

```bash
pip install pytest
pytest -q
node --test "tests/js/*.test.mjs"   # page logic: sources, suggestions, routing
```

## Data

`data/past_incidents.json` is the incident history of *Kestrel Pay*, a fictional Indian payments
company: 15 postmortems across payments-api, auth-service, Kafka, Postgres, Kubernetes DNS, TLS and
partner banks, with recurring patterns and improving resolution times. `data/live_alerts.json` has
5 firing alerts: 3 repeats of known patterns, 1 likely false alarm, and 1 never-seen-before
incident. All data is synthetic.

## Demo script (for the video)

1. Start with **no history loaded**. The chat says team memory is empty, and triage on `ALERT-2207` is generic. "This is every AI assistant today."
2. Click **Load team history**: 15 postmortems from the last four months are retained into Hindsight.
3. Triage `ALERT-2207` again: matched INC-1042/1067/1103, exact fix, "don't rolling-restart", who to page.
   Point at the Sources cards and the agent trace, then press **Compare with no memory**.
4. `ALERT-2219` (synthetic check): memory recalls INC-1061, the vendor DNS false alarm. "Check RUM before paging anyone."
5. `ALERT-2224` (OpenSearch): no precedent, so confidence is *low*. Resolve it with the real fix, then add a
   **Add alert** with the same symptoms: it now recalls the fix you just taught it.
6. Back on **Chat**, ask "What keeps breaking?": Hindsight `reflect` summarises the recurring failure
   modes. Follow up with "Who knows payments-api?", or click any past incident to ask how it was fixed.

## Credits

Button and control design: "web design button collection", designed by Freepik (freepik.com).
