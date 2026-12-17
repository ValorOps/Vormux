import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_LOGOS, PROGRAM_LOGOS, agentLogo, programLogo } from "../src/agent-logos.ts";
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

test("every known agent but Crush has its own logo; others fall back", () => {
  // Crush has no standalone mark, only an animated wordmark.
  const missing = KNOWN_AGENTS.filter((a) => !agentLogo(a.id)).map((a) => a.id);
  assert.deepEqual(missing, ["crush"]);
  for (const id of ["hermes", "aider", "amp", "droid", "kiro-cli"]) assert.ok(agentLogo(id), id);
  assert.equal(agentLogo("x-custom-123"), undefined);
  assert.equal(agentLogo("toString"), undefined);
});

test("agents you add yourself by program get a mark too", () => {
  assert.equal(programLogo("goose")?.title, "Goose");
  assert.equal(programLogo("agent"), AGENT_LOGOS["cursor-agent"]);
  assert.equal(programLogo("ls"), undefined);
  assert.equal(programLogo("constructor"), undefined);
  for (const logo of Object.values(PROGRAM_LOGOS)) assert.match(logo.path, /^[Mm]/);
});
