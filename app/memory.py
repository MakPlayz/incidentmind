"""Memory layer.

`HindsightMemory` is the real thing: every incident, resolution and piece of
responder feedback is retained in a Hindsight memory bank, and the agent uses
recall (search) and reflect (reasoning over memory) while triaging.

`LocalMemory` is a tiny keyword-search stand-in used only when HINDSIGHT_URL is
not configured, so the UI can be developed offline. The UI labels which backend
is active so a demo never passes the fallback off as Hindsight.
"""

from __future__ import annotations

import json
import logging
import re
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from . import config

log = logging.getLogger("incidentmind.memory")

BANK_MISSION = (
    f"You are the institutional memory of the {config.COMPANY} SRE / on-call team. "
    "Remember every production incident: the alert, symptoms, error signatures in logs, "
    "the root cause, the exact commands and steps that fixed it, what did NOT work, "
    "how long it took, who responded, and follow-up actions. Track recurring patterns "
    "across services so future responders can mitigate faster."
)


@dataclass
class Memory:
    text: str
    type: str = "world"
    document_id: str | None = None
    occurred: str | None = None
    score: float | None = None
    meta: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "text": self.text,
            "type": self.type,
            "document_id": self.document_id,
            "occurred": self.occurred,
            "score": self.score,
        }


class MemoryError_(RuntimeError):
    """Raised when the memory backend fails; message is safe to show in the UI."""


# --------------------------------------------------------------------------- #
# Formatting helpers shared by both backends
# --------------------------------------------------------------------------- #

def incident_to_text(inc: dict[str, Any]) -> str:
    """Render a postmortem as prose. Hindsight extracts facts from natural text best."""
    lines = [
        f"Incident {inc['id']} ({inc.get('severity', 'SEV?')}) on service {inc['service']}: {inc['title']}.",
        f"Alert that fired: {inc.get('alert', '')}",
        f"Symptoms: {inc.get('symptoms', '')}",
    ]
    if inc.get("logs"):
        lines.append(f"Key log lines / error signature: {inc['logs']}")
    lines.append(f"Root cause: {inc.get('root_cause', 'unknown')}")
    if inc.get("resolution"):
        lines.append("How it was fixed: " + " ; ".join(inc["resolution"]))
    if inc.get("what_didnt_work"):
        lines.append(f"What did NOT work: {inc['what_didnt_work']}")
    if inc.get("time_to_resolve_min") is not None:
        lines.append(f"Time to resolve: {inc['time_to_resolve_min']} minutes.")
    if inc.get("responders"):
        lines.append("Responders: " + ", ".join(inc["responders"]))
    if inc.get("follow_ups"):
        lines.append("Follow-up actions: " + " ; ".join(inc["follow_ups"]))
    return "\n".join(lines)


def _parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


# --------------------------------------------------------------------------- #
# Hindsight backend
# --------------------------------------------------------------------------- #

class _OneThread:
    """Make every client call on one dedicated thread.

    The sync Hindsight client runs each call on the calling thread's event loop, but its
    aiohttp session stays bound to the loop it was first used on. FastAPI serves requests
    from a thread pool, so a call from any other thread fails with "Timeout context manager
    should be used inside a task". Creating the client and making every call on a single
    worker thread keeps one loop; calls queue (each takes ~2 s).
    """

    def __init__(self, factory):
        self._pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="hindsight")
        self._client = self._pool.submit(factory).result()

    def __getattr__(self, name):
        attr = getattr(self._client, name)
        if not callable(attr):
            return attr

        def call(*args, **kwargs):
            return self._pool.submit(attr, *args, **kwargs).result()

        return call


def _bank_missing(exc: Exception) -> bool:
    """Hindsight creates a bank on its first retain; until then recall answers 404 "Bank ... not found"."""
    text = str(exc)
    return "404" in text and "not found" in text.lower() and "bank" in text.lower()


class HindsightMemory:
    backend = "hindsight"

    def __init__(self, base_url: str, api_key: str | None, bank_id: str):
        from hindsight_client import Hindsight  # imported lazily so the fallback works without it

        self.bank_id = bank_id
        self.client = _OneThread(lambda: Hindsight(base_url=base_url, api_key=api_key, timeout=120.0))
        self._bank_ready = False

    def label(self) -> str:
        return f"Hindsight · bank '{self.bank_id}'"

    def ensure_bank(self) -> None:
        if self._bank_ready:
            return
        try:
            self.client.create_bank(
                bank_id=self.bank_id,
                name=f"{config.COMPANY} SRE incident memory",
                mission=BANK_MISSION,
                disposition={"skepticism": 4, "literalism": 4, "empathy": 2},
            )
        except Exception as exc:  # bank may already exist; retain/recall still work
            log.info("create_bank skipped: %s", exc)
        self._bank_ready = True

    def retain_incidents(self, incidents: list[dict[str, Any]], wait: bool = False) -> dict[str, Any]:
        self.ensure_bank()
        items = []
        for inc in incidents:
            item: dict[str, Any] = {
                "content": incident_to_text(inc),
                "context": "production incident postmortem",
                "document_id": inc["id"],
                "metadata": {"service": inc["service"], "severity": inc.get("severity", "")},
                "tags": [f"service:{inc['service']}", "postmortem"],
            }
            ts = _parse_ts(inc.get("date") or inc.get("fired_at"))
            if ts:
                item["timestamp"] = ts
            items.append(item)
        try:
            resp = self.client.retain_batch(bank_id=self.bank_id, items=items, retain_async=not wait)
        except Exception as exc:
            raise MemoryError_(f"Hindsight retain failed: {exc}") from exc
        return {"items": len(items), "async": getattr(resp, "var_async", not wait)}

    def retain_note(self, content: str, context: str, document_id: str, tags: list[str]) -> None:
        self.ensure_bank()
        try:
            self.client.retain(
                bank_id=self.bank_id,
                content=content,
                context=context,
                document_id=document_id,
                timestamp=datetime.now(timezone.utc),
                tags=tags,
                retain_async=True,
            )
        except Exception as exc:
            raise MemoryError_(f"Hindsight retain failed: {exc}") from exc

    def recall(self, query: str, max_tokens: int = 2048, limit: int = 12) -> list[Memory]:
        try:
            resp = self.client.recall(bank_id=self.bank_id, query=query, max_tokens=max_tokens, budget="mid")
        except Exception as exc:
            if _bank_missing(exc):
                return []  # a team's first day: nothing remembered yet
            raise MemoryError_(f"Hindsight recall failed: {exc}") from exc
        out = []
        # Results come back ranked; keep the top facts so the prompt and the panel stay focused.
        for r in (resp.results or [])[:limit]:
            occurred = r.occurred_start or r.mentioned_at
            service = (r.metadata or {}).get("service") or next(
                (t.split(":", 1)[1] for t in (r.tags or []) if t.startswith("service:")), None
            )
            out.append(
                Memory(
                    text=r.text,
                    type=r.type or "world",
                    document_id=r.document_id,
                    occurred=str(occurred)[:10] if occurred else None,
                    meta={"service": service} if service else {},
                )
            )
        return out

    def reflect(self, query: str) -> str:
        try:
            resp = self.client.reflect(bank_id=self.bank_id, query=query, budget="mid")
        except Exception as exc:
            if _bank_missing(exc):
                return "No team memory yet. Resolve an incident or load team history first."
            raise MemoryError_(f"Hindsight reflect failed: {exc}") from exc
        return resp.text or ""

    def count(self) -> int | None:
        try:
            return self.client.list_memories(bank_id=self.bank_id, limit=1).total
        except Exception as exc:
            if _bank_missing(exc):
                return 0
            log.info("list_memories failed: %s", exc)
            return None


# --------------------------------------------------------------------------- #
# Offline fallback (NOT Hindsight) - keyword overlap over stored documents
# --------------------------------------------------------------------------- #

_WORD = re.compile(r"[a-z0-9_\-\.]{3,}")
_STOP = {"the", "and", "for", "with", "was", "not", "but", "from", "that", "this", "after", "are", "has"}


def _tokens(text: str) -> set[str]:
    return {w for w in _WORD.findall(text.lower()) if w not in _STOP}


class LocalMemory:
    backend = "local"

    def __init__(self) -> None:
        self.path = config.DATA_DIR / ".local_memory.json"
        self.docs: list[dict[str, Any]] = []
        if self.path.exists():
            self.docs = json.loads(self.path.read_text(encoding="utf-8"))

    def label(self) -> str:
        return "Local keyword fallback (Hindsight not configured)"

    def _save(self) -> None:
        self.path.write_text(json.dumps(self.docs, indent=1), encoding="utf-8")

    def _upsert(self, doc_id: str, text: str, occurred: str | None, type_: str, service: str | None) -> None:
        self.docs = [d for d in self.docs if d["document_id"] != doc_id]
        self.docs.append(
            {"document_id": doc_id, "text": text, "occurred": occurred, "type": type_, "service": service}
        )

    def retain_incidents(self, incidents: list[dict[str, Any]], wait: bool = False) -> dict[str, Any]:
        for inc in incidents:
            ts = inc.get("date") or inc.get("fired_at")
            self._upsert(inc["id"], incident_to_text(inc), ts[:10] if ts else None, "world", inc["service"])
        self._save()
        return {"items": len(incidents), "async": False}

    def retain_note(self, content: str, context: str, document_id: str, tags: list[str]) -> None:
        service = next((t.split(":", 1)[1] for t in tags if t.startswith("service:")), None)
        self._upsert(document_id, content, datetime.now().date().isoformat(), "experience", service)
        self._save()

    def recall(self, query: str, max_tokens: int = 2048) -> list[Memory]:
        q = _tokens(query)
        scored = []
        for d in self.docs:
            overlap = len(q & _tokens(d["text"]))
            if overlap >= 3:
                scored.append((overlap, d))
        scored.sort(key=lambda x: -x[0])
        return [
            Memory(text=d["text"], type=d["type"], document_id=d["document_id"], occurred=d["occurred"], score=s,
                   meta={"service": d["service"]} if d.get("service") else {})
            for s, d in scored[:6]
        ]

    def reflect(self, query: str) -> str:
        hits = self.recall(query)
        if not hits:
            return "No relevant history in memory."
        return "Most relevant past incidents: " + "; ".join(
            f"{h.document_id}: {h.text.splitlines()[0]}" for h in hits[:4]
        )

    def count(self) -> int | None:
        return len(self.docs)


def build_memory():
    if config.HINDSIGHT_URL:
        return HindsightMemory(config.HINDSIGHT_URL, config.HINDSIGHT_API_KEY, config.BANK_ID)
    log.warning("HINDSIGHT_URL not set - using LocalMemory fallback")
    return LocalMemory()
