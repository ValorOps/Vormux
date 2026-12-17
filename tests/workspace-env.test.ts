import { test } from "node:test";
import assert from "node:assert/strict";
import { parseEnv } from "../src/workspace-env.ts";

test("reads NAME=value lines, skipping blanks and comments", () => {
  const { vars, errors } = parseEnv(`
# my project
NODE_ENV=development
export AWS_PROFILE = staging
PATH=$HOME/proj/bin:$PATH
EMPTY=
`);
  assert.deepEqual(errors, []);
  assert.deepEqual(vars, [
    ["NODE_ENV", "development"],
    ["AWS_PROFILE", "staging"],
    ["PATH", "$HOME/proj/bin:$PATH"],
    ["EMPTY", ""],
  ]);
});

test("quotes: double keep spaces, single keep $ as written", () => {
  const { vars } = parseEnv(`GREETING="hello world"\nPRICE='$5 # not a comment'\nA=b # note`);
  assert.deepEqual(vars, [
    ["GREETING", "hello world"],
    ["PRICE", "$$5 # not a comment"],
    ["A", "b"],
  ]);
});

test("a value may contain =", () => {
  assert.deepEqual(parseEnv("OPTS=--a=1 --b=2").vars, [["OPTS", "--a=1 --b=2"]]);
});

test("mistakes are reported by line and left out", () => {
  const { vars, errors } = parseEnv("GOOD=1\njust words\n1BAD=x\nMY-VAR=y");
  assert.deepEqual(vars, [["GOOD", "1"]]);
  assert.equal(errors.length, 3);
  assert.match(errors[0], /^Line 2:/);
  assert.match(errors[1], /^Line 3:.*1BAD/);
  assert.match(errors[2], /^Line 4:.*MY-VAR/);
});
