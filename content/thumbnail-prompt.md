# Thumbnail prompt for Nano Banana

Paste everything in the box into Nano Banana. To match the app exactly, also attach `content/images/compare.png` and `static/img/icon.svg` (exported as a PNG) as reference images.

```
Make a YouTube thumbnail, 16:9, 1280x720.

The video: a developer shows IncidentMind, an AI on-call copilot for engineers that uses Hindsight as its memory. With memory off, it suggests restarting every payments-api pod, the exact step that made an earlier incident worse. With memory on, it recalls the team's past incidents, warns against that restart, names who fixed it before, and gets better after every resolved incident.

Composition:
- A dark navy background (#0F1B26), flat and clean, no gradients and no glow.
- Left half: a tilted app panel labelled "No memory" with one terminal line, "kubectl rollout restart", struck through with a thick red (#FE4C4A) line.
- Right half: the same panel labelled "Hindsight memory", with a green (#3DD3A1) check mark and a blue chip reading "INC-1042".
- Across the top, huge bold white text in a heavy geometric sans-serif: "It remembered the fix". Four words, perfectly legible, nothing else in the headline.
- Small white IM logo mark (two angular shapes forming the letters I and M) in the bottom-left corner.

Style: flat vector UI, high contrast, sharp edges, readable at phone size. No people, no faces, no robots, no brains, no glowing circuits, no stock-photo look. Spell every word exactly as written. No other text.

Script, for context:
Hi, I'm [YOUR NAME]. This is IncidentMind, an on-call copilot that remembers what your team did.
When production breaks, the fix is usually already in a postmortem. But most AI assistants start every conversation from zero.
So I gave the agent a memory: Hindsight. Before every answer it recalls the team's incidents. After every fix, it retains what happened.
Here's the same model on the same alert, a payments-api 5xx spike after a deploy, with memory turned off. It's a reasonable plan. And step 4 restarts every payments-api pod.
In August, that exact restart made things worse: a thundering herd on pgbouncer. Nothing in the model knows that. Only the team's memory does.
With memory, Triage recalls the team's incidents. It matches INC-1103 and INC-1067, rolls DB_POOL_MAX back to 25, and lists that restart under "What didn't work".
Compare puts the no-memory plan beside it. Same model, same prompt. The only difference is what Hindsight returned.
I can also just ask. The answer cites INC-1067. Asked what didn't work, it says memory has no record, instead of making one up.
Now something the team has never seen: S3 rejecting receipt links with RequestTimeTooSkewed. The agent says so honestly: low confidence, no precedent.
I write down what really happened: blocked NTP, a 16-minute clock drift, the fix, what didn't work, who fixed it, and that the triage didn't help.
Hindsight extracts the facts in the background. That one note became ten new memories.
Then the same error comes back from a different node. Now it's high confidence. It cites the incident I just resolved, names Priya, and opens with her exact commands.
It isn't perfect: step 4 still restarts the deployment. That's why the code also checks the model against memory, for incidents, people and destructive commands.
What I'd tell anyone building an agent like this: write down what didn't work, because a model can't guess it. Keep the raw log lines. Retain the agent's own grade. And check the model against memory in code.
The code is on GitHub, and the memory is Hindsight. Thanks for watching.
```

## Two alternatives for the headline

- "Same model. Different memory."
- "My agent learned the fix"
