"""Agent tests with a fake LLM: tool-calling loop, tool_use_failed fallback, bad JSON, offline mode."""
import json
import sys
from pathlib import Path
from types import SimpleNamespace as NS

import httpx
import pytest
from groq import APIConnectionError

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app import config  # noqa: E402
from app.agent import IncidentAgent, _widened_commands  # noqa: E402
from app.memory import LocalMemory, incident_to_text  # noqa: E402

PAST = json.loads((config.DATA_DIR / "past_incidents.json").read_text(encoding="utf-8"))
ALERTS = {a["id"]: a for a in json.loads((config.DATA_DIR / "live_alerts.json").read_text(encoding="utf-8"))}
PLAN = {"summary": "s", "likely_root_cause": "pool", "confidence": "high",
        "matched_incidents": [{"id": "INC-1042", "why": "same error"}], "immediate_actions": ["a"],
        "avoid": ["restart"], "who_to_page": ["Priya"], "estimated_time_to_mitigate": "10m", "prevention": "p"}


def msg(content=None, tool_calls=None):
    return NS(choices=[NS(message=NS(content=content, tool_calls=tool_calls))])


def tc(i, name, args):
    return NS(id=f"c{i}", function=NS(name=name, arguments=args))


class FakeGroq:
    def __init__(self, script):
        self.script, self.calls = list(script), []
        self.chat = NS(completions=NS(create=self.create))

    def create(self, **kw):
        self.calls.append(kw)
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        return step


def make_agent(tmp_path, script):
    mem = LocalMemory()
    mem.path = tmp_path / "m.json"
    mem.docs = []
    mem.retain_incidents(PAST)
    agent = IncidentAgent(mem)
    agent.groq = FakeGroq(script)
    return agent


def test_tool_loop_then_json(tmp_path):
    agent = make_agent(tmp_path, [
        msg(tool_calls=[tc(1, "search_incident_memory", '{"query":"pgbouncer max_client_conn"}'),
                        tc(2, "reflect_on_history", '{"question":"pattern?"}')]),
        msg(content="```json\n" + json.dumps(PLAN) + "\n```"),
    ])
    r = agent.triage(ALERTS["ALERT-2207"])
    assert r["plan"]["matched_incidents"][0]["id"] == "INC-1042"
    assert any(m["document_id"] == "INC-1042" for m in r["memories"])
    tools = [t["tool"] for t in r["trace"]]
    assert tools == ["recall (automatic)", "search_incident_memory", "reflect_on_history"]
    # tool results were sent back to the model
    assert agent.groq.calls[1]["messages"][-1]["role"] == "tool"


def test_tool_use_failed_falls_back(tmp_path):
    agent = make_agent(tmp_path, [RuntimeError("tool_use_failed"), msg(content=json.dumps(PLAN))])
    r = agent.triage(ALERTS["ALERT-2207"])
    assert r["plan"]["likely_root_cause"] == "pool"
    assert any("Tool calling failed" in n for n in r["notes"])
    assert agent.groq.calls[-1]["response_format"] == {"type": "json_object"}
    assert "tools" not in agent.groq.calls[-1]


def test_malformed_args_and_unknown_tool(tmp_path):
    agent = make_agent(tmp_path, [
        msg(tool_calls=[tc(1, "search_incident_memory", "{not json"), tc(2, "drop_tables", "{}")]),
        msg(content="Here is my answer in prose"),  # not JSON -> JSON-mode retry
        msg(content=json.dumps(PLAN)),
    ])
    r = agent.triage(ALERTS["ALERT-2211"])
    errs = [t.get("error") for t in r["trace"] if t.get("error")]
    assert "malformed arguments" in errs and "unknown tool" in errs
    assert r["plan"]["summary"] == "s"


def test_no_memory_mode_has_no_history(tmp_path):
    agent = make_agent(tmp_path, [msg(content=json.dumps(PLAN))])
    r = agent.triage(ALERTS["ALERT-2207"], use_memory=False)
    assert r["memories"] == [] and r["plan"]["matched_incidents"] == [] and r["plan"]["who_to_page"] == []
    assert "Memories" not in agent.groq.calls[0]["messages"][1]["content"]


def test_offline_and_recall_quality(tmp_path):
    agent = make_agent(tmp_path, [])
    agent.groq = None
    expected = {"ALERT-2207": "INC-1042", "ALERT-2211": "INC-1058", "ALERT-2215": "INC-1049"}
    for aid, inc in expected.items():
        r = agent.triage(ALERTS[aid])
        ids = [m["document_id"] for m in r["memories"][:3]]
        assert ids[0] == inc, (aid, ids)


def test_resolve_is_recalled_next_time(tmp_path):
    agent = make_agent(tmp_path, [])
    agent.groq = None
    agent.resolve(ALERTS["ALERT-2224"], {"root_cause": "os-data-2 disk watermark", "fix": "Deleted old merchants_v3 index, shard reallocated",
                                          "minutes": 30, "responder": "Rahul", "agent_helpful": False})
    hits = agent.memory.recall("OpenSearch shard UNASSIGNED high disk watermark merchants")
    assert hits and hits[0].document_id == "ALERT-2224"
    assert "was NOT helpful" in hits[0].text


def test_incident_text_contains_key_fields():
    t = incident_to_text(PAST[0])
    for s in ("INC-1042", "Root cause", "What did NOT work", "Responders"):
        assert s in t


def test_ungrounded_people_and_ids_are_dropped(tmp_path):
    plan = dict(PLAN, who_to_page=["Priya Raman (SRE) - fixed INC-1042", "Alex Chen (Redis lead)", "payments-api owner"],
                matched_incidents=[{"id": "INC-1042", "why": "x"}, {"id": "INC-9999", "why": "made up"}],
                immediate_actions=["```bash", "1. Roll back DB_POOL_MAX: `kubectl set env x`", "```", "- check pgbouncer SHOW POOLS"])
    agent = make_agent(tmp_path, [msg(content=json.dumps(plan))])
    p = agent.triage(ALERTS["ALERT-2207"])["plan"]
    assert p["who_to_page"] == ["Priya Raman (SRE) - fixed INC-1042", "payments-api owner"]
    assert [m["id"] for m in p["matched_incidents"]] == ["INC-1042"]
    assert p["immediate_actions"] == ["Roll back DB_POOL_MAX: `kubectl set env x`", "check pgbouncer SHOW POOLS"]


def test_cross_service_match_is_set_aside(tmp_path):
    # Model claims the Postgres disk incident (ledger-db) matches an OpenSearch alert.
    plan = dict(PLAN, confidence="medium", matched_incidents=[{"id": "INC-1112", "why": "disk full"}],
                who_to_page=["Sneha Kulkarni (DBA) - fixed INC-1112"])
    agent = make_agent(tmp_path, [msg(content=json.dumps(plan))])
    agent.memory.recall = lambda q, **k: [m for m in LocalMemory.recall(agent.memory, "INC-1112 ledger-db disk WAL replication slot")]
    r = agent.triage(ALERTS["ALERT-2224"])
    p = r["plan"]
    assert p["matched_incidents"] == [] and p["confidence"] == "low"
    assert p["who_to_page"] == ["search-service owner on-call"]
    assert any("INC-1112" in n for n in r["notes"])


# ------------------------------------------------------------------ chat

Q = "How did we fix the payments-api connection pool exhaustion during the Diwali sale?"


def test_chat_cites_recalled_incidents(tmp_path):
    agent = make_agent(tmp_path, [msg(content="We raised the pool in INC-1067.")])
    r = agent.chat([{"role": "user", "content": Q}])
    assert r["sources"][0]["document_id"] == "INC-1067"
    assert r["cited"] == ["INC-1067"] and r["uncited_ids"] == []
    sent = agent.groq.calls[0]
    assert "tools" not in sent and "INC-1067" in sent["messages"][0]["content"]


def test_chat_follow_up_keeps_context(tmp_path):
    agent = make_agent(tmp_path, [msg(content="Restarting pods did not help (INC-1067).")])
    turns = [{"role": "user", "content": Q},
             {"role": "assistant", "content": "We raised the pool in INC-1067."},
             {"role": "user", "content": "And what didn't work?"}]
    r = agent.chat(turns)
    assert any(s["document_id"] == "INC-1067" for s in r["sources"])
    assert [m["content"] for m in agent.groq.calls[0]["messages"][1:]] == [t["content"] for t in turns]


def test_chat_flags_ids_memory_never_returned(tmp_path):
    agent = make_agent(tmp_path, [msg(content="See INC-1067 and INC-9999, then ALERT-2207.")])
    r = agent.chat([{"role": "user", "content": Q}])
    assert r["cited"] == ["INC-1067"] and r["uncited_ids"] == ["INC-9999", "ALERT-2207"]


def test_chat_offline_answers_from_memory(tmp_path):
    agent = make_agent(tmp_path, [])
    agent.groq = None
    r = agent.chat([{"role": "user", "content": Q}])
    assert "INC-1067" in r["answer"] and r["sources"]


def test_chat_with_empty_memory(tmp_path):
    agent = make_agent(tmp_path, [msg(content="Memory has nothing on this.")])
    agent.memory.docs = []
    r = agent.chat([{"role": "user", "content": Q}])
    assert r["sources"] == [] and r["cited"] == []
    assert "(no relevant memories found)" in agent.groq.calls[0]["messages"][0]["content"]


def test_chat_needs_a_question_last(tmp_path):
    with pytest.raises(ValueError):
        make_agent(tmp_path, []).chat([{"role": "assistant", "content": "hi"}])


def test_chat_reads_ids_the_model_writes_with_odd_hyphens(tmp_path):
    agent = make_agent(tmp_path, [msg(content="We raised the pool (INC‑1067) 【INC-1067 | experience】.")])
    r = agent.chat([{"role": "user", "content": Q}])
    assert r["cited"] == ["INC-1067"]
    assert "【" not in r["answer"] and "‑" not in r["answer"]


# ------------------------------------------------------------------ a team's first day, and destructive commands

from app.memory import HindsightMemory  # noqa: E402

MISSING = Exception("(404)\nReason: Not Found\nHTTP response body: {\"detail\":\"Bank 'minecraft-test' not found\"}")


def _missing_bank():
    def boom(**_):
        raise MISSING
    mem = HindsightMemory.__new__(HindsightMemory)
    mem.bank_id = "minecraft-test"
    mem.client = NS(recall=boom, reflect=boom, list_memories=boom)
    return mem


def test_a_bank_with_no_memories_yet_is_empty_not_broken():
    mem = _missing_bank()
    assert mem.recall("TPS dropped") == []
    assert mem.count() == 0
    assert "No team memory yet" in mem.reflect("what keeps breaking?")


SCOPED = "/kill @e[type=minecraft:item,x=-192,y=60,z=528,distance=..48]"
MC_ALERT = {"id": "ALERT-3006", "severity": "SEV2", "service": "mc-survival", "title": "TPS 8.9 near trading hall",
            "alert": "MSPT 128ms", "logs": "Can't keep up! spark top entities minecraft:item 6,240"}


def _mc_agent(tmp_path, answer):
    agent = make_agent(tmp_path, [answer])
    agent.memory.docs = []
    agent.memory.retain_note(
        f"Incident ALERT-3005 on service mc-survival: TPS dropped. Can't keep up! spark top entities minecraft:item 9,412. "
        f"How it was fixed: ran {SCOPED} to clear the item pile.",
        context="resolution", document_id="ALERT-3005", tags=["service:mc-survival"])
    return agent


def test_triage_flags_a_destructive_command_widened_from_memory(tmp_path):
    plan = {**PLAN, "matched_incidents": [{"id": "ALERT-3005", "why": "same"}],
            "immediate_actions": ["Clear items: `/kill @e[type=minecraft:item]`", f"Or exactly as before: `{SCOPED}`"]}
    r = _mc_agent(tmp_path, msg(content=json.dumps(plan))).triage(MC_ALERT)
    flagged = [n for n in r["notes"] if "/kill @e[type=minecraft:item]" in n]
    assert flagged and "scope" in flagged[0]
    assert not any(SCOPED in n for n in r["notes"])


def test_chat_flags_a_destructive_command_widened_from_memory(tmp_path):
    agent = _mc_agent(tmp_path, msg(content="Run `/kill @e[type=minecraft:item]` (ALERT-3005)."))
    r = agent.chat([{"role": "user", "content": "TPS dropped, can't keep up, minecraft item pile. How did we fix it?"}])
    assert "check its scope" in r["answer"].lower()


@pytest.mark.parametrize("cmd, recorded", [
    ("/kill @e", f"ran {SCOPED} to clear the item pile"),                      # filter dropped
    ("/kill @e[type=minecraft:item", f"ran {SCOPED} to clear"),                 # cut inside the filter
    ("DELETE FROM sessions", "ran DELETE FROM sessions WHERE expired = true"),  # condition dropped
    ("DELETE FROM sessions", "ran `DELETE FROM sessions where expired`"),
    ("rm -rf /var/data", "ran rm -rf /var/data/tmp and restarted"),            # parent directory
    ("kubectl delete pod", "ran kubectl delete pod checkout-web-1"),
])
def test_a_shortened_destructive_command_is_flagged(cmd, recorded):
    assert _widened_commands(f"Run `{cmd}`", recorded) == [cmd]


@pytest.mark.parametrize("recorded", [
    f"ran {SCOPED} to clear the item pile",
    f"How it was fixed: {SCOPED}",
    f"How it was fixed: {SCOPED}\nWhat did NOT work: N/A",
    f"ran {SCOPED}, then lowered the spawn cap",
    f"The fix was {SCOPED}.",
    f"ran `{SCOPED}` twice",
    f"ran `say clearing && {SCOPED}`",
])
def test_the_exact_recorded_command_is_not_flagged(recorded):
    assert _widened_commands(f"Run `{SCOPED}`", recorded) == []


def test_triage_flags_a_shortened_kill(tmp_path):
    plan = {**PLAN, "matched_incidents": [{"id": "ALERT-3005", "why": "same"}],
            "immediate_actions": ["Clear items: `/kill @e`"]}
    r = _mc_agent(tmp_path, msg(content=json.dumps(plan))).triage(MC_ALERT)
    assert any("`/kill @e`" in n and "scope" in n for n in r["notes"])


def test_groq_down_still_answers_from_memory(tmp_path):
    agent = make_agent(tmp_path, [RuntimeError("503"), RuntimeError("503")])
    r = agent.triage(ALERTS["ALERT-2207"])
    assert r["plan"]["matched_incidents"][0]["id"] == "INC-1042"
    assert r["plan"]["immediate_actions"]
    assert any("without the model" in n for n in r["notes"])


def test_json_mode_failure_still_answers_from_memory(tmp_path):
    agent = make_agent(tmp_path, [msg(content="prose"), msg(content="more prose")])
    r = agent.triage(ALERTS["ALERT-2207"])
    assert r["plan"]["matched_incidents"][0]["id"] == "INC-1042"


def test_groq_down_without_memory_gives_the_generic_plan(tmp_path):
    r = make_agent(tmp_path, [RuntimeError("503")]).triage(ALERTS["ALERT-2207"], use_memory=False)
    assert r["plan"]["immediate_actions"] and r["plan"]["matched_incidents"] == []
    assert r["memories"] == []
    assert any("without the model" in n for n in r["notes"])


def test_an_unreachable_groq_is_not_tried_twice(tmp_path):
    down = APIConnectionError(request=httpx.Request("POST", "https://api.groq.com"))
    agent = make_agent(tmp_path, [down])
    r = agent.triage(ALERTS["ALERT-2207"])
    assert len(agent.groq.calls) == 1
    assert r["plan"]["matched_incidents"][0]["id"] == "INC-1042"


def test_the_fallback_never_suggests_another_services_fix(tmp_path):
    agent = _mc_agent(tmp_path, RuntimeError("503"))
    agent.groq.script.append(RuntimeError("503"))
    r = agent.triage({**MC_ALERT, "service": "billing"})
    assert r["memories"], "the look-alike must be recalled for this test to mean anything"
    shown = r["plan"]["likely_root_cause"] + " ".join(r["plan"]["immediate_actions"])
    assert "/kill" not in shown and "ALERT-3005" not in shown
    assert r["plan"]["confidence"] == "low"
