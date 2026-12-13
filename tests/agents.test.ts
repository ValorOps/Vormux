import { test } from "node:test";
import assert from "node:assert/strict";
import { KNOWN_AGENTS, agentById, agentKey, isAgentKey, listAgents, parsePrefs, programOf } from "../src/agents.ts";

test("lists only the agents found, in a fixed order, then your own", () => {
  const prefs = parsePrefs(JSON.stringify({ custom: [{ id: "x1", name: "Local Llama", command: "ollama run llama3" }], hidden: [] }));
  const list = listAgents(["hermes", "claude", "not-an-agent"], prefs);
  assert.deepEqual(list.map((a) => a.id), ["claude", "hermes", "x1"]);
  assert.equal(list[2].custom, true);
});

test("a fresh install with nothing found lists nothing", () => {
  assert.deepEqual(listAgents([], parsePrefs(null)), []);
});

test("hidden agents stay off the list", () => {
  const prefs = parsePrefs(JSON.stringify({ custom: [], hidden: ["codex"] }));
  assert.deepEqual(listAgents(["claude", "codex"], prefs).map((a) => a.id), ["claude"]);
});

test("damaged prefs are dropped, not thrown", () => {
  assert.deepEqual(parsePrefs("{nope"), { custom: [], hidden: [] });
  const p = parsePrefs(JSON.stringify({ custom: [{ id: "a", command: "  " }, { id: "b", command: "aider --model x" }, null], hidden: [3, "amp"] }));
  assert.deepEqual(p.custom.map((a) => [a.id, a.name]), [["b", "aider"]]);
  assert.deepEqual(p.hidden, ["amp"]);
});

test("keys and lookups", () => {
  assert.equal(agentKey("claude"), "agent:claude");
  assert.ok(isAgentKey("agent:claude"));
  assert.ok(!isAgentKey("local-2"));
  assert.equal(agentById("claude", parsePrefs(null))?.name, "Claude Code");
  assert.equal(agentById("missing", parsePrefs(null)), undefined);
});

test("the program a command starts", () => {
  assert.equal(programOf("aider --model sonnet"), "aider");
  assert.equal(programOf("ANTHROPIC_MODEL=x claude"), "claude");
  assert.equal(programOf("~/.local/bin/hermes"), "hermes");
});

test("known commands are plain names the backend accepts", () => {
  for (const a of KNOWN_AGENTS) assert.match(a.command, /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
  assert.equal(new Set(KNOWN_AGENTS.map((a) => a.id)).size, KNOWN_AGENTS.length);
});
