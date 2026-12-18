"""The incident-response agent.

Triage flow (memory ON):
  1. Always recall from Hindsight using the alert + log signature (guaranteed grounding).
  2. Let the LLM call tools for more memory: `search_incident_memory` (recall) and
     `reflect_on_history` (Hindsight reflect) - e.g. to look up a specific error string.
  3. Produce a structured triage plan citing past incident IDs.

Memory OFF runs the same model with no memories and no tools: the "before" in the demo.

Function calling with open models can fail (malformed arguments, `tool_use_failed`).
Every failure path degrades to a no-tools call over the memories already gathered, so
the responder always gets an answer.
"""

from __future__ import annotations

import json
import logging
import re
import time
from typing import Any

from groq import APIConnectionError, Groq

from . import config
from .memory import Memory, MemoryError_

log = logging.getLogger("incidentmind.agent")

TRIAGE_SCHEMA_HINT = """Respond with ONLY a JSON object with these keys:
{
  "summary": "one sentence: what is happening",
  "likely_root_cause": "most likely cause, specific",
  "confidence": "high" | "medium" | "low",
  "matched_incidents": [{"id": "INC-xxxx", "why": "what matches"}],
  "immediate_actions": ["ordered, concrete steps with exact commands where known"],
  "avoid": ["things that did NOT work before or would make it worse"],
  "who_to_page": ["person (role) - why"],
  "estimated_time_to_mitigate": "e.g. 10-15 min",
  "prevention": "one follow-up to stop this recurring"
}
Rules for immediate_actions: 3-6 items, ordered least-disruptive first. Each item is ONE line in the
form "Plain-English step: `exact command`" (the command part is optional). No markdown code fences,
no numbering, no multi-line scripts. Never put destructive steps (force-deleting pods, deleting data or
indexes, flushing caches) in immediate_actions unless memory shows that exact step fixed this exact issue."""

SYSTEM_WITH_MEMORY = f"""You are IncidentMind, the on-call copilot for the {config.COMPANY} SRE team.
You have access to the team's incident memory (Hindsight). Ground every recommendation in it:
cite past incident IDs, reuse the exact commands that worked, warn about what did NOT work,
and name the people who fixed similar issues. If the alert does not match anything in memory,
say so plainly, set confidence to "low", and give a careful generic investigation plan.
Never invent incident IDs. Use the tools if the provided memories are not enough.
Destructive commands (kill, delete, drop, flush, truncate, rm, wipe, purge): copy them exactly as memory
records them, with every selector, filter, path, limit and target. Never widen one to "all". If the new
alert needs a different target (other coordinates, another host), say what to change in words.
matched_incidents: only past incidents with the same service/technology or the same failure mechanism.
A shared generic symptom (e.g. "disk full", "5xx") on a different system is NOT a match: never apply
another system's commands (e.g. Postgres fixes to OpenSearch). With no true match, leave it empty and
set confidence to "low".
who_to_page: ONLY people whose names appear in the memories, with the role and incident shown there
(e.g. "David Okafor (Identity) - fixed INC-1049"). Never invent names or roles. If no responder in
memory fits, name the owning team by role instead (e.g. "search-service owner").
{TRIAGE_SCHEMA_HINT}"""

SYSTEM_NO_MEMORY = f"""You are an on-call assistant for {config.COMPANY}. You have NO knowledge of this
team's history, past incidents, people or runbooks. Give your best generic triage.
matched_incidents and who_to_page must be empty lists.
{TRIAGE_SCHEMA_HINT}"""

CHAT_SYSTEM = f"""You are IncidentMind, the on-call copilot for the {config.COMPANY} SRE team.
Answer the engineer's question using ONLY the team memories below. Keep it to about 120 words
unless they ask for detail: plain sentences, commands in backticks. Cite the incident ID
(INC-xxxx or ALERT-xxxx) for every fact you use. If the memories don't cover the question,
say so plainly. Never name a person the memories don't mention. Copy destructive commands (kill,
delete, drop, flush, truncate, rm, wipe, purge) exactly as memory records them, scope included: never
widen one to everything."""

# Past incidents are INC-…; resolved live alerts are retained under their ALERT-… id.
_IDS = re.compile(r"\b(?:INC|ALERT)-\d+\b")
_HYPHENS = re.compile("[\u2010\u2011\u2012\u2013]")
# The model sometimes echoes the memories block's own markers: 【INC-1067 | experience】.
_MARKER = re.compile(r"\s*\u3010([^\u3011|]+?)(?:\s*\|[^\u3011]*)?\u3011")


_CODE = re.compile(r"`+([^`\n]+?)`+")
_DESTRUCTIVE = re.compile(r"(?:^|[\s/;&|])(?:kill|killall|pkill|rm|del|delete|drop|truncate|flushall|flushdb|wipe|purge)\b", re.I)
_SPACES = re.compile(r"\s+")


# After a recorded command, prose goes on ("... to clear the pile"). These say the command itself went on:
# a flag, path, selector, number or name-with-punctuation, or an SQL-style keyword (WHERE, LIMIT).
_ARGUMENT = re.compile(r"[-/@$*~.'\"{\[<>|&=]|\S*[\w][-/=_:@]\w|\S*\d|[A-Z]{2,}\b")
_COMMAND_END = re.compile(r"[`'\"),.;:!?]*(?:\s+|$)")
_SEPARATOR = re.compile(r";|&&")


def _is_recorded(cmd: str, memory_text: str) -> bool:
    """True if memory holds this whole command, not just a longer one that starts the same way.

    A plain substring test lets `/kill @e` through when memory recorded `/kill @e[distance=..48]`.
    Code spans are compared exactly. In prose, a plain word after the command is read as the
    sentence continuing, so an argument that is a plain lower-case word can't be told apart.
    """
    cmd = _SPACES.sub(" ", cmd)
    for span in _CODE.findall(memory_text):
        for part in [span, *_SEPARATOR.split(span)]:
            part = _SPACES.sub(" ", part).strip()
            if part == cmd or part.endswith(" " + cmd):
                return True
    prose = _SPACES.sub(" ", _CODE.sub(" ; ", memory_text))
    start = r"(?<!\w)" if cmd[:1].isalnum() else ""
    for m in re.finditer(start + re.escape(cmd), prose):
        end = _COMMAND_END.match(prose, m.end())
        if end and (end.group().strip() or not _ARGUMENT.match(prose, end.end())):
            return True
    return False


def _widened_commands(text: str, memory_text: str) -> list[str]:
    """Destructive commands in a suggestion that memory never recorded word for word.

    The model generalises: a fix recorded as `/kill @e[type=item,distance=..48]` can come back as
    `/kill @e[type=item]`, which on a live server deletes every dropped item in the world.
    """
    out = []
    for cmd in _CODE.findall(text):
        cmd = cmd.strip()
        if _DESTRUCTIVE.search(cmd) and cmd not in out and not _is_recorded(cmd, memory_text):
            out.append(cmd)
    return out


def _scope_note(cmds: list[str]) -> str:
    return ("Check its scope before running: " + ", ".join(f"`{c}`" for c in cmds)
            + ". Team memory doesn’t record it in this form, and a wider command can destroy more than the fix did.")


def _tidy_answer(text: str) -> str:
    """Plain hyphens in IDs, so they can be cited; memory-block markers become (INC-1067)."""
    return _MARKER.sub(lambda m: f" ({m.group(1).strip()})", _HYPHENS.sub("-", text)).strip()

TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "search_incident_memory",
            "description": "Search the team's incident memory (past incidents, fixes, what failed, responders). "
            "Use specific error strings, service names or symptoms as the query.",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "search query"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "reflect_on_history",
            "description": "Ask the memory system to reason across ALL past incidents, e.g. "
            "'Has this pattern happened before and what was the lasting fix?'",
            "parameters": {
                "type": "object",
                "properties": {"question": {"type": "string"}},
                "required": ["question"],
            },
        },
    },
]


def alert_to_text(alert: dict[str, Any]) -> str:
    return (
        f"[{alert.get('severity')}] {alert.get('service')}: {alert.get('title')}\n"
        f"Alert: {alert.get('alert')}\n"
        f"Context: {alert.get('context', '')}\n"
        f"Logs:\n{alert.get('logs', '')}"
    )


def _memories_block(mems: list[Memory]) -> str:
    if not mems:
        return "(no relevant memories found)"
    return "\n".join(
        f"- [{m.document_id or 'consolidated insight'} | {m.occurred or '?'} | {m.type}] {m.text}" for m in mems
    )


def _extract_json(text: str) -> dict[str, Any] | None:
    if not text:
        return None
    text = text.strip()
    fence = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.S)
    if fence:
        text = fence.group(1)
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        return json.loads(text[start : end + 1])
    except json.JSONDecodeError:
        return None


_FENCE = re.compile(r"^\s*`{3}\w*\s*$")
_NUMBERING = re.compile(r"^\s*(?:\d+[.)]|[-*•])\s+")
_NAME = re.compile(r"^\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)")


def _clean_actions(items: list[str]) -> list[str]:
    """Drop stray code fences / numbering the model sometimes emits as separate list items."""
    out = []
    for item in items:
        if _FENCE.match(item) or not item.strip():
            continue
        out.append(_NUMBERING.sub("", item.strip()).strip())
    return [x for x in out if x]


def _grounded_people(entries: list[str], memory_text: str) -> list[str]:
    """Keep a who_to_page entry only if the person it names appears in the recalled memories.

    Role-only entries ("search-service owner") have no leading proper name and are kept.
    """
    kept = []
    for e in entries:
        m = _NAME.match(e)
        if m and m.group(1) not in memory_text:
            log.info("dropped ungrounded person: %s", e)
            continue
        kept.append(e)
    return kept


def _normalise(plan: dict[str, Any]) -> dict[str, Any]:
    def as_list(v):
        if v is None:
            return []
        return v if isinstance(v, list) else [v]

    matched = []
    for m in as_list(plan.get("matched_incidents")):
        if isinstance(m, dict):
            matched.append({"id": str(m.get("id", "")), "why": str(m.get("why", ""))})
        elif isinstance(m, str):
            matched.append({"id": m, "why": ""})
    return {
        "summary": str(plan.get("summary", "")),
        "likely_root_cause": str(plan.get("likely_root_cause", "")),
        "confidence": str(plan.get("confidence", "low")).lower(),
        "matched_incidents": matched,
        "immediate_actions": _clean_actions([str(x) for x in as_list(plan.get("immediate_actions"))]),
        "avoid": [str(x) for x in as_list(plan.get("avoid"))],
        "who_to_page": [str(x) for x in as_list(plan.get("who_to_page"))],
        "estimated_time_to_mitigate": str(plan.get("estimated_time_to_mitigate", "")),
        "prevention": str(plan.get("prevention", "")),
    }


class IncidentAgent:
    def __init__(self, memory):
        self.memory = memory
        self.groq = None
        if config.GROQ_API_KEY:
            # Groq's free tier allows 8k tokens/min; the SDK backs off on 429 using Retry-After.
            # The timeout is per attempt: a responder shouldn't wait minutes for the fallback.
            self.groq = Groq(api_key=config.GROQ_API_KEY, max_retries=3, timeout=20.0)

    @property
    def llm_label(self) -> str:
        return f"Groq · {config.GROQ_MODEL}" if self.groq else "Offline template (set GROQ_API_KEY)"

    # ------------------------------------------------------------------ LLM plumbing

    def _chat(self, messages, tools=None, json_mode=False):
        kwargs: dict[str, Any] = {"model": config.GROQ_MODEL, "messages": messages, "temperature": 0.2}
        if tools:
            kwargs["tools"] = tools
            kwargs["tool_choice"] = "auto"
        if json_mode:
            kwargs["response_format"] = {"type": "json_object"}
        return self.groq.chat.completions.create(**kwargs)

    def _run_tool(self, name: str, raw_args: str, trace: list, gathered: list[Memory]) -> str:
        try:
            args = json.loads(raw_args or "{}")
        except json.JSONDecodeError:
            trace.append({"tool": name, "error": "malformed arguments", "args": raw_args})
            return "ERROR: arguments were not valid JSON. Call again with valid JSON."
        try:
            if name == "search_incident_memory":
                q = str(args.get("query", "")).strip()
                if not q:
                    return "ERROR: query is required."
                mems = self.memory.recall(q)
                gathered.extend(m for m in mems if m.text not in {g.text for g in gathered})
                trace.append({"tool": name, "args": {"query": q}, "results": len(mems)})
                return _memories_block(mems)
            if name == "reflect_on_history":
                q = str(args.get("question", "")).strip()
                if not q:
                    return "ERROR: question is required."
                answer = self.memory.reflect(q)
                trace.append({"tool": name, "args": {"question": q}, "answer": answer})
                return answer or "(no answer)"
        except MemoryError_ as exc:
            trace.append({"tool": name, "error": str(exc)})
            return f"ERROR: memory unavailable ({exc}). Continue with what you have."
        trace.append({"tool": name, "error": "unknown tool"})
        return f"ERROR: unknown tool {name}. Available: search_incident_memory, reflect_on_history."

    def _final_json(self, system: str, user: str) -> dict[str, Any]:
        """No-tools JSON call: the reliable last step / fallback."""
        resp = self._chat(
            [{"role": "system", "content": system}, {"role": "user", "content": user}], json_mode=True
        )
        plan = _extract_json(resp.choices[0].message.content or "")
        if plan is None:
            raise ValueError("model did not return JSON")
        return plan

    # ------------------------------------------------------------------ public API

    def triage(self, alert: dict[str, Any], use_memory: bool = True) -> dict[str, Any]:
        t0 = time.time()
        trace: list[dict[str, Any]] = []
        gathered: list[Memory] = []
        notes: list[str] = []
        alert_text = alert_to_text(alert)

        if use_memory:
            try:
                gathered = self.memory.recall(alert_text)
                trace.append({"tool": "recall (automatic)", "args": {"query": alert.get("title")}, "results": len(gathered)})
            except MemoryError_ as exc:
                notes.append(str(exc))
                trace.append({"tool": "recall (automatic)", "error": str(exc)})

        if not self.groq:
            plan = self._offline_plan(alert, gathered if use_memory else [])
            notes.append("LLM offline: plan assembled from memory without a model.")
        else:
            try:
                if use_memory:
                    plan = self._agent_loop(alert_text, gathered, trace, notes)
                else:
                    plan = self._final_json(SYSTEM_NO_MEMORY, f"New alert:\n{alert_text}")
            except Exception as exc:  # Groq down, rate-limited, or no usable JSON
                log.warning("model unavailable, using the offline plan: %s", exc)
                plan = self._offline_plan(alert, gathered)
                source = "team memory" if use_memory else "a generic checklist"
                notes.append(f"The model failed ({type(exc).__name__}); this plan comes from {source}, without the model.")

        result = _normalise(plan)
        if not use_memory:
            result["matched_incidents"], result["who_to_page"] = [], []
        else:
            memory_text = "\n".join(m.text for m in gathered)
            result["who_to_page"] = _grounded_people(result["who_to_page"], memory_text)
            # Drop incident IDs the model cited that memory never returned.
            known = {m.document_id for m in gathered if m.document_id} | set(re.findall(r"INC-\d+", memory_text))
            matched = [m for m in result["matched_incidents"] if m["id"] in known]
            # A precedent must be on the same service: a shared symptom ("disk full") on another
            # system is not a match, and its fix (e.g. Postgres commands) would mislead the responder.
            doc_service = {m.document_id: m.meta.get("service") for m in gathered if m.document_id}
            svc = alert.get("service")
            cross = [m for m in matched if doc_service.get(m["id"]) not in (None, svc)]
            matched = [m for m in matched if m not in cross]
            result["matched_incidents"] = matched
            widened = _widened_commands("\n".join(result["immediate_actions"]), memory_text)
            if widened:
                notes.append(_scope_note(widened))
            if cross:
                notes.append(
                    "Set aside look-alike incidents on other services: " + ", ".join(m["id"] for m in cross)
                )
            if not matched:
                # No precedent: be honest about confidence, and don't claim anyone has fixed this before.
                if result["confidence"] != "low":
                    result["confidence"] = "low"
                result["who_to_page"] = [p for p in result["who_to_page"] if not _NAME.match(p)] or [
                    f"{svc} owner on-call"
                ]
        return {
            "plan": result,
            "memories": [m.to_dict() for m in gathered],
            "trace": trace,
            "notes": notes,
            "elapsed_s": round(time.time() - t0, 1),
            "use_memory": use_memory,
        }

    def _agent_loop(self, alert_text: str, gathered: list[Memory], trace: list, notes: list) -> dict[str, Any]:
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": SYSTEM_WITH_MEMORY},
            {
                "role": "user",
                "content": f"New alert:\n{alert_text}\n\nMemories recalled for this alert:\n{_memories_block(gathered)}",
            },
        ]
        for _round in range(3):
            try:
                resp = self._chat(messages, tools=TOOLS)
            except APIConnectionError:
                raise  # Groq is unreachable: a second call would only make the responder wait longer
            except Exception as exc:  # e.g. groq BadRequestError code=tool_use_failed
                notes.append(f"Tool calling failed ({type(exc).__name__}); answered from recalled memories.")
                log.warning("tool loop error: %s", exc)
                break
            msg = resp.choices[0].message
            if not msg.tool_calls:
                plan = _extract_json(msg.content or "")
                if plan:
                    return plan
                notes.append("Model reply was not JSON; re-asked in JSON mode.")
                break
            messages.append(
                {
                    "role": "assistant",
                    "content": msg.content or "",
                    "tool_calls": [
                        {"id": tc.id, "type": "function", "function": {"name": tc.function.name, "arguments": tc.function.arguments}}
                        for tc in msg.tool_calls
                    ],
                }
            )
            for tc in msg.tool_calls:
                output = self._run_tool(tc.function.name, tc.function.arguments, trace, gathered)
                messages.append({"role": "tool", "tool_call_id": tc.id, "content": output[:6000]})

        # Fallback / final: single JSON-mode call over everything gathered so far.
        tool_findings = "\n".join(
            f"- {t['tool']}: {t.get('answer', '')}" for t in trace if t.get("answer")
        )
        user = (
            f"New alert:\n{alert_text}\n\nMemories:\n{_memories_block(gathered)}"
            + (f"\n\nInsights from memory reflection:\n{tool_findings}" if tool_findings else "")
        )
        return self._final_json(SYSTEM_WITH_MEMORY, user)

    def _offline_plan(self, alert: dict[str, Any], mems: list[Memory]) -> dict[str, Any]:
        # Another service's fix would mislead the responder (see the cross-service check in triage).
        mems = [m for m in mems if m.meta.get("service") in (None, alert.get("service"))]
        if not mems:
            return {
                "summary": alert.get("title", ""),
                "likely_root_cause": "Unknown - no model available and no matching incident in memory.",
                "confidence": "low",
                "immediate_actions": [
                    "Check recent deploys and config changes for the service",
                    "Compare error rate with traffic and dependency health",
                    "Roll back the most recent change if it correlates",
                ],
                "avoid": [],
            }
        top = mems[0]
        ids = []
        for m in mems:
            if m.document_id and m.document_id not in ids:
                ids.append(m.document_id)
        return {
            "summary": alert.get("title", ""),
            "likely_root_cause": f"Similar to {top.document_id or 'a past incident'}: {top.text[:300]}",
            "confidence": "medium",
            "matched_incidents": [{"id": i, "why": "recalled from memory"} for i in ids[:3]],
            "immediate_actions": [m.text[:240] for m in mems[:3]],
        }

    def chat(self, messages: list[dict[str, str]]) -> dict[str, Any]:
        """A multi-turn chat about any past incident, answered only from team memory."""
        turns = [{"role": m["role"], "content": m["content"]} for m in messages]
        if not turns or turns[-1]["role"] != "user":
            raise ValueError("The last message must be the user's question.")
        # The question before this one comes along, so a short follow-up still finds its incident.
        query = "\n".join([t["content"] for t in turns if t["role"] == "user"][-2:])
        mems = self.memory.recall(query)
        if self.groq is None:
            answer = self.memory.reflect(query)
        else:
            system = CHAT_SYSTEM + "\n\nTeam memories:\n" + _memories_block(mems)
            resp = self._chat([{"role": "system", "content": system}] + turns[-6:])
            answer = _tidy_answer(resp.choices[0].message.content or "")
        known = {m.document_id for m in mems if m.document_id}
        for m in mems:
            known.update(_IDS.findall(m.text))
        widened = _widened_commands(answer, "\n".join(m.text for m in mems))
        if widened:
            answer += "\n\n" + _scope_note(widened)
        named = list(dict.fromkeys(_IDS.findall(answer)))
        return {
            "answer": answer,
            "sources": [m.to_dict() for m in mems],
            "cited": [i for i in named if i in known],
            "uncited_ids": [i for i in named if i not in known],
        }

    def resolve(self, alert: dict[str, Any], resolution: dict[str, Any]) -> str:
        """Retain how this incident was actually resolved - this is how the agent learns."""
        helpful = resolution.get("agent_helpful")
        verdict = {True: "WAS helpful", False: "was NOT helpful"}.get(helpful, "was not rated")
        content = (
            f"Incident {alert['id']} ({alert.get('severity')}) on service {alert.get('service')}: {alert.get('title')}.\n"
            f"Alert that fired: {alert.get('alert')}\n"
            f"Key log lines / error signature: {alert.get('logs', '')}\n"
            f"Root cause: {resolution.get('root_cause', '').strip() or 'not recorded'}\n"
            f"How it was fixed: {resolution.get('fix', '').strip() or 'not recorded'}\n"
            f"What did NOT work: {resolution.get('didnt_work', '').strip() or 'N/A'}\n"
            f"Time to resolve: {resolution.get('minutes', '?')} minutes.\n"
            f"Responders: {resolution.get('responder', '').strip() or 'unknown'}\n"
            f"IncidentMind's triage suggestion {verdict} for this incident."
            + (f" Responder feedback: {resolution['feedback'].strip()}" if resolution.get("feedback", "").strip() else "")
        )
        self.memory.retain_note(
            content,
            context="production incident resolution and responder feedback",
            document_id=alert["id"],
            tags=[f"service:{alert.get('service')}", "resolution"],
        )
        return content

    def patterns(self) -> str:
        return self.memory.reflect(
            "Looking across all past incidents: which failure patterns keep recurring, on which services, "
            "how did time-to-resolve change on repeat occurrences, and which single preventive fix would "
            "remove the most future pages? Be specific and cite incident IDs."
        )
