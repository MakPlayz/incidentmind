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

// ------------------------------------------------------------------ the column itself

const HINT = "Ask a question or triage an alert, and the memories behind the answer show here.";
const NO_MATCH = "Nothing in memory matched this. It may be a new kind of incident.";

const card = (c) => `<li data-doc="${esc(c.doc || "")}">
  <div class="mh">${c.doc ? `<span class="mdoc">${esc(c.doc)}</span>` : '<span class="mtitle">Patterns Hindsight noticed</span>'}${c.date ? `<span class="mdate">${esc(c.date)}</span>` : ""}</div>
  ${c.statements.map((s) => `<p class="stmt">${esc(s)}</p>`).join("")}${c.people.length ? `<p class="people">People: ${esc(c.people.join(", "))}</p>` : ""}</li>`;

export function sourcesLoading() {
  $("memory-list").classList.remove("focus");
  $("memory-list").innerHTML = memorySkeleton();
  $("mem-count").textContent = "";
  $("mem-hint").hidden = true;
}

// mems null: nothing asked yet. An empty list: asked, and memory had nothing (emptyText says why).
export function renderSources(mems, cited = [], emptyText = NO_MATCH) {
  const ul = $("memory-list");
  const hint = $("mem-hint");
  ul.classList.remove("focus");
  if (mems == null) {
    ul.innerHTML = "";
    $("mem-count").textContent = "";
    hint.textContent = HINT;
    hint.hidden = false;
    return;
  }
  const cards = groupSources(mems, cited);
  const n = cards.filter((c) => c.doc).length;
  $("mem-count").textContent = n ? `${n} incident${n === 1 ? "" : "s"}` : "";
  hint.textContent = emptyText;
  hint.hidden = cards.length > 0;
  ul.innerHTML = cards.map(card).join("");
}

// Light the card a citation came from, and the pattern cards that name it.
export function focusMemory(doc, scroll = false) {
  const ul = $("memory-list");
  ul.classList.toggle("focus", !!doc);
  let first = null;
  ul.querySelectorAll("li").forEach((li) => {
    const hit = !!doc && (li.dataset.doc === doc || li.textContent.includes(doc));
    li.classList.toggle("hit", hit);
    if (hit && !first) first = li;
  });
  if (scroll && first) first.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// Citation chips: hover lights the source card, a press pins it and scrolls to it.
// onPick runs first on a press, so an older answer can bring its own sources back.
export function bindCitations(root, onPick) {
  root.querySelectorAll(".chip[data-doc]").forEach((c) => {
    c.addEventListener("mouseenter", () => focusMemory(c.dataset.doc));
    c.addEventListener("mouseleave", () => !c.classList.contains("on") && focusMemory(null));
    c.addEventListener("click", () => {
      const on = !c.classList.contains("on");
      document.querySelectorAll(".chip.on").forEach((x) => x.classList.remove("on"));
      if (on) onPick?.(c);
      c.classList.toggle("on", on);
      focusMemory(on ? c.dataset.doc : null, on);
    });
  });
}
