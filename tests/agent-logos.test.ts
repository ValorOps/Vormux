import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_LOGOS, agentLogo } from "../src/agent-logos.ts";
import { KNOWN_AGENTS } from "../src/agents.ts";

test("every logo belongs to a known agent and is a drawable path", () => {
  const known = new Set(KNOWN_AGENTS.map((a) => a.id));
  for (const [id, logo] of Object.entries(AGENT_LOGOS)) {
    assert.ok(known.has(id), `${id} is not a known agent`);
    assert.match(logo.path, /^[Mm]/, `${id}'s path should start with a move`);
    assert.equal(logo.viewBox.split(" ").length, 4);
    assert.ok(logo.color === null || logo.color === "gradient" || /^#[0-9A-F]{6}$/i.test(logo.color));
  }
});

test("the agents asked about have their own logo; others fall back", () => {
  for (const id of ["claude", "codex", "agy", "gemini"]) assert.ok(agentLogo(id), id);
  assert.equal(agentLogo("aider"), undefined);
  assert.equal(agentLogo("x-custom-123"), undefined);
  assert.equal(agentLogo("toString"), undefined);
});
