// The chat home screen: a multi-turn conversation about any past incident, answered from team memory.
import { $, api, busy, esc, md, reducedMotion } from "./util.js";
import { bindCitations, renderSources, sourcesLoading } from "./sources.js";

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

// ------------------------------------------------------------------ the chat view

const KEY = "im-chat-v1"; // the thread survives a refresh, not a new tab
let thread = [];
let pending = false;
let epoch = 0; // bumped by New chat, so a late answer can't land in the new thread
let memCount;
let history = [];
let seedFn = async () => {};

const chatActive = () => !$("chat-view").hidden;
const motion = () => (reducedMotion() ? "auto" : "smooth");

function load() {
  try {
    const t = JSON.parse(sessionStorage.getItem(KEY) || "[]");
    return Array.isArray(t) ? t : [];
  } catch { return []; }
}
function save() {
  try { sessionStorage.setItem(KEY, JSON.stringify(thread.slice(-40))); } catch { /* storage full or off */ }
}

// One line on what broke, in words an on-call engineer can act on.
function explain(e) {
  if (e instanceof TypeError) return "Can’t reach the IncidentMind server. Is it running?";
  if (/429|rate.?limit/i.test(e.message)) return "The model is rate-limited right now. Wait a few seconds, then try again.";
  return e.message || "Something went wrong.";
}

const who = (name) => `<p class="who">${name}</p>`;

function turnHTML(t, i) {
  if (t.role === "user") {
    return `<li class="turn you">${who("You")}<p class="said">${esc(t.content)}</p></li>` +
      (t.failed ? `<li class="turn failed">${who("IncidentMind")}<p class="err">${esc(t.failed)}</p><button type="button" class="btn tiny" data-retry="${i}">Try again</button></li>` : "");
  }
  const chips = (t.cited || []).map((id) => `<button type="button" class="chip" data-doc="${esc(id)}" data-turn="${i}" title="Show the memories from ${esc(id)}">${esc(id)}</button>`);
  const plain = (t.uncited || []).map((id) => `<span class="nochip" title="Not in team memory">${esc(id)}<span class="visually-hidden"> (not in team memory)</span></span>`);
  const cites = chips.length || plain.length ? `<div class="cites">${chips.join("")}${plain.join("")}</div>` : "";
  return `<li class="turn bot">${who("IncidentMind")}<div class="answer-paper"><div class="answer-text">${md(t.content)}</div>${cites}</div></li>`;
}

const pendingHTML = `<li class="turn bot">${who("IncidentMind")}<div class="answer-paper"><div class="skel" role="status"><p class="skel-cap">Searching team memory…</p><i class="w90"></i><i class="w75"></i><i class="w60"></i></div></div></li>`;

function paint() {
  const ul = $("thread");
  ul.innerHTML = thread.map(turnHTML).join("") + (pending ? pendingHTML : "");
  $("chat-intro").hidden = thread.length > 0 || pending;
  $("btn-new-chat").hidden = !chatActive() || !thread.length;
  busy($("btn-send"), pending);
  bindCitations(ul, (chip) => showTurnSources(Number(chip.dataset.turn)));
  ul.querySelectorAll("[data-retry]").forEach((b) => b.addEventListener("click", () => retry(Number(b.dataset.retry))));
}

function paintIntro() {
  const facts = $("chat-facts");
  const box = $("suggest");
  if (memCount === 0) {
    facts.textContent = "Your team memory is empty.";
    box.innerHTML = '<button type="button" class="btn primary" id="btn-seed-empty">Load team history</button>';
    $("btn-seed-empty").addEventListener("click", (ev) => seedFn(ev.currentTarget));
    return;
  }
  facts.textContent = memCount === undefined ? "" : memCount === null
    ? "Team memory can’t be reached right now, so answers may fail."
    : `Answers come from ${memCount} memories across ${history.length} incidents.`;
  box.innerHTML = suggestQuestions(history).map((s) => `<button type="button" class="btn" data-kind="${s.kind}">${esc(s.label)}</button>`).join("");
  box.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => askChat(b.textContent, b.dataset.kind)));
}

function showTurnSources(i) {
  const t = thread[i];
  if (!t) return renderSources(null);
  if (t.kind === "patterns") return renderSources([], [], "This answer is Hindsight reflecting across every incident, so it has no single source.");
  renderSources(t.sources || [], t.cited || []);
}

// The Sources column follows the middle column: in Chat, it shows the last answer's memories.
export function showChat(active) {
  $("btn-new-chat").hidden = !active || !thread.length;
  if (!active) return;
  if (pending) return sourcesLoading();
  const i = thread.findLastIndex((t) => t.role === "assistant");
  if (i < 0) renderSources(null);
  else showTurnSources(i);
}

export function setMemoryFacts(count, hist) {
  memCount = count;
  history = hist || [];
  paintIntro();
}

export async function askChat(question, kind = "ask") {
  const q = String(question ?? "").trim();
  if (!q || pending) return;
  const mine = epoch;
  pending = true;
  thread.push({ role: "user", content: q, kind });
  save();
  paint();
  if (chatActive()) sourcesLoading();
  $("thread").lastElementChild?.scrollIntoView({ block: "nearest", behavior: motion() });
  let answer = null;
  let failed = null;
  try {
    if (kind === "patterns") {
      const r = await api("/api/patterns");
      answer = { role: "assistant", content: r.text || "", kind };
    } else {
      const r = await api("/api/chat", { messages: toApiMessages(thread) });
      answer = { role: "assistant", content: r.answer || "", cited: r.cited || [], uncited: r.uncited_ids || [], sources: r.sources || [] };
    }
    if (!answer.content.trim()) { answer = null; failed = "No answer came back. Try again."; }
  } catch (e) {
    failed = explain(e);
  }
  if (mine !== epoch) return;
  pending = false;
  if (failed) thread[thread.length - 1].failed = failed;
  else thread.push(answer);
  save();
  paint();
  if (chatActive()) showChat(true);
  // Bring the start of the answer into view, not its end.
  $("thread").lastElementChild?.scrollIntoView({ block: "start", behavior: motion() });
}

function retry(i) {
  const t = thread[i];
  if (!t || pending) return;
  thread.splice(i, 1);
  askChat(t.content, t.kind);
}

export function initChat({ seed }) {
  seedFn = seed;
  thread = load().filter((t) => t && (t.role === "user" || t.role === "assistant"));
  const input = $("chat-input");
  const grow = () => {
    input.style.height = "auto";
    const line = parseFloat(getComputedStyle(input).lineHeight) || 21;
    input.style.height = `${Math.min(input.scrollHeight + 2, Math.ceil(line * 4 + 20))}px`;
  };
  input.addEventListener("input", grow);
  // The field shows a "/" key: pressing it anywhere outside a text field jumps to the chat box.
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "/" || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const t = ev.target;
    if (t.closest?.("input, textarea, select, [contenteditable]") || $("chat-view").hidden) return;
    ev.preventDefault();
    input.focus();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      $("composer").requestSubmit();
    }
  });
  $("composer").addEventListener("submit", (ev) => {
    ev.preventDefault();
    if (pending || !input.value.trim()) return;
    const q = input.value;
    input.value = "";
    grow();
    askChat(q);
  });
  $("btn-new-chat").addEventListener("click", () => {
    epoch++;
    pending = false;
    thread = [];
    save();
    paint();
    showChat(chatActive());
    input.focus();
  });
  paint();
}
