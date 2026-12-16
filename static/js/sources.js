// The Sources column: the memories behind the answer in the middle column, one card per past incident.
import { $, esc, memorySkeleton } from "./util.js";

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (k) => k.split(" ").length;

// Hindsight records carry " | "-joined fragments ("When: …", "Where: …", "Involving: …").
// The card already shows the date, so When and Where go; Involving becomes a People line.
export function cleanStatement(text) {
  const people = [];
  const kept = [];
  for (const part of String(text ?? "").split(/\s*\|\s*/)) {
    const p = part.trim();
    if (!p || /^(when|where)\s*:/i.test(p)) continue;
    const who = p.match(/^involving\s*:\s*(.+)/i);
    if (who) people.push(who[1].trim());
    else kept.push(p);
  }
  return { text: kept.join(" "), people };
}

// One card per incident: cited ones first, then the rest in recall order, at most `max`;
// memories with no incident (Hindsight's own observations) share one card at the end.
export function groupSources(mems, cited = [], max = 6) {
  const groups = new Map();
  for (const m of mems ?? []) {
    const doc = m.document_id || null;
    if (!groups.has(doc)) groups.set(doc, { doc, date: null, statements: [], keys: [], people: [] });
    const g = groups.get(doc);
    g.date ??= m.occurred || null;
    const { text, people } = cleanStatement(m.text);
    for (const p of people) if (!g.people.includes(p)) g.people.push(p);
    const key = norm(text);
    // Exact repeats collapse, and so does a statement already said at more length.
    if (!key || g.keys.some((k) => k === key || (words(key) >= 3 && k.includes(key)))) continue;
    const shorter = g.keys.findIndex((k) => words(k) >= 3 && key.includes(k));
    if (shorter >= 0) { g.keys[shorter] = key; g.statements[shorter] = text; }
    else { g.keys.push(key); g.statements.push(text); }
  }
  const cards = [...groups.values()].map(({ keys, ...card }) => ({ ...card, statements: card.statements.slice(0, 3) }));
  const rank = (c) => (cited.includes(c.doc) ? cited.indexOf(c.doc) : cited.length);
  const incidents = cards.filter((c) => c.doc).sort((a, b) => rank(a) - rank(b)).slice(0, max);
  return [...incidents, ...cards.filter((c) => !c.doc && c.statements.length)];
}
