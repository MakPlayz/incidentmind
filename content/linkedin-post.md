# LinkedIn post

Post the text between the lines, and tag Code.in in it. Put your article's link in the first comment and the Hindsight link in the second.

The repo link only works for other people once the repo is public.

---

Your on-call agent's best guess is often the fix that already failed.

Same model, same prompt, one difference: memory of what my team did. Picking Hindsight for that over a home-made vector store was my best call.

What I'd copy tomorrow:

1. Store "what didn't work" as its own field. A model can't guess it.
2. Retain raw log lines. The next alert matches on exact error strings.
3. Retain the agent's own grade. "Not helpful" changes the next answer.
4. Check the model against recall in code.

Before: low confidence, "no precedent", call "the owner on-call".
After one resolved incident: high confidence, cites it, names who fixed it, opens with her exact commands.

https://github.com/MakPlayz/incidentmind

#AIAgents #AgentMemory #Hindsight #LLM

---

## First comment

The full write-up, with the code: [paste your article's link here]

## Second comment

Hindsight, the memory layer behind it: https://github.com/vectorize-io/hindsight
