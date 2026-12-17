# Video script: IncidentMind, about 3 minutes

My name: [YOUR NAME]

The cut is already made in OpenFilm: the **Demo** timeline in the `incidentmind-launch` project, 2:58 long, with a quiet music bed. Record your voice reading the lines below, then drop the recording onto a new track at 0:00 in Studio. Each block starts at the time shown, so you can read along while it plays.

Everything on screen is a real recording of the running app: the Kestrel Pay data is fictional, and the alerts, plans and memories came from real calls to Hindsight and Groq.

---

## Intro (0:00 to 0:30)

**0:00. On screen:** the IncidentMind logo and its one-line description.

> Hi, I'm [YOUR NAME]. This is IncidentMind, an on-call copilot that remembers what your team did.

**0:07. On screen:** "Checkout is failing: payments-api 5xx at 31%." / "The fix is in last month's postmortem." / "An assistant that starts from zero has never read it."

> When production breaks, the fix is usually already in a postmortem. But most AI assistants start every conversation from zero.

**0:18. On screen:** the architecture diagram (`content/images/architecture.png`). Hindsight lights up, then the agent.

> So I gave the agent a memory: Hindsight. Before every answer it recalls the team's incidents. After every fix, it retains what happened.

## The problem without memory (0:30 to 1:00)

**0:30. On screen:** the "Without memory" plan for ALERT-2207, step 4 outlined in red: `kubectl rollout restart deployment/payments-api`.

> Here's the same model on the same alert, a payments-api 5xx spike after a deploy, with memory turned off. It's a reasonable plan. And step 4 restarts every payments-api pod.

**0:45. On screen:** the INC-1042 card from the Sources column: "Rolling restarts of payments-api pods exacerbated the incident by triggering a thundering herd effect on pgbouncer."

> In August, that exact restart made things worse: a thundering herd on pgbouncer. Nothing in the model knows that. Only the team's memory does.

## Live demo (1:00 to 2:35)

**1:00. On screen:** ALERT-2207 opens, then **Triage** (`POST /api/triage` with `use_memory: true`).

> With memory, Triage recalls the team's incidents. It matches INC-1103 and INC-1067, rolls DB_POOL_MAX back to 25, and lists that restart under "What didn't work".

**1:10. On screen:** **Compare with no memory**: both plans side by side.

> Compare puts the no-memory plan beside it. Same model, same prompt. The only difference is what Hindsight returned.

**1:20. On screen:** the chat (`POST /api/chat`): "How did we fix INC-1067, and what didn't work?"

> I can also just ask. The answer cites INC-1067. Asked what didn't work, it says memory has no record, instead of making one up.

**1:31. On screen:** **Add alert**: a new receipts-api failure, `403 RequestTimeTooSkewed`. Triage comes back low confidence: "None. Nothing in memory matches this service."

> Now something the team has never seen: S3 rejecting receipt links with RequestTimeTooSkewed. The agent says so honestly: low confidence, no precedent.

**1:50. On screen:** the resolve form (`POST /api/resolve`): root cause, the fix (`sudo systemctl restart chronyd`, `kubectl cordon ip-10-4-2-17`), what didn't work, responder Priya Nair, "Did the triage help? No".

> I write down what really happened: blocked NTP, a 16-minute clock drift, the fix, what didn't work, who fixed it, and that the triage didn't help.

**2:00. On screen:** "One note in. Ten new memories out." The bank goes from 168 to 178 memories.

> Hindsight extracts the facts in the background. That one note became ten new memories.

**2:08. On screen:** a second receipts alert from a different node. Triage: high confidence, ALERT-3005 under "Seen before", Priya Nair under "Who fixed it", step 1 `timedatectl status`, step 2 `sudo systemctl restart chronyd`.

> Then the same error comes back from a different node. Now it's high confidence. It cites the incident I just resolved, names Priya, and opens with her exact commands.

**2:23. On screen:** the learned plan with highlights. Step 4 is outlined in red.

> It isn't perfect: step 4 still restarts the deployment. That's why the code also checks the model against memory, for incidents, people and destructive commands.

## Takeaway (2:35 to 2:58)

**2:35. On screen:** "Write down what didn't work." / "Keep the raw log lines." / "Retain the agent's own grade." / "Check the model against memory, in code."

> What I'd tell anyone building an agent like this: write down what didn't work, because a model can't guess it. Keep the raw log lines. Retain the agent's own grade. And check the model against memory in code.

**2:49. On screen:** github.com/MakPlayz/incidentmind and github.com/vectorize-io/hindsight.

> The code is on GitHub, and the memory is Hindsight. Thanks for watching.

---

## YouTube titles

1. My AI on-call agent remembers every fix (Hindsight memory)
2. Same model, same prompt: an AI agent with and without memory
3. I resolved one incident. My agent learned the fix.
4. Building an SRE copilot that learns from postmortems
5. Why your AI assistant suggests the fix that already failed

## YouTube description

IncidentMind is an on-call copilot whose memory is Hindsight. It recalls the team's past incidents before it answers, and retains every resolution, so the next alert like it gets the real fix, the people who know it, and what not to do.

Code: https://github.com/MakPlayz/incidentmind
Hindsight: https://github.com/vectorize-io/hindsight
Write-up: [paste your article's link here]
