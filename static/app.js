// IncidentMind front-end: vanilla JS, no build step.
const $ = (id) => document.getElementById(id);
const state = { alerts: [], current: null, busy: false };

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Minimal, safe markdown: escape first, then headings / bullets / bold / inline code.
const md = (s) =>
  esc(s)
    .replace(/^#{1,6}\s+(.+)$/gm, '<span class="md-h">$1</span>')
    .replace(/^(\s*)[-*]\s+/gm, "$1• ")
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>");

async function api(path, body) {
  const opts = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(path, opts);
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    const detail = data?.detail;
    const msg = Array.isArray(detail) ? detail.map((d) => `${d.loc?.slice(-1)[0]}: ${d.msg}`).join("; ") : detail;
    throw new Error(msg || `${res.status} ${res.statusText}`);
  }
  return data;
}

function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error" : "");
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), isError ? 7000 : 3500);
}

const spinner = (label) => `<div class="loading" role="status"><span class="spinner"></span>${esc(label)}</div>`;

// Loading states drawn in the shape of what is coming: a plan's sections, a column of memory cards.
const planSkeleton = (label) =>
  `<div class="skel" role="status"><p class="skel-cap">${esc(label)}</p>
    <i class="w90"></i><i class="w75"></i><i class="gap"></i><i class="w90"></i><i class="w60"></i>
    <i class="gap"></i><i class="w75"></i><i class="w90"></i><i class="w45"></i></div>`;
const memorySkeleton = () =>
  Array.from({ length: 4 }, () => '<li class="skel-card" aria-hidden="true"><i class="w45"></i><i class="w90"></i><i class="w75"></i></li>').join("");

function busy(btn, on) {
  btn.disabled = on;
  if (on) btn.setAttribute("aria-busy", "true");
  else btn.removeAttribute("aria-busy");
}

// ------------------------------------------------------------------ status / lists

async function loadStatus() {
  try {
    const s = await api("/api/status");
    const pm = $("pill-memory");
    const count = s.memory_count == null ? "" : `, ${s.memory_count} memories`;
    pm.lastElementChild.textContent = `${s.memory_label.replace(" · ", ": ")}${count}`;
    pm.className = "link " + (s.memory_backend === "hindsight" ? "ok" : "warn");
    const pl = $("pill-llm");
    pl.lastElementChild.textContent = s.llm_label.replace(" · ", ": ");
    pl.className = "link " + (s.llm_ready ? "ok" : "warn");
  } catch (e) {
    $("pill-memory").lastElementChild.textContent = "Can’t reach the IncidentMind server. Is it running?";
    $("pill-memory").className = "link warn";
  }
}

async function loadAlerts() {
  state.alerts = await api("/api/alerts");
  const ul = $("alert-list");
  ul.innerHTML = state.alerts
    .map(
      (a) => `<li><a class="${esc(a.severity)}${a.resolved ? " resolved" : ""}" href="#${esc(encodeURIComponent(a.id))}" data-id="${esc(a.id)}"${state.current?.id === a.id ? ' aria-current="true"' : ""} aria-label="${esc(a.severity)}, ${esc(a.title)}${a.resolved ? ", resolved" : ""}">
        <span class="sv">${esc(a.severity.replace("SEV", "S"))}</span>
        <div class="body"><div class="t">${esc(a.title)}${a.resolved ? '<span class="done">resolved</span>' : ""}</div>
        <div class="m">${esc(a.service)}</div></div></a></li>`
    )
    .join("");
  // Each alert links to #ALERT-ID and hashchange opens it, so back, copy link and new tab all work.
  // Tapping the alert that is already open only brings it back into view.
  ul.querySelectorAll("a").forEach((link) =>
    link.addEventListener("click", () => { if (link.dataset.id === state.current?.id) revealIncident(); }));
}

async function loadHistory() {
  const hist = await api("/api/history");
  hist.sort((a, b) => (a.date < b.date ? 1 : -1));
  const longest = Math.max(1, ...hist.map((h) => h.time_to_resolve_min || 0));
  $("history-list").innerHTML = hist
    .map(
      (h) => `<li class="${h.live ? "live" : ""}"><div class="top"><span class="hid">${esc(h.id)}</span>
        <span class="min">${h.time_to_resolve_min ?? "?"} min</span></div><div class="ttl">${esc(h.title)}</div>
        <div class="bar"><b style="width:${Math.round(((h.time_to_resolve_min || 0) / longest) * 100)}%"></b></div></li>`
    )
    .join("");
}

// ------------------------------------------------------------------ alert workspace

// On a phone the incident opens below the queue: bring it into view.
function revealIncident() {
  if (matchMedia("(max-width: 760px)").matches)
    $("incident").scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function selectAlert(id) {
  const a = state.alerts.find((x) => x.id === id);
  if (!a) return;
  state.current = a;
  if (decodeURIComponent(location.hash.slice(1)) !== id) history.replaceState(null, "", "#" + encodeURIComponent(id));
  $("empty").hidden = true;
  $("incident").hidden = false;
  revealIncident();
  $("inc-sev").textContent = a.severity;
  $("inc-sev").className = "sev " + a.severity;
  $("inc-svc").textContent = a.service;
  $("inc-id").textContent = a.id;
  $("inc-time").textContent = a.fired_at ? "fired " + new Date(a.fired_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
  $("inc-title").textContent = a.title;
  $("inc-alert").textContent = a.alert || "";
  $("inc-context").textContent = a.context || "";
  $("inc-logs").textContent = a.logs || "(no logs)";
  $("inc-logs").hidden = !a.logs;
  for (const el of ["compare", "trace-box", "ask-panel", "resolve-panel"]) $(el).hidden = true;
  $("ask-answer").innerHTML = "";
  $("resolve-out").innerHTML = "";
  $("resolve-form").reset();
  renderMemories(null);
  document.querySelectorAll("#alert-list a").forEach((link) => {
    if (link.dataset.id === id) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  });
}

function renderPlan(el, r) {
  const p = r.plan;
  const list = (items, cls = "", ordered = false) =>
    items.length ? `<${ordered ? "ol" : "ul"} class="${cls}">${items.map((x) => `<li>${md(x)}</li>`).join("")}</${ordered ? "ol" : "ul"}>` : '<span class="muted">-</span>';
  const matched = p.matched_incidents.length
    ? p.matched_incidents.map((m) => `<div class="cite"><button type="button" class="chip" data-doc="${esc(m.id)}" title="Show the memories from ${esc(m.id)}">${esc(m.id)}</button>${m.why ? `<span class="chip-why">${md(m.why)}</span>` : ""}</div>`).join("")
    : '<span>None. Nothing in memory matches this service.</span>';
  el.innerHTML = `
    <div class="sect"><div class="lbl">Summary<span class="conf ${esc(p.confidence)}">${esc(p.confidence)} confidence</span></div>${md(p.summary)}</div>
    <div class="sect"><div class="lbl">Likely root cause</div>${md(p.likely_root_cause)}</div>
    ${r.use_memory ? `<div class="sect"><div class="lbl">Matched past incidents</div><div>${matched}</div></div>` : ""}
    <div class="sect"><div class="lbl">Immediate actions</div>${list(p.immediate_actions, "", true)}</div>
    <div class="sect"><div class="lbl">Avoid</div>${list(p.avoid, "avoid")}</div>
    ${r.use_memory ? `<div class="sect"><div class="lbl">Who to page</div>${list(p.who_to_page)}</div>` : ""}
    <div class="sect"><div class="lbl">Time to mitigate</div><span class="eta">${esc(p.estimated_time_to_mitigate || "-")}</span></div>
    ${p.prevention ? `<div class="sect"><div class="lbl">Prevent recurrence</div>${md(p.prevention)}</div>` : ""}
    ${(r.notes || []).map((n) => `<div class="note">${esc(n)}</div>`).join("")}`;
  el.querySelectorAll(".chip").forEach((c) => {
    c.addEventListener("mouseenter", () => focusMemory(c.dataset.doc));
    c.addEventListener("mouseleave", () => !c.classList.contains("on") && focusMemory(null));
    c.addEventListener("click", () => {
      const on = !c.classList.contains("on");
      document.querySelectorAll(".chip.on").forEach((x) => x.classList.remove("on"));
      c.classList.toggle("on", on);
      focusMemory(on ? c.dataset.doc : null, on);
    });
  });
}

// Light the memories a matched incident came from: its own facts, and insights that name it.
function focusMemory(doc, scroll = false) {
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

const KIND = { world: "Fact", experience: "What was done", observation: "Insight Hindsight formed" };

function renderMemories(mems) {
  const ul = $("memory-list");
  ul.classList.remove("focus");
  if (mems == null) {
    ul.innerHTML = "";
    $("mem-count").textContent = "";
    $("mem-hint").hidden = false;
    $("mem-hint").textContent = "Memories Hindsight recalls for the selected alert appear here.";
    return;
  }
  $("mem-count").textContent = `${mems.length} recalled`;
  $("mem-hint").hidden = mems.length > 0;
  $("mem-hint").textContent = "Nothing in memory looks like this. It may be a new kind of incident.";
  ul.innerHTML = mems
    .map(
      (m) => `<li data-doc="${esc(m.document_id || "")}"><div class="mh">${m.document_id ? `<span class="mdoc">${esc(m.document_id)}</span>` : ""}
        <span class="mtype">${esc(KIND[m.type] || m.type)}</span><span class="mdate">${esc(m.occurred || "")}</span></div>
        <div class="mtext">${esc(m.text)}</div></li>`
    )
    .join("");
}

function renderTrace(trace) {
  $("trace-box").hidden = !trace.length;
  $("trace").innerHTML = trace
    .map((t) => {
      const args = t.args ? esc(JSON.stringify(t.args)) : "";
      const out = t.error ? `<span class="err">failed: ${esc(t.error)}</span>` : t.results != null ? `returned ${t.results} memories` : t.answer ? "returned a reflection" : "";
      return `<li>${esc(t.tool)} ${args} ${out}</li>`;
    })
    .join("");
}

async function triage() {
  const a = state.current;
  if (!a || state.busy) return;
  state.busy = true;
  const btn = $("btn-triage");
  busy(btn, true);
  const compare = $("chk-compare").checked;
  $("compare").hidden = false;
  $("compare").classList.toggle("single", !compare);
  $("col-nomem").hidden = !compare;
  $("plan-mem").innerHTML = planSkeleton("Recalling past incidents…");
  $("plan-nomem").innerHTML = planSkeleton("Answering without history…");
  $("mem-meta").textContent = "";
  $("mem-count").textContent = "";
  $("mem-hint").hidden = true;
  $("memory-list").classList.remove("focus");
  $("memory-list").innerHTML = memorySkeleton();

  const withMem = api("/api/triage", { alert_id: a.id, use_memory: true })
    .then((r) => {
      renderPlan($("plan-mem"), r);
      renderMemories(r.memories);
      renderTrace(r.trace);
      const calls = r.trace.length;
      $("mem-meta").textContent = `${r.memories.length} memories, ${calls} lookup${calls === 1 ? "" : "s"}, ${r.elapsed_s}s`;
    })
    .catch((e) => {
      $("plan-mem").innerHTML = `<div class="err">${esc(e.message)}</div>`;
      renderMemories(null);
    });
  const noMem = compare
    ? api("/api/triage", { alert_id: a.id, use_memory: false })
        .then((r) => renderPlan($("plan-nomem"), r))
        .catch((e) => ($("plan-nomem").innerHTML = `<div class="err">${esc(e.message)}</div>`))
    : Promise.resolve();

  await Promise.all([withMem, noMem]);
  $("ask-panel").hidden = false;
  $("resolve-panel").hidden = false;
  busy(btn, false);
  state.busy = false;
}

// ------------------------------------------------------------------ ask / resolve / seed / patterns

$("ask-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const q = $("ask-input").value.trim();
  if (!q || !state.current) return;
  $("ask-answer").innerHTML = spinner("Searching memory…");
  try {
    const r = await api("/api/ask", { alert_id: state.current.id, question: q });
    $("ask-answer").innerHTML = md(r.answer);
    if (r.memories?.length) renderMemories(r.memories);
  } catch (e) {
    $("ask-answer").innerHTML = `<span class="err">${esc(e.message)}</span>`;
  }
});

$("resolve-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!state.current) return;
  const f = new FormData(ev.target);
  const helpful = f.get("agent_helpful");
  const body = {
    alert_id: state.current.id,
    root_cause: f.get("root_cause"),
    fix: f.get("fix"),
    didnt_work: f.get("didnt_work"),
    minutes: Number(f.get("minutes") || 0),
    responder: f.get("responder"),
    agent_helpful: helpful === "" ? null : helpful === "true",
    feedback: f.get("feedback"),
  };
  const btn = ev.target.querySelector("button");
  busy(btn, true);
  $("resolve-out").innerHTML = spinner("Retaining in Hindsight…");
  try {
    const r = await api("/api/resolve", body);
    $("resolve-out").innerHTML = `<b>Retained in Hindsight:</b>\n<span class="muted">${esc(r.retained)}</span>`;
    toast("Retained. The next alert like this one will use it.");
    await Promise.all([loadAlerts(), loadHistory()]);
    setTimeout(loadStatus, 4000); // async retain: count updates a few seconds later
  } catch (e) {
    $("resolve-out").innerHTML = `<span class="err">${esc(e.message)}</span>`;
  } finally {
    busy(btn, false);
  }
});

$("btn-seed").addEventListener("click", async () => {
  const btn = $("btn-seed");
  busy(btn, true);
  btn.textContent = "Loading…";
  try {
    const r = await api("/api/seed", {});
    toast(`Retained ${r.items} past postmortems${r.async ? " (Hindsight is extracting facts in the background)" : ""}.`);
    const poll = setInterval(loadStatus, 5000);
    setTimeout(() => clearInterval(poll), 90000);
    loadStatus();
  } catch (e) {
    toast(e.message, true);
  } finally {
    busy(btn, false);
    btn.textContent = "Load team history";
  }
});

$("btn-patterns").addEventListener("click", async () => {
  $("patterns-body").innerHTML = spinner("Reflecting across every incident…");
  $("dlg-patterns").showModal();
  try {
    const r = await api("/api/patterns");
    $("patterns-body").innerHTML = md(r.text || "No patterns yet. Load team history, then try again.");
  } catch (e) {
    $("patterns-body").innerHTML = `<span class="err">${esc(e.message)}</span>`;
  }
});

$("btn-new-alert").addEventListener("click", () => $("dlg-alert").showModal());
$("btn-cancel-alert").addEventListener("click", () => $("dlg-alert").close());
$("alert-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const body = Object.fromEntries(new FormData(ev.target));
  try {
    const a = await api("/api/alerts", body);
    $("dlg-alert").close();
    ev.target.reset();
    await loadAlerts();
    selectAlert(a.id);
  } catch (e) {
    toast(e.message, true);
  }
});

$("btn-triage").addEventListener("click", triage);

// ------------------------------------------------------------------ boot
// The open alert lives in the URL (#ALERT-2207), so a refresh or a shared link reopens it.
function openFromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id && id !== state.current?.id && state.alerts.some((a) => a.id === id)) selectAlert(id);
}
window.addEventListener("hashchange", openFromHash);

loadStatus();
loadAlerts().then(openFromHash).catch((e) => toast(e.message, true));
loadHistory().catch(() => {});
