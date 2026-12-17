# I resolved one incident. Hindsight made the next one routine.

The first time our receipts service started returning `403 RequestTimeTooSkewed`, my on-call agent did what any good model does: it read the error, guessed clock drift, and wrote a reasonable plan. It also marked itself low confidence, said nothing like this had happened before, listed "receipts-api owner on-call" as the person to call, and ended with "restart the deployment", which is exactly what had already failed for us.

A few minutes later the same error came back from a different node. This time the agent was high confidence, matched the first incident by ID, named the engineer who fixed it, and opened with the exact commands she ran: `timedatectl status`, then `sudo systemctl restart chronyd`.

Same model, same prompt. The only difference was one resolved incident sitting in [Hindsight agent memory](https://github.com/vectorize-io/hindsight).

This is the story of IncidentMind, the on-call copilot I built around that idea, and the parts of it that turned out to matter more than the model.

## What it does

When production breaks at 3 AM, the fix is usually already known. It's in a postmortem from two months ago, or in the head of the engineer who isn't on call tonight. Most AI assistants can't help with that, because they start every conversation from zero. They give you a reasonable generic runbook, and the generic runbook is often what makes things worse.

IncidentMind does three things:

1. **Triage.** An alert comes in with its logs. The agent recalls similar incidents from the team's memory and writes a plan: what to run, what *not* to do, who fixed this before, and how confident it is.
2. **Chat.** The home screen is a conversation about any past incident: "How did we fix INC-1067?", "What keeps breaking?", "Who knows bank-gateway?". Every answer cites the incidents it came from.
3. **Resolve.** When the incident is over, the responder writes down what actually fixed it, what didn't, and whether the agent's plan helped. That goes back into memory. This is the part that makes the next incident faster.

![The chat answering "How did we fix INC-1067, and what didn't work?" with the cited incident in the Sources column](images/chat-answer.png)

One answer in that screenshot is my favourite thing the agent says. Asked what didn't work in INC-1067, it replies that there's no record of a failed attempt for that incident. It doesn't make one up.

The incidents in this post come from a realistic history I wrote for a fictional payments company, Kestrel Pay, and from live runs against it; every plan and screenshot is real output from the running app.

The stack is small on purpose: a FastAPI backend, a vanilla-JS front end, Groq running `openai/gpt-oss-120b` for the reasoning, and Hindsight for everything the agent knows about the team's history.

![Architecture: alerts and chat go to the FastAPI agent, which calls Hindsight recall, reflect and retain, and Groq for the reasoning](images/architecture.png)

## Why I gave memory to Hindsight instead of building it

My first instinct was a vector store and a pile of postmortem chunks. I stopped after an afternoon, because incident memory has requirements a similarity search doesn't meet:

- **Time matters.** "We changed this last week" and "we changed this last year" are different facts. A postmortem from August should be remembered as August.
- **The useful facts are buried in prose.** Nobody greps a postmortem for "what didn't work", but that line is the most valuable one in it.
- **Patterns cross documents.** "Every time we raise the pool size, pgbouncer runs out of connections" isn't written in any single postmortem.

[Hindsight's memory engine](https://hindsight.vectorize.io/) handles all three. You create a bank with a *mission* that tells it what to extract, and it does the fact extraction, the timestamps, and the cross-incident reasoning. Here's the whole bank setup:

```python
BANK_MISSION = (
    "You are the institutional memory of the Kestrel Pay SRE / on-call team. "
    "Remember every production incident: the alert, symptoms, error signatures in logs, "
    "the root cause, the exact commands and steps that fixed it, what did NOT work, "
    "how long it took, who responded, and follow-up actions. Track recurring patterns "
    "across services so future responders can mitigate faster."
)

self.client.create_bank(
    bank_id=self.bank_id,
    name=f"{config.COMPANY} SRE incident memory",
    mission=BANK_MISSION,
    disposition={"skepticism": 4, "literalism": 4, "empathy": 2},
)
```

The disposition is worth a sentence: high skepticism and literalism, low empathy. I want an incident memory that's pedantic about exact commands, not one that paraphrases them kindly.

Postmortems go in with `retain_batch`, each with its real timestamp, the incident ID as `document_id`, and a `service:` tag:

```python
item = {
    "content": incident_to_text(inc),
    "context": "production incident postmortem",
    "document_id": inc["id"],
    "metadata": {"service": inc["service"], "severity": inc.get("severity", "")},
    "tags": [f"service:{inc['service']}", "postmortem"],
    "timestamp": _parse_ts(inc["date"]),
}
```

From there, the agent uses three operations. `recall` runs automatically on every triage and every chat turn. Hindsight's recall combines several retrieval strategies rather than embeddings alone, and the keyword side matters here: error strings like `max_client_conn` or `RequestTimeTooSkewed` are exact tokens, not meanings. `reflect` is exposed to the model as a tool for questions that span history ("has this happened before, and what was the lasting fix?"). And `retain` is the resolve button.

## The core loop: resolve, retain, recall

The resolve form is the least glamorous part of the UI, and the most important. When an incident closes, it writes a note like this into the bank:

```python
content = (
    f"Incident {alert['id']} ({alert.get('severity')}) on service {alert.get('service')}: {alert.get('title')}.\n"
    f"Key log lines / error signature: {alert.get('logs', '')}\n"
    f"Root cause: {resolution.get('root_cause', '').strip() or 'not recorded'}\n"
    f"How it was fixed: {resolution.get('fix', '').strip() or 'not recorded'}\n"
    f"What did NOT work: {resolution.get('didnt_work', '').strip() or 'N/A'}\n"
    f"Responders: {resolution.get('responder', '').strip() or 'unknown'}\n"
    f"IncidentMind's triage suggestion {verdict} for this incident."
)
self.memory.retain_note(content, context="production incident resolution and responder feedback",
                        document_id=alert["id"], tags=[f"service:{alert.get('service')}", "resolution"])
```

Two details made this work better than I expected. First, the log lines go in verbatim, so the *next* alert's error signature matches on exact tokens. Second, the agent's own grade goes in too: "IncidentMind's triage suggestion was NOT helpful." Hindsight keeps it as a fact about that incident, and the next recall carries it. The agent learns not just the fix, but that its first guess was wrong.

![The resolve form, filled in with the real cause, fix and what didn't work](images/resolve-form.png)

Here's the receipts incident from the opening, end to end:

**Before.** A new alert, `Receipt download links failing with 403 RequestTimeTooSkewed`, with nothing like it in memory. The plan is sensible (check the node clock with `ntpdate`, look at the new egress NetworkPolicy), but it is marked low confidence, "Seen before" says *None. Nothing in memory matches this service*, and step 5 is `kubectl rollout restart deployment receipts-api`.

![The first receipts alert: a generic plan, low confidence, no precedent](images/novel-triage.png)

**Resolve.** The responder writes the real cause: last night's egress NetworkPolicy blocked UDP 123, chrony on one node stopped syncing, and the clock drifted 16 minutes. The fix was allowing NTP egress, `sudo systemctl restart chronyd`, and cordoning the node until `chronyc tracking` showed an offset under 100 ms. Rotating credentials and a rolling restart didn't help.

**After.** Hindsight extracted ten new facts from that one note (the bank went from 168 to 178 memories). Then a different alert arrived from another node: `Presigned upload URLs rejected, 403 on receipts-api`. The plan is now high confidence, cites ALERT-3005 as "same service and same S3 RequestTimeTooSkewed 403 error caused by node clock offset", names Priya Nair (Platform) as the person who fixed it, and starts with `timedatectl status` and `sudo systemctl restart chronyd`, the commands from the resolution.

It isn't perfect, and I'd rather show that than hide it. Step 4 still restarts the deployment "to pick up the corrected time", and the plan never mentions that rotating credentials didn't help. Memory moved the plan most of the way. The last stretch is what the grounding checks below are for.

![The second receipts alert: a high-confidence plan that matches the first incident and warns against what didn't work](images/learned-triage.png)

The same pattern shows up on the seeded history. For `ALERT-2207`, a payments-api 5xx spike after a deploy that bumped `DB_POOL_MAX`, the no-memory answer is a competent generic plan: raise pgbouncer's `max_client_conn`, restart the pooler, then lower the pool size and run `kubectl rollout restart deployment/payments-api`. With memory, the plan says to roll `DB_POOL_MAX` back to 25, names Arjun Mehta, who fixed the same thing in INC-1103, and puts this first under "What didn't work": *do not perform a bulk rolling restart of payments-api pods (caused thundering herd in INC-1042)*. The plan without memory recommends the exact step that made an earlier incident worse. That warning exists nowhere in the model. It exists because someone wrote "what didn't work" in a postmortem in August.

![Same model, same prompt: the plan from team memory beside the plan without it](images/compare.png)

## The part I didn't expect: memory is only as good as how faithfully you use it

The hardest bugs weren't in retrieval. Hindsight returned the right memories almost every time. The bugs were in the gap between what memory said and what the model wrote.

I tested the agent on something far from payments: a Minecraft server whose TPS dropped to 7. The fix I taught it used a carefully scoped command, `/kill @e[type=minecraft:item,x=-192,y=60,z=528,distance=..48]`, which clears dropped items within 48 blocks of a broken farm. On the next lag alert, the model recalled that fix perfectly, and then "simplified" it to `/kill @e[type=minecraft:item]`. On a live server, that deletes every dropped item in the world, including players' death loot.

The prompt now says destructive commands must be copied exactly as memory recorded them. But prompts are suggestions, so there's also a check in code. Any destructive command in a suggestion that doesn't appear word for word in the recalled memories gets flagged:

```python
def _widened_commands(text: str, memory_text: str) -> list[str]:
    """Destructive commands in a suggestion that memory never recorded word for word."""
    recorded = _SPACES.sub(" ", memory_text)
    out = []
    for cmd in _CODE.findall(text):
        cmd = cmd.strip()
        if _DESTRUCTIVE.search(cmd) and _SPACES.sub(" ", cmd) not in recorded and cmd not in out:
            out.append(cmd)
    return out
```

The same philosophy runs through the rest of the grounding: incident IDs the model cites but memory never returned are dropped; people it names who don't appear in the recalled text are dropped; a "match" on a different service (a disk-full incident on Postgres offered as the precedent for OpenSearch) is set aside with a note. With no true precedent, confidence is forced to low. Memory gives the agent facts; the code makes sure it doesn't embellish them.

## Lessons

1. **Write down what didn't work.** It's the single most valuable field in the resolve form. A model can generate a plausible fix; it cannot know which plausible fix already failed for your team.
2. **Store the raw signature, not a summary.** Error strings and log lines are what the next alert will match on. Hindsight's keyword strategy finds `RequestTimeTooSkewed` because I kept it verbatim.
3. **Retain the agent's own grade.** "The triage was not helpful" is a fact worth remembering. It changes the next answer more than another paragraph of prompt.
4. **Verify the model against memory in code.** Cited IDs, named people and destructive commands should all be checkable against what recall returned. Don't trust the prompt to do it.
5. **Treat an empty bank as a normal state.** Day one has no memory. The agent should say "no precedent, low confidence" plainly, not error out or bluff.

The surprising thing about building this was how little of it was about the model. Swap the model and IncidentMind still works. Take away the memory and it's every other assistant: confident, generic, and about to tell you to restart something. If you're building agents that work in the same environment week after week, [agent memory](https://vectorize.io/what-is-agent-memory) is the piece that turns each incident into the last time you have to solve it from scratch.
