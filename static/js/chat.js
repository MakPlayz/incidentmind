// The chat home screen: a multi-turn conversation about any past incident, answered from team memory.
// (The DOM half of this module arrives with the chat view.)

const MAX_CHARS = 2000; // per message, as /api/chat allows
const MAX_TURNS = 12;

// Up to four questions built from the real history, so the first click already shows memory at work.
export function suggestQuestions(history) {
  const out = [{ label: "What keeps breaking?", kind: "patterns" }];
  const hist = history ?? [];
  if (!hist.length) return out;
  const latest = hist.reduce((a, b) => (b.date > a.date ? b : a));
  out.push({ label: `How did we fix ${latest.id}?`, kind: "ask" });
  const counts = new Map();
  for (const h of hist) counts.set(h.service, (counts.get(h.service) ?? 0) + 1);
  let busiest = null;
  for (const [svc, n] of counts) if (busiest === null || n > counts.get(busiest)) busiest = svc;
  out.push({ label: `What didn’t work on ${busiest}?`, kind: "ask" });
  const others = hist.filter((h) => h.service !== busiest);
  if (others.length) {
    const longest = others.reduce((a, b) => ((b.time_to_resolve_min ?? 0) > (a.time_to_resolve_min ?? 0) ? b : a));
    out.push({ label: `Who knows ${longest.service}?`, kind: "ask" });
  }
  return out;
}

// What the server sees of the thread: no failed or empty turns, each trimmed to the API's limit, the last 12.
export const toApiMessages = (thread) =>
  thread
    .filter((t) => !t.failed && String(t.content ?? "").trim())
    .map((t) => ({ role: t.role, content: String(t.content).slice(0, MAX_CHARS) }))
    .slice(-MAX_TURNS);
