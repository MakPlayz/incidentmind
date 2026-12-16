"""FastAPI server: JSON API + the single-page on-call console in /static."""

from __future__ import annotations

import json
import logging
import mimetypes
from datetime import datetime
from typing import Any, Literal

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import config
from .agent import IncidentAgent
from .memory import MemoryError_, build_memory

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
log = logging.getLogger("incidentmind")

memory = build_memory()
agent = IncidentAgent(memory)

PAST = json.loads((config.DATA_DIR / "past_incidents.json").read_text(encoding="utf-8"))
ALERTS: dict[str, dict[str, Any]] = {
    a["id"]: a for a in json.loads((config.DATA_DIR / "live_alerts.json").read_text(encoding="utf-8"))
}
RESOLVED: dict[str, dict[str, Any]] = {}

# Windows maps .js to text/plain, and browsers refuse module scripts served that way.
mimetypes.add_type("text/javascript", ".js")

app = FastAPI(title="IncidentMind", version="1.0")
STATIC = config.ROOT / "static"
app.mount("/static", StaticFiles(directory=STATIC), name="static")


class AlertIn(BaseModel):
    service: str = Field(min_length=1, max_length=80)
    title: str = Field(min_length=1, max_length=200)
    alert: str = Field(default="", max_length=1000)
    severity: str = Field(default="SEV2", max_length=10)
    context: str = Field(default="", max_length=2000)
    logs: str = Field(default="", max_length=6000)


class TriageIn(BaseModel):
    alert_id: str
    use_memory: bool = True


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=2000)


class ChatIn(BaseModel):
    messages: list[ChatMessage] = Field(min_length=1, max_length=12)


class ResolveIn(BaseModel):
    alert_id: str
    root_cause: str = Field(default="", max_length=2000)
    fix: str = Field(min_length=3, max_length=3000)
    didnt_work: str = Field(default="", max_length=2000)
    minutes: int = Field(default=0, ge=0, le=100000)
    responder: str = Field(default="", max_length=200)
    agent_helpful: bool | None = None
    feedback: str = Field(default="", max_length=1000)


def _alert(alert_id: str) -> dict[str, Any]:
    alert = ALERTS.get(alert_id)
    if not alert:
        raise HTTPException(404, f"Unknown alert {alert_id}")
    return alert


def _fail(exc: Exception, what: str):
    log.exception("%s failed", what)
    if isinstance(exc, MemoryError_):
        raise HTTPException(502, str(exc))
    raise HTTPException(502, f"{what} failed: {type(exc).__name__}: {str(exc)[:300]}")


@app.get("/")
def index():
    return FileResponse(STATIC / "index.html")


@app.get("/api/status")
def status():
    return {
        "company": config.COMPANY,
        "memory_backend": memory.backend,
        "memory_label": memory.label(),
        "memory_count": memory.count(),
        "llm_label": agent.llm_label,
        "llm_ready": agent.groq is not None,
    }


@app.get("/api/alerts")
def alerts():
    return [{**a, "resolved": a["id"] in RESOLVED} for a in ALERTS.values()]


@app.post("/api/alerts")
def create_alert(body: AlertIn):
    alert_id = f"ALERT-{3000 + len(ALERTS)}"
    ALERTS[alert_id] = {"id": alert_id, "fired_at": datetime.now().astimezone().isoformat(), **body.model_dump()}
    return ALERTS[alert_id]


@app.get("/api/history")
def history():
    return [
        {k: inc[k] for k in ("id", "date", "severity", "service", "title", "time_to_resolve_min")}
        for inc in PAST
    ] + [
        {"id": k, "date": v["at"], "severity": ALERTS[k].get("severity"), "service": ALERTS[k]["service"],
         "title": ALERTS[k]["title"], "time_to_resolve_min": v["minutes"], "live": True}
        for k, v in RESOLVED.items()
    ]


@app.post("/api/seed")
def seed():
    """Load the team's past postmortems into memory (the 'weeks of history')."""
    try:
        return memory.retain_incidents(PAST)
    except Exception as exc:
        _fail(exc, "Seeding memory")


@app.post("/api/triage")
def triage(body: TriageIn):
    alert = _alert(body.alert_id)
    try:
        return agent.triage(alert, use_memory=body.use_memory)
    except Exception as exc:
        _fail(exc, "Triage")


@app.post("/api/chat")
def chat(body: ChatIn):
    """Chat about any past incident: recall from team memory, then one grounded model call."""
    try:
        return agent.chat([m.model_dump() for m in body.messages])
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    except Exception as exc:
        _fail(exc, "Chat")


@app.post("/api/resolve")
def resolve(body: ResolveIn):
    alert = _alert(body.alert_id)
    try:
        retained = agent.resolve(alert, body.model_dump())
    except Exception as exc:
        _fail(exc, "Saving resolution")
    RESOLVED[alert["id"]] = {"minutes": body.minutes, "at": datetime.now().astimezone().isoformat()}
    return {"retained": retained}


@app.get("/api/patterns")
def patterns():
    try:
        return {"text": agent.patterns()}
    except Exception as exc:
        _fail(exc, "Pattern reflection")
