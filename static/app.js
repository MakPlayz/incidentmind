// IncidentMind front-end: vanilla JS modules, no build step.
// The middle column is a chat about any past incident; opening an alert swaps in its triage.
import { $, api, busy, esc, md, parseRoute, planSkeleton, reducedMotion, spinner, toast } from "./js/util.js";
import { bindCitations, renderSources, sourcesLoading } from "./js/sources.js";
import { askChat, initChat, setMemoryFacts, showChat } from "./js/chat.js";

const state = {
  alerts: [],
  history: [],
  memCount: undefined,
  current: null,
  view: "chat",
  triage: {}, // alert id -> { mem, nomem, memErr, nomemErr }, kept for the session
  inflight: {}, // alert id -> { mem, nomem } while a request runs
};

// ------------------------------------------------------------------ status / lists

async function loadStatus() {
  const el = $("mem-total");
  try {
    const s = await api("/api/status");
    const n = s.memory_count;
    state.memCount = n;
    el.textContent = n == null ? "Memory offline" : `${n} ${n === 1 ? "memory" : "memories"}`;
    el.classList.toggle("off", n == null);
    el.title = s.memory_label || "";
  } catch {
    state.memCount = null;
    el.textContent = "Can’t reach the server";
    el.classList.add("off");
  }
  setMemoryFacts(state.memCount, state.history);
}

async function loadAlerts() {
  state.alerts = await api("/api/alerts");
  const ul = $("alert-list");
  ul.innerHTML = state.alerts
    .map(
      (a) => `<li><a class="${esc(a.severity)}${a.resolved ? " resolved" : ""}" href="#${esc(encodeURIComponent(a.id))}" data-id="${esc(a.id)}" aria-label="${esc(a.severity)}, ${esc(a.title)}${a.resolved ? ", resolved" : ""}">
        <span class="sv">${esc(a.severity.replace("SEV", "S"))}</span>
        <div class="body"><div class="t">${esc(a.title)}${a.resolved ? '<span class="done">resolved</span>' : ""}</div>
        <div class="m">${esc(a.service)}</div></div></a></li>`
    )
    .join("");
  // Each alert links to #ALERT-ID and hashchange opens it, so back, copy link and new tab all work.
  // Tapping the alert that is already open only brings it back into view.
  ul.querySelectorAll("a").forEach((link) =>
    link.addEventListener("click", () => { if (link.dataset.id === state.current?.id && state.view === "alert") revealWorkspace(); }));
  markCurrent();
}

// Past incidents are questions: a click asks the chat how that one went.
async function loadHistory() {
  const hist = await api("/api/history");
  hist.sort((a, b) => (a.date < b.date ? 1 : -1));
  state.history = hist;
  setMemoryFacts(state.memCount, hist);
  const longest = Math.max(1, ...hist.map((h) => h.time_to_resolve_min || 0));
  $("history-list").innerHTML = hist
    .map(
      (h) => `<li><a class="hist${h.live ? " live" : ""}" href="#chat" data-id="${esc(h.id)}" title="Ask what happened in ${esc(h.id)}">
        <span class="top"><span class="hid">${esc(h.id)}</span><span class="min">${h.time_to_resolve_min ?? "?"} min</span></span>
        <span class="ttl">${esc(h.title)}</span>
        <span class="bar"><b style="width:${Math.round(((h.time_to_resolve_min || 0) / longest) * 100)}%"></b></span></a></li>`
    )
    .join("");
  // Each one links to the chat; a click also asks about it.
  $("history-list").querySelectorAll("a").forEach((b) =>
    b.addEventListener("click", (ev) => {
      ev.preventDefault();
      openChat();
      askChat(`What happened in ${b.dataset.id}, and how did we fix it?`);
    }));
}

// ------------------------------------------------------------------ views: the URL decides

const alertIds = () => state.alerts.map((a) => a.id);

function route() {
  const r = parseRoute(location.hash, alertIds());
  if (r.view === "alert" && r.id !== state.current?.id) selectAlert(r.id);
  showView(r.view);
}

function openChat() {
  if (parseRoute(location.hash, alertIds()).view !== "chat") location.hash = "chat";
  route();
}

function showView(view) {
  const chat = view === "chat";
  const changed = state.view !== view;
  state.view = view;
  $("chat-view").hidden = !chat;
  $("alert-view").hidden = chat;
  for (const [tab, on] of [[$("tab-chat"), chat], [$("tab-alert"), !chat]]) {
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  markCurrent();
  showChat(chat);
  if (!chat) {
    paintTriage();
    if (changed) revealWorkspace();
  }
}

function markCurrent() {
  document.querySelectorAll("#alert-list a").forEach((link) => {
    if (state.view === "alert" && link.dataset.id === state.current?.id) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  });
}

// On a phone the middle column sits below the alert queue: bring it into view.
function revealWorkspace() {
  if (matchMedia("(max-width: 760px)").matches)
    $("workspace").scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
}

$("tab-chat").addEventListener("click", () => { location.hash = "chat"; });
$("tab-alert").addEventListener("click", () => { if (state.current) location.hash = encodeURIComponent(state.current.id); });
$("tabs").addEventListener("keydown", (ev) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(ev.key)) return;
  const tabs = [...$("tabs").querySelectorAll('[role="tab"]:not([hidden])')];
  const i = tabs.indexOf(document.activeElement);
  const next = ev.key === "Home" ? 0 : ev.key === "End" ? tabs.length - 1 : (i + (ev.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  ev.preventDefault();
  tabs[next].focus();
  tabs[next].click();
});

// ------------------------------------------------------------------ alert view

function selectAlert(id) {
  const a = state.alerts.find((x) => x.id === id);
  if (!a) return;
  state.current = a;
  const tab = $("tab-alert");
  tab.textContent = a.id;
  tab.hidden = false;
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
  $("resolve-out").innerHTML = "";
  $("resolve-form").reset();
}

function renderPlan(el, r) {
  const p = r.plan;
  const list = (items, cls = "", ordered = false) =>
    items.length ? `<${ordered ? "ol" : "ul"} class="${cls}">${items.map((x) => `<li>${md(x)}</li>`).join("")}</${ordered ? "ol" : "ul"}>` : '<span class="muted">None</span>';
  const matched = p.matched_incidents.length
    ? p.matched_incidents.map((m) => `<div class="cite"><button type="button" class="chip" data-doc="${esc(m.id)}" title="Show the memories from ${esc(m.id)}">${esc(m.id)}</button>${m.why ? `<span class="chip-why">${md(m.why)}</span>` : ""}</div>`).join("")
    : "<span>None. Nothing in memory matches this service.</span>";
  const tail = [["Likely cause", p.likely_root_cause], ["Time to mitigate", p.estimated_time_to_mitigate], ["Prevent it", p.prevention]].filter(([, v]) => v);
  el.innerHTML = `
    <div class="sect"><div class="lbl">Summary<span class="conf ${esc(p.confidence)}">${esc(p.confidence)} confidence</span></div>${md(p.summary)}</div>
    ${r.use_memory ? `<div class="sect"><div class="lbl">Seen before</div><div>${matched}</div></div>` : ""}
    <div class="sect"><div class="lbl">What to do</div>${list(p.immediate_actions, "", true)}</div>
    <div class="sect"><div class="lbl">${r.use_memory ? "What didn’t work" : "Avoid"}</div>${list(p.avoid, "avoid")}</div>
    ${r.use_memory ? `<div class="sect"><div class="lbl">Who fixed it</div>${list(p.who_to_page)}</div>` : ""}
    ${tail.length ? `<dl class="tail">${tail.map(([k, v]) => `<dt>${k}</dt><dd>${md(v)}</dd>`).join("")}</dl>` : ""}
    ${(r.notes || []).map((n) => `<div class="note">${esc(n)}</div>`).join("")}`;
  bindCitations(el);
}

function renderTrace(trace) {
  $("trace").innerHTML = trace
    .map((t) => {
      const args = t.args ? esc(JSON.stringify(t.args)) : "";
      const out = t.error ? `<span class="err">failed: ${esc(t.error)}</span>` : t.results != null ? `returned ${t.results} memories` : t.answer ? "returned a reflection" : "";
      return `<li>${esc(t.tool)} ${args} ${out}</li>`;
    })
    .join("");
}

// Draw the open alert from what the session knows: results kept per alert, requests still running.
function paintTriage() {
  const a = state.current;
  if (!a) return;
  const slot = state.triage[a.id] || {};
  const fly = state.inflight[a.id] || {};
  const memShown = fly.mem || slot.mem || slot.memErr;
  const noShown = fly.nomem || slot.nomem || slot.nomemErr;
  busy($("btn-triage"), !!fly.mem);
  $("compare").hidden = !memShown;
  $("compare").classList.toggle("single", !noShown);
  $("col-nomem").hidden = !noShown;
  $("compare-row").hidden = !slot.mem || !!noShown || !!fly.mem;

  if (fly.mem) $("plan-mem").innerHTML = planSkeleton("Recalling past incidents…");
  else if (slot.memErr) $("plan-mem").innerHTML = `<div class="err">${esc(slot.memErr)}</div>`;
  else if (slot.mem) renderPlan($("plan-mem"), slot.mem);
  if (fly.nomem) $("plan-nomem").innerHTML = planSkeleton("Answering without history…");
  else if (slot.nomemErr) $("plan-nomem").innerHTML = `<div class="err">${esc(slot.nomemErr)}</div>`;
  else if (slot.nomem) renderPlan($("plan-nomem"), slot.nomem);

  const trace = !fly.mem && slot.mem ? slot.mem.trace : [];
  $("trace-box").hidden = !trace.length;
  renderTrace(trace);
  $("resolve-panel").hidden = !(slot.mem || slot.memErr) || !!fly.mem;

  if (state.view !== "alert") return;
  if (fly.mem) sourcesLoading();
  else if (slot.mem) renderSources(slot.mem.memories, slot.mem.plan.matched_incidents.map((m) => m.id));
  else renderSources(null);
}

function runTriage(id, mode) {
  const slot = (state.triage[id] ||= {});
  const fly = (state.inflight[id] ||= {});
  if (fly[mode]) return;
  fly[mode] = true;
  delete slot[mode + "Err"];
  if (state.current?.id === id) paintTriage();
  api("/api/triage", { alert_id: id, use_memory: mode === "mem" })
    .then((r) => { slot[mode] = r; })
    .catch((e) => { slot[mode + "Err"] = e.message; })
    .finally(() => {
      fly[mode] = false;
      if (state.current?.id === id) paintTriage();
    });
}

$("btn-triage").addEventListener("click", () => state.current && runTriage(state.current.id, "mem"));
$("btn-compare").addEventListener("click", () => state.current && runTriage(state.current.id, "nomem"));

// ------------------------------------------------------------------ resolve / seed / add alert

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
    setTimeout(loadStatus, 4000); // retain is async: the count updates a few seconds later
  } catch (e) {
    $("resolve-out").innerHTML = `<span class="err">${esc(e.message)}</span>`;
  } finally {
    busy(btn, false);
  }
});

async function seed(btn = $("btn-seed")) {
  const text = btn.querySelector(".k-label") || btn;
  const label = text.textContent;
  busy(btn, true);
  text.textContent = "Loading…";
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
    text.textContent = label;
  }
}
$("btn-seed").addEventListener("click", () => seed());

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
    location.hash = encodeURIComponent(a.id);
  } catch (e) {
    toast(e.message, true);
  }
});

// ------------------------------------------------------------------ boot

initChat({ seed });
window.addEventListener("hashchange", route);
loadStatus();
loadHistory().catch(() => {});
loadAlerts()
  .then(route)
  .catch((e) => { toast(e.message, true); route(); });
