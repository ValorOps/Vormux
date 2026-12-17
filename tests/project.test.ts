import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseJustfile,
  parseMakefile,
  parseMiseTasks,
  parseMiseToml,
  parsePackageScripts,
  projectTasks,
  shellQuote,
  toolsLine,
} from "../src/project.ts";

const names = (ts: { name: string }[]) => ts.map((t) => t.name);

test("mise's own task list", () => {
  const json = JSON.stringify([
    { name: "build", description: "Build the app", source: "/p/mise.toml", hide: false },
    { name: "hello", description: "Say hi", source: "/p/mise-tasks/hello" },
    { name: "test:unit", description: "", source: "/p/mise.toml" },
    { name: "fmt", description: "", source: "/Users/a/.config/mise/config.toml" },
  ]);
  const ts = parseMiseTasks(json, "/p");
  assert.deepEqual(names(ts), ["build", "hello", "test:unit", "fmt"]);
  assert.equal(ts[0].command, "mise run build");
  assert.equal(ts[0].description, "Build the app");
  assert.equal(ts[1].file, "mise-tasks/hello");
  assert.equal(ts[3].file, "global mise config");
  assert.deepEqual(parseMiseTasks("not json", "/p"), []);
  // Windows paths.
  assert.equal(parseMiseTasks(JSON.stringify([{ name: "b", source: "C:\\p\\mise.toml" }]), "C:\\p")[0].file, "mise.toml");
});

test("mise.toml read as text when mise can't list it", () => {
  const toml = `
[env]
NODE_ENV = "production"
[tools]
node = "24"

[tasks.build]
description = "Build the app" # trailing comment
run = "go build"

[tasks."test:unit"]
run = "go test ./..."

[tasks.clean-cache]
hide = true
run = "rm -rf .cache"

[tasks]
lint = "golangci-lint run"
`;
  const ts = parseMiseToml(toml);
  assert.deepEqual(names(ts), ["build", "test:unit", "lint"]);
  assert.equal(ts[0].description, "Build the app");
  assert.equal(ts[1].command, "mise run test:unit");
});

test("justfile recipes", () => {
  const just = `set shell := ["bash", "-c"]
alias b := build

# Build everything
build target="all":
    cargo build

@test:
    cargo test

_helper:
    echo hidden

[private]
secret:
    echo no

deploy: build test
    ./deploy.sh
`;
  const ts = parseJustfile(just);
  assert.deepEqual(names(ts), ["build", "test", "deploy"]);
  assert.equal(ts[0].description, "Build everything");
  assert.equal(ts[2].command, "just deploy");
});

test("Makefile targets a person would run", () => {
  const make = `CC := gcc
.PHONY: build test

# Build the binary
build: main.o
\tcc -o app main.o

test: build ## Run the tests
\t./app --test

%.o: %.c
\tcc -c $<

clean install:
\trm -f app
build: extra
`;
  const ts = parseMakefile(make);
  assert.deepEqual(names(ts), ["build", "test", "clean", "install"]);
  assert.equal(ts[0].description, "Build the binary");
  assert.equal(ts[1].description, "Run the tests");
  assert.equal(ts[0].command, "make build");
});

test("package.json scripts use the project's package manager", () => {
  const pkg = JSON.stringify({ scripts: { dev: "vite", "test:e2e": "node tests/e2e/run.cjs" } });
  const ts = parsePackageScripts(pkg, "pnpm");
  assert.deepEqual(names(ts), ["dev", "test:e2e"]);
  assert.equal(ts[0].command, "pnpm run dev");
  assert.equal(ts[0].description, "vite");
  assert.equal(parsePackageScripts(pkg, "rm -rf")[0].command, "npm run dev");
  assert.deepEqual(parsePackageScripts("{}"), []);
});

test("all of a project's tasks, mise first", () => {
  const ts = projectTasks({
    root: "/p",
    miseTasks: null,
    miseToml: "[tasks.build]\nrun = 'x'\n",
    makefile: "test:\n\tx\n",
    packageJson: JSON.stringify({ scripts: { dev: "vite" } }),
    packageRunner: "npm",
  });
  assert.deepEqual(
    ts.map((t) => t.command),
    ["mise run build", "make test", "npm run dev"],
  );
  assert.deepEqual(projectTasks({ root: "" }), []);
});

test("names are quoted only when the shell needs it", () => {
  assert.equal(shellQuote("test:unit"), "test:unit");
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("x;rm -rf ~"), "'x;rm -rf ~'");
  assert.equal(shellQuote("it's"), `'it'"'"'s'`);
});

test("tool versions for the title bar, without global ones", () => {
  const json = JSON.stringify({
    node: [{ version: "24.1.0", requested_version: "24", installed: true, source: { path: "/Users/a/p/mise.toml" } }],
    python: [{ version: "3.12.4", requested_version: "3.12", installed: false, source: { path: "/Users/a/p/mise.toml" } }],
    "aqua:cli/cli": [{ version: "2.60.1", installed: true, source: { path: "/Users/a/p/mise.toml" } }],
    jq: [{ version: "1.7.1", installed: true, source: { path: "/Users/a/.config/mise/config.toml" } }],
  });
  assert.equal(toolsLine(json, "/Users/a"), "node 24.1 · python 3.12? · cli 2.60");
  assert.equal(toolsLine("{}", "/Users/a"), "");
  assert.equal(toolsLine("oops", "/Users/a"), "");
});
