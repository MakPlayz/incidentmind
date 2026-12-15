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

const spinner = (label) => `<div class="loading"><span class="spinner"></span>${esc(label)}</div>`;

// ------------------------------------------------------------------ status / lists

async function loadStatus() {
  try {
    const s = await api("/api/status");
    const pm = $("pill-memory");
    const count = s.memory_count == null ? "" : ` · ${s.memory_count} memories`;
    pm.textContent = `Memory: ${s.memory_label}${count}`;
    pm.className = "pill " + (s.memory_backend === "hindsight" ? "ok" : "warn");
    const pl = $("pill-llm");
    pl.textContent = `LLM: ${s.llm_label}`;
    pl.className = "pill " + (s.llm_ready ? "ok" : "warn");
  } catch (e) {
    $("pill-memory").textContent = "Server unreachable";
  }
}

async function loadAlerts() {
  state.alerts = await api("/api/alerts");
  const ul = $("alert-list");
  ul.innerHTML = state.alerts
    .map(
      (a) => `<li class="${esc(a.severity)} ${a.resolved ? "resolved" : ""} ${state.current?.id === a.id ? "active" : ""}" data-id="${esc(a.id)}">
        <div class="t">${esc(a.title)}${a.resolved ? '<span class="badge">resolved</span>' : ""}</div>
        <div class="m">${esc(a.severity)} · ${esc(a.service)} · ${esc(a.id)}</div></li>`
    )
    .join("");
  ul.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => selectAlert(li.dataset.id)));
}

async function loadHistory() {
  const hist = await api("/api/history");
  hist.sort((a, b) => (a.date < b.date ? 1 : -1));
  $("history-list").innerHTML = hist
    .map(
      (h) => `<li class="${h.live ? "live" : ""}"><span class="hid">${esc(h.id)}</span>
        <span class="mttr">${h.time_to_resolve_min ?? "?"} min</span><br>${esc(h.title)}</li>`
    )
    .join("");
}

// ------------------------------------------------------------------ alert workspace

function selectAlert(id) {
  const a = state.alerts.find((x) => x.id === id);
  if (!a) return;
  state.current = a;
  $("empty").hidden = true;
  $("incident").hidden = false;
  $("inc-sev").textContent = a.severity;
  $("inc-sev").className = "sev " + a.severity;
  $("inc-svc").textContent = a.service;
  $("inc-id").textContent = a.id;
  $("inc-time").textContent = a.fired_at ? new Date(a.fired_at).toLocaleString() : "";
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
  document.querySelectorAll("#alert-list li").forEach((li) => li.classList.toggle("active", li.dataset.id === id));
}

function renderPlan(el, r) {
  const p = r.plan;
  const list = (items, cls = "", ordered = false) =>
    items.length ? `<${ordered ? "ol" : "ul"} class="${cls}">${items.map((x) => `<li>${md(x)}</li>`).join("")}</${ordered ? "ol" : "ul"}>` : '<span class="muted">-</span>';
  const matched = p.matched_incidents.length
    ? p.matched_incidents.map((m) => `<span class="chip">${esc(m.id)}</span>${m.why ? `<span class="chip-why">${md(m.why)}</span>` : ""}`).join("")
    : '<span class="muted">none</span>';
  el.innerHTML = `
    <div class="sect"><div class="lbl">Summary <span class="conf ${esc(p.confidence)}">${esc(p.confidence)} confidence</span></div>${md(p.summary)}</div>
    <div class="sect"><div class="lbl">Likely root cause</div>${md(p.likely_root_cause)}</div>
    ${r.use_memory ? `<div class="sect"><div class="lbl">Matched past incidents</div><div>${matched}</div></div>` : ""}
    <div class="sect"><div class="lbl">Immediate actions</div>${list(p.immediate_actions, "", true)}</div>
    <div class="sect"><div class="lbl">Avoid</div>${list(p.avoid, "avoid")}</div>
    ${r.use_memory ? `<div class="sect"><div class="lbl">Who to page</div>${list(p.who_to_page)}</div>` : ""}
    <div class="sect"><div class="lbl">Est. time to mitigate</div><span class="eta">${esc(p.estimated_time_to_mitigate || "-")}</span></div>
    ${p.prevention ? `<div class="sect"><div class="lbl">Prevent recurrence</div>${md(p.prevention)}</div>` : ""}
    ${(r.notes || []).map((n) => `<div class="note">⚠ ${esc(n)}</div>`).join("")}`;
}

function renderMemories(mems) {
  const ul = $("memory-list");
  if (mems == null) {
    ul.innerHTML = "";
    $("mem-count").textContent = "";
    $("mem-hint").hidden = false;
    $("mem-hint").textContent = "Memories Hindsight recalls for the selected alert appear here.";
    return;
  }
  $("mem-count").textContent = `${mems.length} recalled`;
  $("mem-hint").hidden = mems.length > 0;
  $("mem-hint").textContent = "Nothing relevant in memory. This looks like a new kind of incident.";
  ul.innerHTML = mems
    .map(
      (m, i) => `<li style="animation-delay:${i * 40}ms"><div class="mh"><span class="mdoc">${esc(m.document_id || (m.type === "observation" ? "insight" : "note"))}</span>
        <span class="mtype">${esc(m.type)}</span><span class="mdate">${esc(m.occurred || "")}</span></div>
        <div class="mtext">${esc(m.text)}</div></li>`
    )
    .join("");
}

function renderTrace(trace) {
  $("trace-box").hidden = !trace.length;
  $("trace").innerHTML = trace
    .map((t) => {
      const args = t.args ? esc(JSON.stringify(t.args)) : "";
      const out = t.error ? `<span class="err">error: ${esc(t.error)}</span>` : t.results != null ? `→ ${t.results} memories` : t.answer ? "→ reflection" : "";
      return `<li>${esc(t.tool)} ${args} ${out}</li>`;
    })
    .join("");
}

async function triage() {
  const a = state.current;
  if (!a || state.busy) return;
  state.busy = true;
  const btn = $("btn-triage");
  btn.disabled = true;
  const compare = $("chk-compare").checked;
  $("compare").hidden = false;
  $("compare").classList.toggle("single", !compare);
  $("col-nomem").hidden = !compare;
  $("plan-mem").innerHTML = spinner("Recalling past incidents and reasoning…");
  $("plan-nomem").innerHTML = spinner("Thinking without history…");
  $("mem-meta").textContent = "";
  renderMemories([]);
  $("mem-hint").textContent = "Recalling…";
  $("mem-hint").hidden = false;

  const withMem = api("/api/triage", { alert_id: a.id, use_memory: true })
    .then((r) => {
      renderPlan($("plan-mem"), r);
      renderMemories(r.memories);
      renderTrace(r.trace);
      const calls = r.trace.length;
      $("mem-meta").textContent = `${r.memories.length} memories · ${calls} memory call${calls === 1 ? "" : "s"} · ${r.elapsed_s}s`;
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
  btn.disabled = false;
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
  btn.disabled = true;
  $("resolve-out").innerHTML = spinner("Retaining in Hindsight…");
  try {
    const r = await api("/api/resolve", body);
    $("resolve-out").innerHTML = `<b>Retained to memory:</b>\n<span class="muted">${esc(r.retained)}</span>`;
    toast("Resolution retained. IncidentMind will use it next time.");
    await Promise.all([loadAlerts(), loadHistory()]);
    setTimeout(loadStatus, 4000); // async retain: count updates a few seconds later
  } catch (e) {
    $("resolve-out").innerHTML = `<span class="err">${esc(e.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
});

$("btn-seed").addEventListener("click", async () => {
  const btn = $("btn-seed");
  btn.disabled = true;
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
    btn.disabled = false;
    btn.textContent = "Load team history";
  }
});

$("btn-patterns").addEventListener("click", async () => {
  $("patterns-body").innerHTML = spinner("Hindsight is reflecting across all incidents…");
  $("dlg-patterns").showModal();
  try {
    const r = await api("/api/patterns");
    $("patterns-body").innerHTML = md(r.text || "No patterns yet. Load team history first.");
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
loadStatus();
loadAlerts().catch((e) => toast(e.message, true));
loadHistory().catch(() => {});
