// Shared helpers for the IncidentMind page. Nothing here runs at import time,
// so the page logic can be tested in Node without a browser.
export const $ = (id) => document.getElementById(id);

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// Minimal, safe markdown: escape first, then headings / bullets / bold / inline code.
export const md = (s) =>
  esc(s)
    .replace(/^#{1,6}\s+(.+)$/gm, '<span class="md-h">$1</span>')
    .replace(/^(\s*)[-*]\s+/gm, "$1• ")
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`\n]+)`/g, "<code>$1</code>");

export async function api(path, body) {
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

export function toast(msg, isError = false) {
  const t = $("toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " error" : "");
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (t.hidden = true), isError ? 7000 : 3500);
}

export const spinner = (label) => `<div class="loading" role="status"><span class="spinner"></span>${esc(label)}</div>`;

// Loading states drawn in the shape of what is coming: a plan's sections, a column of memory cards.
export const planSkeleton = (label) =>
  `<div class="skel" role="status"><p class="skel-cap">${esc(label)}</p>
    <i class="w90"></i><i class="w75"></i><i class="gap"></i><i class="w90"></i><i class="w60"></i>
    <i class="gap"></i><i class="w75"></i><i class="w90"></i><i class="w45"></i></div>`;
export const memorySkeleton = () =>
  Array.from({ length: 4 }, () => '<li class="skel-card" aria-hidden="true"><i class="w45"></i><i class="w90"></i><i class="w75"></i></li>').join("");

export function busy(btn, on) {
  btn.disabled = on;
  if (on) btn.setAttribute("aria-busy", "true");
  else btn.removeAttribute("aria-busy");
}

// The flat button kit: an icon block, then the label. Icons are symbols in index.html's sprite.
export const kbtn = (colour, icon, label, attrs = "", tiny = false) =>
  `<button type="button" ${attrs}class="btn k k-${colour}${tiny ? " tiny" : ""}"><span class="k-ico" aria-hidden="true"><svg><use href="#i-${icon}"/></svg></span><span class="k-label">${esc(label)}</span></button>`;

export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// The open view lives in the URL: no hash or #chat is the chat, #ALERT-2207 is that alert.
// An id the server doesn't know (an added alert lost on a restart, a mistyped link) falls back to the chat.
export function parseRoute(hash, alertIds) {
  let id = "";
  try { id = decodeURIComponent(String(hash ?? "").replace(/^#/, "")); } catch { /* malformed: the chat */ }
  return id && id !== "chat" && alertIds.includes(id) ? { view: "alert", id } : { view: "chat" };
}
