// Page logic that needs no browser: grouping sources, suggested questions, chat history, routing.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanStatement, groupSources } from "../../static/js/sources.js";
import { suggestQuestions, toApiMessages } from "../../static/js/chat.js";
import { parseRoute } from "../../static/js/util.js";

test("cleanStatement drops When/Where and lifts people", () =>
  assert.deepEqual(cleanStatement("Redis keys had no TTL. | When: 2026-08-19 | Where: auth-service | Involving: David Okafor (Identity)"),
    { text: "Redis keys had no TTL.", people: ["David Okafor (Identity)"] }));

test("cleanStatement of metadata only is empty", () =>
  assert.equal(cleanStatement("When: 2026-08-19 | Where: auth-service").text, ""));

test("groupSources: one card per incident, cited first, duplicates collapsed, patterns last", () => {
  const cards = groupSources([
    { text: "A fact about INC-1108.", type: "world", document_id: "INC-1108", occurred: "2026-11-29" },
    { text: "Redis keys had no TTL. | When: 2026-08-19", type: "world", document_id: "INC-1049", occurred: "2026-08-19" },
    { text: "Redis keys had no TTL.", type: "experience", document_id: "INC-1049", occurred: "2026-08-19" },
    { text: "Keys without TTL keep recurring.", type: "observation", document_id: null, occurred: null },
  ], ["INC-1049"]);
  assert.deepEqual(cards.map((c) => c.doc), ["INC-1049", "INC-1108", null]);
  assert.deepEqual(cards[0].statements, ["Redis keys had no TTL."]);
});

test("groupSources keeps six incident cards and three statements each", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ text: `Fact ${i}.`, type: "world", document_id: `INC-${1000 + i}`, occurred: null }));
  const five = ["One.", "Two.", "Three.", "Four.", "Five."].map((text) => ({ text, type: "world", document_id: "INC-1000", occurred: null }));
  const cards = groupSources([...five, ...many]);
  assert.equal(cards.length, 6);
  assert.deepEqual(cards[0].statements, ["One.", "Two.", "Three."]);
});

test("suggestQuestions builds from real history", () => assert.deepEqual(suggestQuestions([
    { id: "INC-1112", date: "2026-12-01", service: "ledger-db", time_to_resolve_min: 48 },
    { id: "INC-1083", date: "2026-09-10", service: "bank-gateway", time_to_resolve_min: 133 },
    { id: "INC-1053", date: "2026-07-01", service: "bank-gateway", time_to_resolve_min: 64 },
    { id: "INC-1042", date: "2026-05-01", service: "payments-api", time_to_resolve_min: 71 },
  ]).map((s) => s.label),
  ["What keeps breaking?", "How did we fix INC-1112?", "What didn’t work on bank-gateway?", "Who knows payments-api?"]));

test("suggestQuestions with no history offers only patterns", () =>
  assert.deepEqual(suggestQuestions([]).map((s) => s.kind), ["patterns"]));

test("toApiMessages drops failed turns and trims long answers", () => {
  const out = toApiMessages([
    { role: "user", content: "q1", failed: "Groq rate limit" },
    { role: "user", content: "What keeps breaking?" },
    { role: "assistant", content: "x".repeat(5000) },
    { role: "user", content: "And on payments-api?" },
  ]);
  assert.deepEqual(out.map((m) => m.content.length), [20, 2000, 20]);
});

test("toApiMessages keeps the last 12", () => {
  const out = toApiMessages(Array.from({ length: 15 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `t${i}` })));
  assert.equal(out.length, 12);
  assert.equal(out.at(-1).content, "t14");
});

test("parseRoute: chat by default, alerts by id, unknown ids fall back to chat", () => {
  const ids = ["ALERT-2207"];
  assert.deepEqual(parseRoute("", ids), { view: "chat" });
  assert.deepEqual(parseRoute("#chat", ids), { view: "chat" });
  assert.deepEqual(parseRoute("#ALERT-2207", ids), { view: "alert", id: "ALERT-2207" });
  assert.deepEqual(parseRoute("#ALERT-9999", ids), { view: "chat" });
});

test("toApiMessages skips empty turns", () =>
  assert.deepEqual(toApiMessages([{ role: "user", content: "q" }, { role: "assistant", content: "  " }, { role: "user", content: "q2" }])
    .map((m) => m.content), ["q", "q2"]));
