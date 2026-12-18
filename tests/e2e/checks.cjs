// UI checks for tests/e2e/run.cjs. Each gets a fresh page with the app loaded.
const assert = require("node:assert/strict");

/** Type into the focused terminal (the main one if none has focus). */
async function type(page, text) {
  const inTerm = await page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
  if (!inTerm) await page.locator(".pane-view.focused .pane-main .term:not([hidden]) .xterm-helper-textarea").focus();
  await page.keyboard.type(text);
}
async function enter(page, cmd) {
  await type(page, cmd);
  await page.keyboard.press("Enter");
}
const entry = (page, id) => page.locator(`.host[data-id="${id}"]`);
/** Visible text of the visible terminal. */
const screen = (page) => page.locator(".term:not([hidden]) .xterm-rows").innerText();

module.exports = {
  async "the last terminal row is never cut off at the bottom"(page) {
    // The grid xterm draws must fit inside each terminal's padded area, at
    // any window size, in a single pane and in splits.
    const overflow = () =>
      page.$$eval(".term:not([hidden])", (terms) =>
        terms.map((t) => {
          const cs = getComputedStyle(t);
          const box = t.getBoundingClientRect();
          const grid = t.querySelector(".xterm-screen").getBoundingClientRect();
          return {
            bottom: grid.bottom - (box.bottom - parseFloat(cs.paddingBottom)),
            right: grid.right - (box.right - parseFloat(cs.paddingRight)),
          };
        }),
      );
    const sizes = [];
    for (let h = 600; h <= 660; h += 3) sizes.push(h);
    const sweep = async (label) => {
      for (const height of sizes) {
        await page.setViewportSize({ width: 1000, height });
        await page.waitForTimeout(60);
        for (const o of await overflow()) {
          assert.ok(o.bottom <= 0.5, `${label} at ${height}px tall: last row sticks out ${o.bottom.toFixed(1)}px`);
          assert.ok(o.right <= 0.5, `${label} at ${height}px tall: last column sticks out ${o.right.toFixed(1)}px`);
        }
      }
    };
    await sweep("single pane");
    await page.keyboard.press("Meta+Shift+KeyD");
    await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
    await sweep("split below");
  },
  async "local shell starts and runs a command"(page) {
    await enter(page, "echo hello");
    await page.waitForFunction(() => document.querySelector(".term:not([hidden]) .xterm-rows").innerText.includes("hello"));
  },

  async "background host glows and floats up when stuck"(page) {
    await entry(page, "h1").click();
    await page.waitForTimeout(100);
    await enter(page, "sleep 60");
    await page.waitForSelector('.host[data-id="h1"].beat-quiet', { timeout: 8000 });
    await entry(page, "local").click();
    await page.waitForSelector('.host[data-id="h1"].beat-stuck.needs-you', { timeout: 30000 });
    const order = await page.$$eval("#host-list .host", (els) => els.filter((e) => getComputedStyle(e).order === "-1").map((e) => e.dataset.id));
    assert.deepEqual(order, ["h1"]);
  },

  async "plus opens numbered local shells and reuses removed numbers"(page) {
    const plus = page.locator("#new-local");
    await plus.click();
    await entry(page, "local-2").waitFor();
    await plus.click();
    await entry(page, "local-3").waitFor();
    // Ending a session keeps the workspace listed, so its number stays taken.
    await entry(page, "local-2").hover();
    await entry(page, "local-2").locator(".host-close").click();
    await plus.click();
    await entry(page, "local-4").waitFor();
    // Removing it from the sidebar frees the number.
    await entry(page, "local-2").click({ button: "right" });
    await page.locator(".context-menu .menu-item", { hasText: "Remove from Sidebar" }).click();
    await entry(page, "local-2").waitFor({ state: "detached" });
    await plus.click();
    await entry(page, "local-2").waitFor();
  },

  async "find in scrollback counts and steps through matches"(page) {
    await enter(page, "seq 60");
    await page.waitForFunction(() => document.querySelector(".term:not([hidden]) .xterm-rows").innerText.includes("line 60"));
    await page.keyboard.press("Meta+f");
    await page.locator("#find-input").waitFor();
    await page.keyboard.type("line 4");
    // "line 4" and "line 40" to "line 49".
    await page.waitForFunction(() => /^\d+ of 11$/.test(document.getElementById("find-count").textContent));
    const first = await page.locator("#find-count").textContent();
    await page.keyboard.press("Enter");
    await page.waitForFunction((f) => document.getElementById("find-count").textContent !== f, first);
    await page.keyboard.type("x");
    await page.waitForFunction(() => document.getElementById("find-count").textContent === "No matches");
    await page.keyboard.press("Escape");
    await page.locator("#find-bar").waitFor({ state: "hidden" });
    // Keys go back to the terminal, not the shell getting a stray ⌘F.
    const focused = await page.evaluate(() => document.activeElement.classList.contains("xterm-helper-textarea"));
    assert.ok(focused);
  },

  async "keep awake cycles and follows running commands"(page) {
    const btn = page.locator("#awake-btn");
    const awake = () => page.evaluate(() => window.__mock.awake);
    await btn.click();
    assert.ok(await btn.evaluate((b) => b.classList.contains("awake-on")));
    assert.equal(await awake(), true);
    await btn.click();
    assert.ok(await btn.evaluate((b) => b.classList.contains("awake-running")));
    await page.waitForFunction(() => window.__mock.awake === false);
    await enter(page, "sleep 2");
    await page.waitForFunction(() => window.__mock.awake === true);
    await page.waitForFunction(() => window.__mock.awake === false, null, { timeout: 5000 });
    await btn.click();
    assert.ok(await btn.evaluate((b) => b.classList.contains("awake-off")));
    // Remembered across launches.
    assert.equal(await page.evaluate(() => localStorage.getItem("vormux.keepAwake")), "off");
  },

  async "host status tells ssh from an open port and shows connected"(page) {
    const badge = (id) => entry(page, id).locator(".badge");
    await page.waitForFunction(() => document.querySelector('.host[data-id="h1"] .badge').classList.contains("up"));
    assert.match(await badge("h1").getAttribute("title"), /SSH up in 2 ms: OpenSSH_9.6p1/);
    await page.click("#add-host");
    await page.fill("input[name=name]", "web");
    await page.fill("input[name=host]", "198.51.100.80");
    await page.click("#host-form button.primary");
    const id = await page.evaluate(() => window.__mock.hosts.find((h) => h.name === "web").id);
    await page.waitForFunction((id) => document.querySelector(`.host[data-id="${id}"] .badge`).classList.contains("open"), id);
    assert.match(await badge(id).getAttribute("title"), /open but isn't SSH.*HTTP\/1.1 400/);
    await entry(page, "h1").click();
    await page.waitForFunction(() => document.querySelector('.host[data-id="h1"] .badge').classList.contains("connected"));
    assert.match(await badge("h1").getAttribute("title"), /^Connected\. SSH up/);
    // Badges survive the list redrawing (here: opening another local shell).
    await entry(page, "local").hover();
    await page.locator("#new-local").click();
    await entry(page, "local-2").waitFor();
    assert.ok(await badge("h1").evaluate((b) => b.classList.contains("up") && b.classList.contains("connected")));
  },

  async "imports hosts from ssh config"(page) {
    await page.click("#import-hosts");
    await page.locator("#import-list li").first().waitFor();
    const rows = await page.locator("#import-list li").allInnerTexts();
    assert.equal(rows.length, 3);
    assert.ok(await page.locator("#import-list li", { hasText: "web-01" }).locator("input").isDisabled());
    await page.locator("#import-list li", { hasText: "nas" }).locator("input").check();
    assert.equal(await page.locator("#import-ok").textContent(), "Import 1");
    await page.click("#import-ok");
    await page.locator("#import-dialog").waitFor({ state: "hidden" });
    const nas = await page.evaluate(() => window.__mock.hosts.find((h) => h.name === "nas"));
    assert.equal(nas.host, "nas");
    assert.equal(nas.checkHost, "198.51.100.40");
    assert.equal(nas.user, "");
    await page.waitForFunction((id) => document.querySelector(`.host[data-id="${id}"] .badge`)?.classList.contains("up"), nas.id);
    assert.match(await entry(page, nas.id).locator(".badge").getAttribute("title"), /checked 198\.51\.100\.40/);
  },

  async "drawers open, run their own shell and close"(page) {
    await page.keyboard.press("Meta+b");
    await page.locator(".pane-view.focused .pane-drawer.bottom .term:not([hidden]) .xterm").waitFor();
    assert.ok(await page.evaluate(() => document.querySelector(".pane-view.focused .pane-body").classList.contains("with-bottom")));
    await enter(page, "echo in-drawer");
    await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-drawer.bottom .term:not([hidden]) .xterm-rows").innerText.includes("in-drawer"));
    const main = await page.locator(".pane-view.focused .pane-main .term:not([hidden]) .xterm-rows").innerText();
    assert.ok(!main.includes("in-drawer"));
    // From inside the drawer, ⌘B closes it and goes back to the main shell.
    await page.keyboard.press("Meta+b");
    await page.locator(".pane-view.focused .pane-drawer.bottom").waitFor({ state: "hidden" });
    await page.keyboard.press("Meta+Backslash");
    await page.locator(".pane-view.focused .pane-drawer.right .term:not([hidden]) .xterm").waitFor();
    // Reopening the bottom drawer finds the same shell, still running.
    await page.keyboard.press("Meta+b");
    await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-drawer.bottom .term:not([hidden]) .xterm-rows")?.innerText.includes("in-drawer"));
    // Each workspace has its own drawers.
    await entry(page, "h2").click();
    await page.locator(".pane-view.focused .pane-drawer.bottom").waitFor({ state: "hidden" });
  },

  async "a host's layout opens its drawers on connect"(page) {
    await entry(page, "h2").hover();
    await entry(page, "h2").locator(".host-edit").click();
    await page.click("#layout-section summary");
    await page.fill("input[name=bottomCommand]", "echo from-layout");
    await page.check("input[name=bottomOnHost]");
    await page.check("input[name=bottomOpen]");
    await page.click("#host-form button.primary");
    const layout = await page.evaluate(() => window.__mock.hosts.find((h) => h.id === "h2").layout);
    assert.deepEqual(layout, { bottom: { command: "echo from-layout", onHost: true, open: true }, right: null });
    await entry(page, "h2").click();
    await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-drawer.bottom .term:not([hidden]) .xterm-rows")?.innerText.includes("from-layout"));
    const targets = await page.evaluate(() => [...window.__mock.sessions.values()].map((s) => s.target?.host ?? "local"));
    assert.deepEqual(targets.filter((t) => t === "198.51.100.21").length, 2);
  },

  async "tool floats open with a hotkey and stay warm"(page) {
    await entry(page, "h1").click();
    await page.waitForTimeout(100);
    await page.keyboard.press("Meta+Alt+Digit2");
    await page.locator("#float").waitFor();
    assert.equal(await page.locator("#float-title").textContent(), "Disk usage");
    assert.equal(await page.locator("#float-where").textContent(), "on web-01");
    await page.waitForFunction(() => document.querySelector("#float-body .xterm-rows")?.innerText.includes("df -h"));
    const count = await page.evaluate(() => window.__mock.sessions.size);
    await page.keyboard.press("Meta+Alt+Digit2");
    await page.locator("#float").waitFor({ state: "hidden" });
    await page.keyboard.press("Meta+Alt+Digit2");
    await page.locator("#float").waitFor();
    assert.equal(await page.evaluate(() => window.__mock.sessions.size), count, "reused the warm session");
    await page.click("#float-close");
    // Add a local tool in the dialog and open it from there.
    await page.click("#tools-btn");
    await page.click("#tools-add");
    const row = page.locator("#tools-list li").last();
    await row.locator("input[name=name]").fill("Echo");
    await row.locator("input[name=command]").fill("echo tool-ran");
    await row.locator("select[name=onHost]").selectOption("local");
    assert.equal(await row.locator("select[name=key]").inputValue(), "3");
    await page.click("#tools-form button.primary");
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("vormux.tools")));
    assert.equal(saved.length, 3);
    await page.keyboard.press("Meta+Alt+Digit3");
    await page.waitForFunction(() => document.querySelector("#float-body .term:not([hidden]) .xterm-rows")?.innerText.includes("tool-ran"));
    assert.equal(await page.locator("#float-where").textContent(), "on this Mac");
  },

  async "scratch shell opens in the current folder and is thrown away"(page) {
    await enter(page, "cd /Users/alex/code/vormux");
    await page.waitForTimeout(100);
    await page.keyboard.press("Meta+j");
    await page.locator("#float.scratch").waitFor();
    assert.equal(await page.locator("#float-where").textContent(), "in ~/code/vormux");
    await page.waitForTimeout(100);
    await enter(page, "pwd");
    await page.waitForFunction(() => document.querySelector("#float-body .xterm-rows")?.innerText.includes("/Users/alex/code/vormux\n"));
    const inRepo = () => page.evaluate(() => [...window.__mock.sessions.values()].filter((s) => s.cwd.endsWith("vormux")).length);
    assert.equal(await inRepo(), 2);
    // Switching hosts leaves it open; ⌘J closes it and ends the shell.
    await entry(page, "h2").click();
    assert.ok(await page.locator("#float").isVisible());
    await page.keyboard.press("Meta+j");
    await page.locator("#float").waitFor({ state: "hidden" });
    assert.equal(await inRepo(), 1, "the scratch shell ended");
    // The next one is a fresh shell, from the footer button, in home (h2 is a host).
    await page.click("#scratch-btn");
    await page.locator("#float.scratch").waitFor();
    assert.equal(await page.locator("#float-where").textContent(), "in your home folder");
    await page.waitForFunction(() => !document.querySelector("#float-body .xterm-rows").innerText.includes("pwd"));
    // `exit` closes it too.
    await page.waitForTimeout(100);
    await enter(page, "exit");
    await page.locator("#float").waitFor({ state: "hidden" });
  },

  async "right-click opens hosts in split and floating panes"(page) {
    const menu = async (id, label) => {
      await entry(page, id).click({ button: "right" });
      await page.locator(".context-menu .menu-item", { hasText: label }).click();
    };
    await menu("h1", "Open in Split Right");
    await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
    assert.ok(await page.locator("#tiles > .split.row").isVisible());
    // The new pane has the focus, the host's name in its title bar, and its own session.
    assert.equal(await page.locator(".pane-view.focused .pane-name").textContent(), "web-01");
    await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-main .xterm-rows")?.innerText.includes("192.0.2.30 $"));
    // Both panes show their terminals at once.
    assert.equal(await page.locator("#tiles .pane-main .term:not([hidden])").count(), 2);
    await menu("h2", "Open in Split Down");
    await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 3);
    assert.ok(await page.locator(".split.column").isVisible());
    // Floating pane: separate, movable, on top.
    await menu("local", "Open in Floating Pane");
    await page.locator("#floating-panes .pane-view.floating.focused").waitFor();
    // Local shell left its tiled pane, which closed.
    assert.equal(await page.locator("#tiles .pane-view").count(), 2);
    const box = await page.locator(".pane-view.floating").boundingBox();
    await page.mouse.move(box.x + 60, box.y + 15);
    await page.mouse.down();
    await page.mouse.move(box.x + 160, box.y + 75, { steps: 4 });
    await page.mouse.up();
    const moved = await page.locator(".pane-view.floating").boundingBox();
    assert.ok(Math.abs(moved.x - box.x - 100) < 3 && Math.abs(moved.y - box.y - 60) < 3, JSON.stringify(moved));
    // Typing goes to the floating pane.
    await enter(page, "echo floating");
    await page.waitForFunction(() => document.querySelector(".pane-view.floating .xterm-rows").innerText.includes("floating\n"));
    // Sidebar click on a host already on screen focuses its pane.
    await entry(page, "h1").click();
    assert.equal(await page.locator(".pane-view.focused .pane-name").textContent(), "web-01");
    // Closing a pane keeps its session running in the background.
    await page.locator(".pane-view.focused .pane-head").hover();
    await page.locator(".pane-view.focused .pane-btn.close").click();
    assert.equal(await page.locator("#tiles .pane-view").count(), 1);
    assert.ok(await entry(page, "h1").evaluate((li) => li.classList.contains("open")));
    // The last tiled pane has no close button.
    assert.equal(await page.locator("#tiles .pane-btn.close").isVisible(), false);
  },

  async "cmd-d splits with a new local shell"(page) {
    await page.keyboard.press("Meta+d");
    await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
    await entry(page, "local-2").waitFor();
    assert.equal(await page.locator(".pane-view.focused .pane-name").textContent(), "zsh");
    await page.keyboard.press("Meta+Shift+d");
    await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 3);
    // Ending the session from the sidebar closes its pane.
    await entry(page, "local-3").hover();
    await entry(page, "local-3").locator(".host-close").click();
    await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
    // The divider resizes the split.
    const div = page.locator("#tiles > .split > .divider");
    const b = await div.boundingBox();
    const left0 = (await page.locator("#tiles > .split > .tile").first().boundingBox()).width;
    await page.mouse.move(b.x + 1, b.y + 100);
    await page.mouse.down();
    await page.mouse.move(b.x - 120, b.y + 100, { steps: 4 });
    await page.mouse.up();
    const left1 = (await page.locator("#tiles > .split > .tile").first().boundingBox()).width;
    assert.ok(left0 - left1 > 100, `${left0} -> ${left1}`);
  },
};
module.exports["workspaces are named after their folder, apart from remote hosts"] = async (page) => {
  // Local shells and saved hosts sit in separate sections.
  assert.equal(await page.locator('#workspace-list .host[data-id="local"]').count(), 1);
  assert.equal(await page.locator('#host-list .host[data-id="h1"]').count(), 1);
  assert.equal(await page.locator("#host-list .host[data-id^=local]").count(), 0);
  // Idle: the shell's name and folder, and the entry is named after the
  // folder ("Home" in the home folder).
  const title = page.locator(".pane-view.focused .pane-name");
  await page.waitForFunction(() => document.querySelector('.host[data-id="local"] .host-name').textContent === "Home");
  // ("Home" is also the name before the shell reports its folder, so wait for that.)
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-detail").textContent === "~");
  assert.equal(await entry(page, "local").locator(".host-addr").textContent(), "~");
  assert.equal(await title.textContent(), "zsh");
  await enter(page, "cd /Users/alex/code/vormux");
  await page.waitForFunction(() => document.querySelector('.host[data-id="local"] .host-name').textContent === "vormux");
  assert.equal(await entry(page, "local").locator(".host-addr").textContent(), "~/code/vormux");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-detail").textContent === "~/code/vormux");
  // Back home, it is "Home" again.
  await enter(page, "cd /Users/alex");
  await page.waitForFunction(() => document.querySelector('.host[data-id="local"] .host-name').textContent === "Home");
  assert.equal(await entry(page, "local").locator(".host-addr").textContent(), "~");
  await enter(page, "cd /Users/alex/code/vormux");
  await page.waitForFunction(() => document.querySelector('.host[data-id="local"] .host-name').textContent === "vormux");
  // Running: the command line.
  await enter(page, "sleep 5");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-name").textContent === "sleep 5");
};

module.exports["sidebar collapses and comes back"] = async (page) => {
  await page.keyboard.press("Control+Meta+s");
  await page.waitForFunction(() => document.body.classList.contains("sidebar-collapsed"));
  assert.equal(await page.locator("#sidebar").isVisible(), false);
  const ws = await page.locator("#workspace").boundingBox();
  assert.equal(ws.x, 0);
  // The top-left title bar clears the window buttons and the toggle.
  const pad = await page.locator(".pane-view.top-left .pane-head").evaluate((h) => getComputedStyle(h).paddingLeft);
  assert.equal(pad, "112px");
  await page.locator("#sidebar-toggle").click();
  await page.locator("#sidebar").waitFor();
  assert.ok(!(await page.evaluate(() => document.body.classList.contains("sidebar-collapsed"))));
};

module.exports["workspaces stay listed with their folder after the shell ends"] = async (page) => {
  await page.locator("#new-local").click();
  await entry(page, "local-2").waitFor();
  await page.waitForTimeout(100);
  await enter(page, "cd /Users/alex/code/vormux");
  await page.waitForFunction(() => document.querySelector('.host[data-id="local-2"] .host-name').textContent === "vormux");
  await entry(page, "local-2").hover();
  await entry(page, "local-2").locator(".host-close").click();
  await page.waitForFunction(() => !document.querySelector('.host[data-id="local-2"]').classList.contains("open"));
  assert.equal(await entry(page, "local-2").locator(".host-name").textContent(), "vormux");
  // Opening it again starts a shell in that folder.
  await entry(page, "local-2").click();
  await page.waitForFunction(() => [...window.__mock.sessions.values()].some((s) => s.alive && s.cwd === "/Users/alex/code/vormux"));
  // Remove from Sidebar drops it.
  await entry(page, "local-2").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Remove from Sidebar" }).click();
  await entry(page, "local-2").waitFor({ state: "detached" });
};

module.exports["a workspace's environment variables go to its new shells"] = async (page) => {
  const menuItem = (text) => page.locator(".context-menu .menu-item", { hasText: text });
  await entry(page, "local").click({ button: "right" });
  await menuItem("Environment Variables").click();
  const dialog = page.locator("#env-dialog");
  await dialog.waitFor();
  // The shell is running, so restarting it is offered.
  await page.locator("#env-restart").waitFor();
  await page.locator("#env-text").fill("NODE_ENV=development\nbad line\nPATH=~/proj/bin:$PATH");
  assert.match(await page.locator("#env-error").textContent(), /Line 2/);
  await page.locator("#env-text").fill("NODE_ENV=development\nPATH=~/proj/bin:$PATH");
  assert.equal(await page.locator("#env-error").isHidden(), true);
  await page.locator("#env-restart").click();
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => window.__mock.lastSpawn?.env?.length === 2);
  assert.deepEqual((await page.evaluate(() => window.__mock.lastSpawn)).env, [
    ["NODE_ENV", "development"],
    ["PATH", "~/proj/bin:$PATH"],
  ]);
  // The menu shows how many are set.
  await entry(page, "local").click({ button: "right" });
  await menuItem("Environment Variables (2)").waitFor();
  await page.keyboard.press("Escape");
  // Hosts don't get them.
  await entry(page, "h1").click();
  await page.waitForFunction(() => window.__mock.lastSpawn?.target);
  assert.equal((await page.evaluate(() => window.__mock.lastSpawn)).env, null);
};

module.exports["reopens the last layout after a restart"] = async (page) => {
  await enter(page, "cd /Users/alex/code/vormux");
  await page.waitForFunction(() => document.querySelector('.host[data-id="local"] .host-name').textContent === "vormux");
  await page.keyboard.press("Meta+b"); // bottom drawer on the local shell
  await page.locator(".pane-view.focused .pane-drawer.bottom:not([hidden])").waitFor();
  await page.keyboard.press("Meta+d"); // local-2 split right
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Open in Floating Pane" }).click();
  await page.locator("#floating-panes .pane-view.floating").waitFor();
  await page.keyboard.press("Meta+j"); // scratch: not brought back
  await page.locator("#float.scratch").waitFor();
  await page.waitForTimeout(600); // a tick saves the state
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2, null, { timeout: 8000 });
  await page.locator("#floating-panes .pane-view.floating").waitFor();
  assert.equal(await page.locator("#floating-panes .pane-view .pane-name").textContent(), "web-01");
  assert.ok(await page.locator("#tiles > .split.row").isVisible());
  await entry(page, "local-2").waitFor();
  // The local shell came back in its folder, with its drawer open.
  await page.waitForFunction(() => [...window.__mock.sessions.values()].some((s) => s.alive && s.cwd === "/Users/alex/code/vormux"));
  assert.equal(await page.locator("#tiles .pane-drawer.bottom:not([hidden])").count(), 1);
  assert.ok(await page.locator("#float").isHidden());
};

/** Open the Settings window (a popup in tests) from the gear or ⌘,. */
async function openSettings(page, how = "gear") {
  const popup = page.waitForEvent("popup");
  if (how === "key") await page.keyboard.press("Meta+Comma");
  else await page.locator("#settings-btn").click();
  const s = await popup;
  await s.locator(".settings-body .settings-group").first().waitFor();
  return s;
}
/** Wait until a CSS variable on the page's root has a value. */
async function cssVar(page, name, value) {
  await page.waitForFunction(([n, v]) => getComputedStyle(document.documentElement).getPropertyValue(n).trim() === v, [name, value]);
}
async function closeSettings(s) {
  const closed = s.waitForEvent("close");
  // Only keydown: the window is gone before a keyup could land.
  await s.keyboard.down("Escape");
  await closed;
}

module.exports["settings open in their own window and change the theme"] = async (page) => {
  const s = await openSettings(page);
  // The main window keeps no settings sheet of its own.
  assert.equal(await page.locator(".settings-root").count(), 0);
  // Dracula: the main window, its terminals and the Settings window pick up its colors.
  await s.locator('.theme-card[data-theme="dracula"]').click();
  await cssVar(page, "--bg", "#282a36");
  await cssVar(s, "--bg", "#282a36");
  await page.waitForFunction(() => window.__mock.windowTheme === "dark");
  // A light theme flips the window to light.
  await s.locator('.theme-card[data-theme="catppuccin-latte"]').click();
  await cssVar(page, "--bg", "#eff1f5");
  await page.waitForFunction(() => document.documentElement.classList.contains("light"));
  await page.waitForFunction(() => window.__mock.windowTheme === "light");
  // Follow macOS shows a light and a dark pick instead of the grid.
  await s.locator(".settings-row", { hasText: "Follow macOS" }).locator("input").check();
  assert.equal(await s.locator(".theme-grid").count(), 0);
  assert.equal(await s.locator(".settings-body select").count(), 3); // light, dark, accent
  // The gear again brings the same window forward instead of a second one.
  await page.locator("#settings-btn").click();
  await page.waitForTimeout(200);
  assert.equal(page.context().pages().length, 2);
  // Esc closes it. Kept after a restart.
  await closeSettings(s);
  await page.waitForTimeout(100);
  await page.reload();
  await page.waitForTimeout(300);
  const again = await openSettings(page, "key");
  assert.ok(await again.locator(".settings-row", { hasText: "Follow macOS" }).locator("input").isChecked());
};

module.exports["settings window follows changes and imports hosts in the main window"] = async (page) => {
  const s = await openSettings(page);
  await s.locator(".settings-tab", { hasText: "Remote Hosts" }).click();
  await s.locator(".settings-row", { hasText: "Import from ~/.ssh/config" }).locator("button").click();
  // The host list opens in the main window, which comes to the front.
  await page.locator("#import-dialog[open]").waitFor();
  await page.waitForFunction(() => window.__mock.focused >= 1);
  // A change saved by the main window (as another window would) shows up in Settings.
  await page.evaluate(() => {
    const st = JSON.parse(localStorage.getItem("vormux.settings") ?? "{}");
    new BroadcastChannel("vormux").postMessage({ from: "other", seq: 1, msg: { type: "settings", settings: { ...st, fontSize: 18 }, imported: [] } });
  });
  await s.locator(".settings-tab", { hasText: "Terminal" }).click();
  await s.waitForFunction(() => [...document.querySelectorAll(".settings-row")].find((r) => r.textContent.includes("Size")).querySelector("input").value === "18");
};

module.exports["terminal settings apply to open terminals"] = async (page) => {
  await page.waitForTimeout(200);
  const size = () => page.locator(".pane-view.focused .xterm-rows").evaluate((el) => getComputedStyle(el).fontSize);
  assert.equal(await size(), "13px");
  const s = await openSettings(page, "key");
  await s.locator(".settings-tab", { hasText: "Terminal" }).click();
  const input = s.locator(".settings-row", { hasText: "Size" }).locator("input");
  await input.fill("16");
  await input.press("Enter");
  await input.blur();
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".pane-view.focused .xterm-rows")).fontSize === "16px");
  // New terminals get it too.
  await closeSettings(s);
  await page.keyboard.press("Meta+d");
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".pane-view.focused .xterm-rows")).fontSize === "16px");
};

module.exports["imports a Ghostty theme file"] = async (page) => {
  const ghostty = [
    "# a test theme",
    "background = 101820",
    "foreground = f2aa4c",
    "cursor-color = f2aa4c",
    "selection-background = 2a3440",
    ...Array.from({ length: 16 }, (_, i) => `palette = ${i}=#${(0x202020 + i * 0x0a0a0a).toString(16)}`),
  ].join("\n");
  const s = await openSettings(page, "key");
  const chooser = s.waitForEvent("filechooser");
  await s.locator(".settings-row", { hasText: "Import a theme" }).locator("button").click();
  await (await chooser).setFiles({ name: "Harbor.conf", mimeType: "text/plain", buffer: Buffer.from(ghostty) });
  await s.locator(".theme-card.active", { hasText: "Harbor" }).waitFor();
  await cssVar(page, "--bg", "#101820");
};

module.exports["reopen and new-shell folder settings"] = async (page) => {
  const s = await openSettings(page, "key");
  await s.locator(".settings-tab", { hasText: "Workspaces" }).click();
  await s.locator(".settings-row", { hasText: "New shells start in" }).locator("select").selectOption("current");
  await s.locator(".settings-row", { hasText: "Reopen where you left off" }).locator("input").uncheck();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("vormux.settings")).reopenLast === false);
  await closeSettings(s);
  await enter(page, "cd /Users/alex/code/vormux");
  await page.waitForFunction(() => document.querySelector('.host[data-id="local"] .host-name').textContent === "vormux");
  await page.keyboard.press("Meta+d");
  await entry(page, "local-2").waitFor();
  await page.waitForFunction(() => [...window.__mock.sessions.values()].filter((s) => s.alive && s.cwd === "/Users/alex/code/vormux").length === 2);
  await page.waitForTimeout(600);
  await page.reload();
  await page.waitForTimeout(800);
  assert.equal(await page.locator("#tiles .pane-view").count(), 1);
};

module.exports["finder and get info from the pane title bar"] = async (page) => {
  await enter(page, "cd /Users/alex/code/vormux");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-detail").textContent === "~/code/vormux");
  const head = page.locator(".pane-view.focused .pane-head");
  await head.hover();
  await head.locator(".pane-btn.finder").click();
  await page.waitForFunction(() => window.__mock.revealed === "/Users/alex/code/vormux");
  await head.locator(".pane-btn.info").click();
  await page.waitForFunction(() => window.__mock.infoFor === "/Users/alex/code/vormux");
  // The sidebar's right-click menu has them too.
  await entry(page, "local").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Show in Finder" }).waitFor();
  await page.keyboard.press("Escape");
  // A host pane: no Finder; Get Info shows the host.
  await entry(page, "h1").click();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused").classList.contains("remote"));
  await head.hover();
  assert.equal(await head.locator(".pane-btn.finder").isVisible(), false);
  await head.locator(".pane-btn.info").click();
  const card = page.locator(".info-card");
  await card.waitFor();
  assert.match(await card.innerText(), /Address\s+192\.0\.2\.30/);
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "detached" });
};

module.exports["open in vs code from the pane title bar"] = async (page) => {
  await enter(page, "cd /Users/alex/code/vormux");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-detail").textContent === "~/code/vormux");
  const head = page.locator(".pane-view.focused .pane-head");
  await head.hover();
  await head.locator(".pane-btn.vscode").click();
  await page.waitForFunction(() => window.__mock.vscodeOpened === "/Users/alex/code/vormux");
  // The sidebar's right-click menu and ⌘K have it too.
  await entry(page, "local").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Open in VS Code" }).waitFor();
  await page.keyboard.press("Escape");
  // Not on a host pane: the folder is on the host.
  await entry(page, "h1").click();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused").classList.contains("remote"));
  await head.hover();
  assert.equal(await head.locator(".pane-btn.vscode").isVisible(), false);
  // Uninstalled since startup: a message, and the button goes away.
  await entry(page, "local").click();
  await page.evaluate(() => (window.__mock.noVSCode = true));
  let message = "";
  page.once("dialog", (d) => ((message = d.message()), d.accept()));
  await head.hover();
  await head.locator(".pane-btn.vscode").click();
  await page.waitForFunction(() => !document.body.classList.contains("has-vscode"));
  assert.match(message, /VS Code isn't installed on this Mac/);
  assert.equal(await head.locator(".pane-btn.vscode").isVisible(), false);
};

module.exports["design themes bring their own accent"] = async (page) => {
  const s = await openSettings(page, "key");
  for (const [id, accent, bg] of [
    ["midnight", "#57c1ff", "#07080a"],
    ["ember", "#e8a065", "#2b2622"],
    ["indigo", "#5e6ad2", "#010102"],
    ["void", "#00d992", "#101010"],
    ["paper", "#007aff", "#fdfcfc"],
  ]) {
    await s.locator(`.theme-card[data-theme="${id}"]`).click();
    await cssVar(page, "--accent", accent);
    await cssVar(page, "--bg", bg);
  }
  // A macOS accent still overrides it.
  await s.locator(".settings-row", { hasText: "Accent color" }).locator("select").selectOption("pink");
  await cssVar(page, "--accent", "#ff2d55"); // Paper Mono is light
};

module.exports["sticky notes pin to hosts and workspaces"] = async (page) => {
  // Add one from the right-click menu.
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Add Note…" }).click();
  const area = page.locator(".note-card .note-text");
  await area.fill("UPS on circuit B\nDon't reboot before 6 PM");
  await page.keyboard.press("Escape");
  await page.locator(".note-card").waitFor({ state: "detached" });
  // The sidebar shows its first line; the rest is in the tooltip.
  const note = entry(page, "h1").locator(".host-note");
  assert.equal(await note.locator(".host-note-text").textContent(), "UPS on circuit B");
  assert.match(await note.getAttribute("title"), /6 PM/);
  // The pane's title bar shows it once the host is open.
  await entry(page, "h1").click();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-note-text").textContent === "UPS on circuit B");
  // Typing in a note never triggers shortcuts or reaches the shell.
  await page.locator(".pane-view.focused .pane-note").click();
  await area.press("Meta+d");
  assert.equal(await page.locator("#tiles .pane-view").count(), 1);
  await page.keyboard.press("Escape");
  // Kept after a restart, on a workspace too.
  await entry(page, "local").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Add Note…" }).click();
  await area.fill("staging checkout");
  await page.mouse.click(600, 400);
  await page.locator(".note-card").waitFor({ state: "detached" });
  await page.reload();
  await page.waitForSelector(".term:not([hidden]) .xterm");
  assert.equal(await entry(page, "local").locator(".host-note-text").textContent(), "staging checkout");
  await page.waitForSelector('.host[data-id="h1"] .host-note:not([hidden])');
  // Delete Note removes it.
  await entry(page, "h1").locator(".host-note").click();
  await page.locator(".note-card .note-delete").click();
  await page.waitForFunction(() => document.querySelector('.host[data-id="h1"] .host-note').hidden);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("vormux.notes")).h1), undefined);
};

module.exports["command palette jumps to hosts, themes and actions"] = async (page) => {
  await page.waitForTimeout(200);
  await page.keyboard.press("Meta+k");
  const input = page.locator(".palette-input");
  await input.waitFor();
  // A host by a few letters.
  await page.keyboard.type("db1");
  assert.equal(await page.locator(".palette-item.active .palette-title").textContent(), "db-01");
  await page.keyboard.press("Enter");
  await page.locator("#palette").waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-name").textContent === "db-01");
  // A theme.
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("dracula");
  await page.keyboard.press("Enter");
  await cssVar(page, "--bg", "#282a36");
  // An action, picked with the arrow keys; its shortcut is shown.
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("split");
  const titles = await page.locator(".palette-item .palette-title").allTextContents();
  assert.ok(titles.length >= 2 && titles.every((t) => /split|pane/i.test(t)), titles.join(" | "));
  assert.equal(await page.locator(".palette-item", { hasText: "split below" }).locator("kbd").textContent(), "⇧⌘D");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  // Esc closes it and the terminal has the keyboard again; other shortcuts are off while it's open.
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("zzzz-nothing");
  await page.locator(".palette-empty").waitFor();
  await page.keyboard.press("Meta+d");
  assert.equal(await page.locator("#tiles .pane-view").count(), 2);
  await page.keyboard.press("Escape");
  await page.locator("#palette").waitFor({ state: "hidden" });
  await page.keyboard.type("echo back");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows").innerText.includes("back"));
  // ⌘K again closes it.
  await page.keyboard.press("Meta+k");
  await input.waitFor();
  await page.keyboard.press("Meta+k");
  await page.locator("#palette").waitFor({ state: "hidden" });
};

module.exports["project tasks run from the palette, after a trust prompt"] = async (page) => {
  // Outside a project, the palette has no tasks.
  await page.waitForTimeout(200);
  await page.keyboard.press("Meta+k");
  await page.keyboard.type("build");
  await page.waitForTimeout(100);
  assert.equal(await page.locator(".palette-item .palette-group", { hasText: "Task" }).count(), 0);
  await page.keyboard.press("Escape");
  await enter(page, "cd /Users/alex/app");
  // mise's tools for the folder are on the title bar; global ones aren't.
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-detail").textContent === "~/app · node 24.1");
  const panes = () => page.locator("#tiles .pane-view").count();
  const pick = async (query) => {
    await page.keyboard.press("Meta+k");
    await page.keyboard.type(query);
    await page.waitForFunction((q) => document.querySelector(".palette-item.active .palette-title")?.textContent === q, query);
    assert.equal(await page.locator(".palette-item.active .palette-group").textContent(), "Task");
    await page.keyboard.press("Enter");
  };
  // The first task from a folder asks; Cancel runs nothing.
  await pick("lint");
  const dialog = page.locator("#trust-dialog");
  await dialog.waitFor();
  assert.equal(await page.locator("#trust-command").textContent(), "make lint");
  assert.equal(await page.locator("#trust-where").textContent(), "From Makefile in ~/app");
  await page.locator("#trust-cancel").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await panes(), 1);
  // Esc cancels too.
  await pick("lint");
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await panes(), 1);
  // Trusting the folder runs it in a new pane split off this one.
  await pick("build");
  await dialog.waitFor();
  assert.equal(await page.locator("#trust-command").textContent(), "mise run build");
  await page.locator("#trust-always").click();
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows").innerText.includes("mise run build"));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("vormux.trustedTaskFolders"))), ["/Users/alex/app"]);
  // After that, the folder's tasks run without asking.
  await pick("lint");
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 3);
  assert.ok(await dialog.isHidden());
};

module.exports["shortcuts can be remapped in settings"] = async (page) => {
  const s = await openSettings(page, "key");
  await s.locator(".settings-tab", { hasText: "Shortcuts" }).click();
  const key = (id) => s.locator(`.shortcut-key[data-action="${id}"]`);
  assert.equal(await key("scratch").textContent(), "⌘J");
  // One that's taken is refused, with the reason.
  await key("scratch").click();
  assert.equal(await key("scratch").textContent(), "Press keys…");
  await s.keyboard.press("Meta+d");
  await s.locator(".settings-row.has-error", { hasText: "Already used" }).waitFor();
  assert.equal(await key("scratch").textContent(), "⌘J");
  // A plain letter is refused too.
  await key("scratch").click();
  await s.keyboard.press("j");
  await s.locator(".settings-row.has-error", { hasText: "Include ⌘ or ⌃" }).waitFor();
  // Esc cancels recording without closing the window.
  await key("scratch").click();
  await s.keyboard.press("Escape");
  assert.equal(await key("scratch").textContent(), "⌘J");
  // A free one is taken, and the main window follows.
  await key("scratch").click();
  await s.keyboard.press("Meta+Shift+j");
  await s.waitForFunction(() => document.querySelector('.shortcut-key[data-action="scratch"]').textContent === "⇧⌘J");
  await page.waitForFunction(() => document.getElementById("scratch-btn").title.includes("⇧⌘J"));
  await page.bringToFront();
  await page.keyboard.press("Meta+j");
  await page.waitForTimeout(150);
  assert.ok(await page.locator("#float").isHidden());
  await page.keyboard.press("Meta+Shift+j");
  await page.locator("#float:not([hidden])").waitFor();
  await page.keyboard.press("Meta+Shift+j");
  await page.locator("#float").waitFor({ state: "hidden" });
  // Delete removes a shortcut; Reset brings the default back.
  await key("find").click();
  await s.keyboard.press("Backspace");
  await s.waitForFunction(() => document.querySelector('.shortcut-key[data-action="find"]').textContent === "None");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("vormux.settings")).keys.find === "");
  await page.keyboard.press("Meta+f");
  await page.waitForTimeout(150);
  assert.ok(await page.locator("#find-bar").isHidden());
  await s.locator(".settings-row", { hasText: "Find in scrollback" }).locator(".settings-button").click();
  await s.waitForFunction(() => document.querySelector('.shortcut-key[data-action="find"]').textContent === "⌘F");
  // Kept after a restart; Reset All clears them.
  await page.reload();
  await page.waitForSelector(".term:not([hidden]) .xterm");
  await page.waitForTimeout(200);
  await page.keyboard.press("Meta+Shift+j");
  await page.locator("#float:not([hidden])").waitFor();
  await page.keyboard.press("Meta+Shift+j");
  await s.locator(".settings-row", { hasText: "Reset all shortcuts" }).locator("button").click();
  await page.waitForFunction(() => document.getElementById("scratch-btn").title.includes("(⌘J)"));
};

module.exports["kept sessions are picked up after a restart"] = async (page) => {
  // "tmux is installed": sessions are kept by the backend across restarts.
  await page.evaluate(() => localStorage.setItem("mock.tmux", "1"));
  await page.reload();
  await page.waitForSelector(".term:not([hidden]) .xterm");
  await entry(page, "h1").click();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows").innerText.includes("Welcome to 192.0.2.30"));
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("mock.kept")).sort()), ["h1", "local"]);
  // Quit and reopen: the host's session is picked up, not started again.
  await page.waitForTimeout(600);
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows")?.innerText.includes("kept-scrollback"));
  assert.ok(!(await screen(page)).includes("Welcome to"));
  // Settings says so, and can turn it off.
  const s = await openSettings(page, "key");
  await s.locator(".settings-tab", { hasText: "Workspaces" }).click();
  await s.locator(".kept-state", { hasText: "tmux 3.5a" }).waitFor();
  await s.locator(".settings-row", { hasText: "2 sessions running now" }).waitFor();
  await closeSettings(s);
  // End Session ends it for good.
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "End Session" }).click();
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem("mock.kept")).includes("h1"));
};

module.exports["scrollback comes back after a restart"] = async (page) => {
  await enter(page, "echo remember-me");
  await page.waitForFunction(() => document.querySelector(".term:not([hidden]) .xterm-rows").innerText.includes("remember-me"));
  await page.waitForTimeout(500); // the layout is restored and saving is on
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.waitForFunction(() => window.__mock.scrollbackSaves >= 1);
  await page.reload();
  await page.waitForFunction(() => {
    const t = document.querySelector(".term:not([hidden]) .xterm-rows")?.innerText ?? "";
    return t.includes("remember-me") && t.includes("[restored]");
  });
  // Ending the session forgets it.
  await entry(page, "local").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "End Session" }).click();
  await page.waitForFunction(() => !("local" in JSON.parse(localStorage.getItem("mock.scrollback"))));
};

module.exports.helpers = { type, enter, entry, screen };

module.exports["rack view shows every session as a live tile"] = async (page) => {
  // Two panes side by side: the local shell and a host.
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Open in Split Right" }).click();
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await page.waitForTimeout(600); // the layout is saved

  // ⇧⌘R: both sessions become tiles holding their real terminals.
  await page.keyboard.press("Shift+Meta+r");
  await page.locator("#rack:not([hidden])").waitFor();
  const tile = (id) => page.locator(`.rack-tile[data-key="${id}"]`);
  await tile("local").waitFor();
  await tile("h1").waitFor();
  assert.equal(await page.locator(".rack-tile").count(), 2);
  assert.equal(await tile("h1").locator(".pane-name").textContent(), "web-01");
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="h1"] .xterm-rows').innerText.includes("Welcome to 192.0.2.30"));

  // Typing in a tile reaches that session, and the tile glows with its heartbeat.
  await tile("local").locator(".rack-body").click();
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="local"]').classList.contains("focused"));
  await page.keyboard.type("echo on-the-rack");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="local"] .xterm-rows').innerText.includes("on-the-rack\n"));
  await page.waitForFunction(() => /beat-(idle|active|busy)/.test(document.querySelector('.rack-tile[data-key="local"]').className));
  assert.ok(await entry(page, "local").evaluate((el) => el.classList.contains("active")));

  // A host picked in the sidebar joins the board as a third tile.
  await entry(page, "h2").click();
  await tile("h2").waitFor();
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="h2"]').classList.contains("focused"));

  // Zoom out with the button, and fit.
  const pct = async () => parseInt(await page.locator(".rack-btn.zoom").textContent(), 10);
  await page.locator(".rack-btn.zoom").click();
  assert.equal(await pct(), 100);
  await page.locator(".rack-btn.out").click();
  assert.equal(await pct(), 80);
  await page.locator(".rack-btn.fit").click();
  const boxes = await page.evaluate(() => {
    const r = document.getElementById("rack").getBoundingClientRect();
    return [...document.querySelectorAll(".rack-tile")].map((t) => {
      const b = t.getBoundingClientRect();
      return b.left >= r.left && b.top >= r.top && b.right <= r.right && b.bottom <= r.bottom;
    });
  });
  assert.deepEqual(boxes, [true, true, true]);

  // Drag a tile by its title; the place is remembered.
  const before = await tile("h1").evaluate((el) => [el.style.left, el.style.top]);
  const head = await tile("h1").locator(".rack-head").boundingBox();
  await page.mouse.move(head.x + 40, head.y + 10);
  await page.mouse.down();
  await page.mouse.move(head.x + 40, head.y + 260, { steps: 4 });
  await page.mouse.up();
  const after = await tile("h1").evaluate((el) => [el.style.left, el.style.top]);
  assert.equal(after[0], before[0]);
  assert.notEqual(after[1], before[1]);
  assert.equal(parseInt(after[1], 10) % 20, 0); // snapped to the grid

  // A reload comes back to the rack with the tile where it was put.
  await page.waitForTimeout(600);
  await page.reload();
  await page.locator("#rack:not([hidden])").waitFor({ timeout: 8000 });
  await tile("h1").waitFor();
  assert.deepEqual(await tile("h1").evaluate((el) => [el.style.left, el.style.top]), after);
  await tile("h2").waitFor(); // opened on the rack, still running in the background

  // Double-click a tile's title: back to the panes, showing that session.
  await tile("h2").locator(".rack-head").dblclick();
  await page.locator("#rack").waitFor({ state: "hidden" });
  assert.equal(await page.locator(".rack-tile").count(), 0);
  assert.equal(await page.locator(".pane-view.focused .pane-name").textContent(), "db-01");
  // The split is as it was, with real terminals back in the panes.
  assert.equal(await page.locator("#tiles .pane-view").count(), 2);
  assert.equal(await page.locator("#tiles .pane-view .pane-main .term:not([hidden]) .xterm").count(), 2);
};

module.exports["a note's color can be changed"] = async (page) => {
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Add Note…" }).click();
  await page.locator(".note-card .note-text").fill("Backup window 2 AM");
  // Yellow to start with; pick blue.
  assert.equal(await page.locator('.note-swatch[aria-checked="true"]').getAttribute("title"), "Yellow");
  await page.locator('.note-swatch[title="Blue"]').click();
  assert.equal(await page.locator('.note-swatch[aria-checked="true"]').getAttribute("title"), "Blue");
  const ink = (sel) => page.locator(sel).evaluate((el) => getComputedStyle(el).color);
  const note = '.host[data-id="h1"] .host-note';
  const blue = await ink(note);
  assert.equal(await page.locator(note).evaluate((el) => el.style.getPropertyValue("--note-base")), "#5aa9f5");
  // Any other color, from the picker.
  await page.locator(".note-custom").evaluate((el) => {
    el.value = "#00ffaa";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await page.locator('.note-swatch[aria-checked="true"]').count(), 0);
  assert.notEqual(await ink(note), blue);
  await page.keyboard.press("Escape");
  // The pane's title bar uses it, and it is kept after a restart.
  await entry(page, "h1").click();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .pane-note").style.getPropertyValue("--note-base") === "#00ffaa");
  await page.reload();
  await page.waitForSelector('.host[data-id="h1"] .host-note:not([hidden])');
  assert.equal(await page.locator(note).evaluate((el) => el.style.getPropertyValue("--note-base")), "#00ffaa");
  // Another host's note stays yellow, and deleting the note forgets its color.
  await entry(page, "h1").locator(".host-note").click();
  await page.locator(".note-card .note-delete").click();
  await page.waitForFunction(() => document.querySelector('.host[data-id="h1"] .host-note').hidden);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("vormux.noteColors")).h1), undefined);
};

module.exports["data saved under the old racktty names is carried over"] = async (page) => {
  // Save a note with a color, as any version would.
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Add Note…" }).click();
  await page.locator(".note-card .note-text").fill("Backup window 2 AM");
  await page.locator('.note-swatch[title="Blue"]').click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("vormux.noteColors") ?? "{}").h1);
  // Put everything back under the names an older install used.
  const before = await page.evaluate(() => {
    const st = JSON.parse(localStorage.getItem("vormux.settings") ?? "{}");
    localStorage.setItem("vormux.settings", JSON.stringify({ ...st, fontSize: 17 }));
    const moved = {};
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith("vormux.")) continue;
      moved[key] = localStorage.getItem(key);
      localStorage.setItem(key.replace("vormux.", "racktty."), moved[key]);
      localStorage.removeItem(key);
    }
    return moved;
  });
  for (const key of ["vormux.settings", "vormux.notes", "vormux.noteColors"]) assert.ok(before[key], `${key} was saved`);
  await page.reload();
  await page.waitForSelector('.host[data-id="h1"] .host-note:not([hidden])');
  const after = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])));
  assert.deepEqual(Object.keys(after).filter((k) => k.startsWith("racktty.")), []);
  for (const key of ["vormux.notes", "vormux.noteColors"]) assert.equal(after[key], before[key]);
  assert.equal(JSON.parse(after["vormux.settings"]).fontSize, 17);
  for (const key of Object.keys(before)) assert.ok(key in after, `${key} carried over`);
  assert.equal(await page.locator('.host[data-id="h1"] .host-note').evaluate((el) => el.style.getPropertyValue("--note-base")), "#5aa9f5");
};

module.exports["sidebar sections collapse and stay collapsed after a restart"] = async (page) => {
  const hosts = page.locator('.sidebar-section[data-section="hosts"]');
  await entry(page, "h1").waitFor();
  await hosts.locator(".section-toggle").click();
  assert.equal(await entry(page, "h1").isVisible(), false);
  assert.equal(await hosts.locator(".section-toggle").getAttribute("aria-expanded"), "false");
  assert.match(await hosts.locator(".section-count").innerText(), /^\(\d+\)$/);
  await page.reload();
  await page.waitForSelector(".term:not([hidden]) .xterm");
  await page.waitForTimeout(200);
  assert.equal(await entry(page, "h1").isVisible(), false, "still collapsed after a restart");
  await hosts.locator(".section-toggle").click();
  await entry(page, "h1").waitFor();
  assert.equal(await hosts.locator(".section-count").innerText(), "");
};

module.exports["a fresh install shows no agents, only a short hint"] = async (page) => {
  const list = page.locator("#agent-list");
  await list.locator(".sidebar-empty").waitFor();
  assert.match(await list.innerText(), /No AI agents found/);
  assert.equal(await list.locator(".host").count(), 0);
};

module.exports["agents found on this computer open in their own session"] = async (page) => {
  await page.evaluate(() => localStorage.setItem("mock.agents", JSON.stringify(["hermes", "claude"])));
  await page.reload();
  await page.waitForSelector(".term:not([hidden]) .xterm");
  await entry(page, "agent:claude").waitFor();
  // Known agents are listed in a fixed order, whatever order they're found in.
  assert.deepEqual(await page.locator("#agent-list .host-name").allInnerTexts(), ["Claude Code", "Hermes Agent"]);
  // Opened from a project folder, the agent starts there.
  await enter(page, "cd /Users/alex/code/app");
  await page.waitForTimeout(150);
  await entry(page, "agent:claude").click();
  await page.waitForFunction(() => document.querySelector(".term:not([hidden]) .xterm-rows")?.textContent.includes("claude is ready"));
  assert.match(await screen(page), /exec claude/);
  assert.match(await page.locator(".pane-view.focused .pane-name").innerText(), /Claude Code/);
  await page.waitForFunction(() => document.querySelector('.host[data-id="agent:claude"]')?.classList.contains("open"));
  await page.waitForFunction(() => document.querySelector('.host[data-id="agent:claude"] .host-addr')?.textContent === "~/code/app");
  // Quitting the agent ends its session.
  await page.keyboard.press("Control+c");
  await page.waitForFunction(() => !document.querySelector('.host[data-id="agent:claude"]')?.classList.contains("open") || document.querySelector(".term:not([hidden]) .xterm-rows")?.textContent.includes("process exited"));
  // Hide one: it leaves the list, and the + dialog can bring it back.
  await entry(page, "agent:hermes").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Hide from Sidebar" }).click();
  assert.equal(await entry(page, "agent:hermes").count(), 0);
  await page.locator("#add-agent").click();
  await page.locator("#agent-hidden .link-btn").click();
  await page.locator("#agent-cancel").click();
  await entry(page, "agent:hermes").waitFor();
};

module.exports["you can add, edit and remove your own agent"] = async (page) => {
  await page.locator("#add-agent").click();
  await page.locator('#agent-form input[name="command"]').fill("aider --model sonnet");
  await page.locator('#agent-form button[type="submit"]').click();
  const mine = page.locator("#agent-list .host").first();
  await mine.waitFor();
  assert.equal(await mine.locator(".host-name").innerText(), "aider");
  assert.equal(await mine.locator(".host-addr").innerText(), "aider");
  await mine.click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Edit Agent…" }).click();
  await page.locator('#agent-form input[name="name"]').fill("Aider (Sonnet)");
  await page.locator('#agent-form button[type="submit"]').click();
  assert.equal(await mine.locator(".host-name").innerText(), "Aider (Sonnet)");
  await page.reload();
  await page.waitForSelector(".term:not([hidden]) .xterm");
  await page.locator("#agent-list .host").first().waitFor();
  await page.locator("#agent-list .host").first().click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Remove from Sidebar" }).click();
  await page.locator("#agent-list .sidebar-empty").waitFor();
};

module.exports["rack: drags give the tile the keyboard, and zoomed clicks land on the right cell"] = async (page) => {
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Open in Split Right" }).click();
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await page.keyboard.press("Shift+Meta+r");
  await page.locator("#rack:not([hidden])").waitFor();
  const tile = (id) => page.locator(`.rack-tile[data-key="${id}"]`);
  const rows = (id) => page.locator(`.rack-tile[data-key="${id}"] .xterm-rows`).innerText();
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="h1"] .xterm-rows').innerText.includes("$"));
  const dragBy = async (box, dx, dy) => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 4 });
    await page.mouse.up();
  };

  // Typing in the local tile, then moving the host's tile by its title:
  // typing now goes to the host, not to the local shell.
  await tile("local").locator(".rack-body").click();
  await dragBy(await tile("h1").locator(".rack-head").boundingBox(), 0, 40);
  assert.ok(await tile("h1").evaluate((el) => el.classList.contains("focused")));
  await page.keyboard.type("echo went-to-host");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="h1"] .xterm-rows').innerText.includes("went-to-host\n"));
  assert.ok(!(await rows("local")).includes("went-to-host"));
  // Same for the resize corner.
  await dragBy(await tile("local").locator(".rack-grip").boundingBox(), 40, 20);
  await page.keyboard.type("echo went-local");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="local"] .xterm-rows').innerText.includes("went-local\n"));
  assert.ok(!(await rows("h1")).includes("went-local"));

  // A full-screen program with mouse reports in the host's tile, zoomed out.
  await tile("h1").locator(".rack-body").click();
  await page.keyboard.type("tui");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('.rack-tile[data-key="h1"] .xterm-rows').innerText.includes("full screen"));
  for (let i = 0; i < 3; i++) await page.locator(".rack-btn.out").click();
  const z = parseInt(await page.locator(".rack-btn.zoom").textContent(), 10) / 100;
  assert.ok(z < 0.6);
  const id = await page.evaluate(() => [...window.__mock.sessions.values()].find((s) => s.tui).id);
  const writes = () => page.evaluate((id) => window.__mock.writes.filter((w) => w.id === id).map((w) => w.data), id);
  // Click the middle of column 30, row 5.
  const at = await tile("h1").locator(".xterm-screen").evaluate((el, id) => {
    const { rows, cols } = window.__mock.sizes[id];
    const r = el.getBoundingClientRect();
    const z = r.width / el.offsetWidth;
    return { x: r.left + 29.5 * (el.offsetWidth / cols) * z, y: r.top + 4.5 * (el.offsetHeight / rows) * z };
  }, id);
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction((id) => window.__mock.writes.some((w) => w.id === id && w.data.startsWith("\x1b[<0;")), id);
  assert.ok((await writes()).includes("\x1b[<0;30;5M"), JSON.stringify(await writes()));

  // ⌘-scroll over the program zooms the rack and sends the program nothing.
  const before = (await writes()).length;
  await page.keyboard.down("Meta");
  await page.mouse.wheel(0, -200);
  await page.keyboard.up("Meta");
  await page.waitForFunction((z) => parseInt(document.querySelector(".rack-btn.zoom").textContent, 10) / 100 > z, z);
  await page.waitForTimeout(100);
  assert.equal((await writes()).length, before, JSON.stringify((await writes()).slice(before)));
};

module.exports["dragging a floating pane gives it the keyboard"] = async (page) => {
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Open in Split Right" }).click();
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await entry(page, "local").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Open in Floating Pane" }).click();
  await page.locator("#floating-panes .pane-view.floating.focused").waitFor();
  const float = page.locator(".pane-view.floating");
  await page.waitForFunction(() => document.querySelector("#tiles .pane-view .xterm-rows")?.innerText.includes("192.0.2.30 $"));
  for (const handle of [".pane-head", ".resize-grip"]) {
    // Typing in the host's pane, then dragging the floating pane.
    await page.locator("#tiles .pane-view .pane-main .xterm-screen").click({ position: { x: 10, y: 10 } });
    assert.ok(await page.locator("#tiles .pane-view.focused").isVisible());
    const box = await float.locator(handle).boundingBox();
    const x = box.x + Math.min(30, box.width / 2);
    await page.mouse.move(x, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(x + 30, box.y + box.height / 2 + 20, { steps: 4 });
    await page.mouse.up();
    assert.ok(await float.evaluate((el) => el.classList.contains("focused")));
    const word = `float-${handle.slice(1)}`;
    await page.keyboard.type(`echo ${word}`);
    await page.keyboard.press("Enter");
    await page.waitForFunction((w) => document.querySelector(".pane-view.floating .xterm-rows").innerText.includes(`${w}\n`), word);
    assert.ok(!(await page.locator("#tiles .pane-view .xterm-rows").innerText()).includes(word));
  }
};

module.exports["kept sessions: one reply per terminal query, and paste mode comes back"] = async (page) => {
  const writes = () => page.evaluate(() => window.__mock.writes.map((w) => w.data).join(""));
  const replies = /\x1b\[\?[\d;]*c|\x1b\[>[\d;]*c|\x1b\[0n|\x1b\[\d+;\d+R/g;
  // A plain session: xterm.js answers the queries itself.
  await enter(page, "query");
  await page.waitForFunction(() => window.__mock.writes.some((w) => w.data.includes("\x1b[0n")));
  assert.equal((await writes()).match(replies).length, 4, JSON.stringify(await writes()));

  // A kept session: tmux answers them, so xterm.js stays quiet.
  await page.evaluate(() => localStorage.setItem("mock.tmux", "1"));
  await page.reload();
  await page.waitForSelector(".term:not([hidden]) .xterm");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows")?.innerText.includes("$"));
  await enter(page, "query");
  await enter(page, "echo after-query");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows").innerText.includes("after-query\n"));
  assert.equal((await writes()).match(replies), null, JSON.stringify(await writes()));

  // The shell turns on bracketed paste; Vormux quits and picks the session
  // back up from a tmux too old to report the mode. A paste is still bracketed.
  await enter(page, "bpaste");
  await page.waitForFunction(() => localStorage.getItem("vormux.modes.local") === "true");
  await page.waitForTimeout(600);
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows")?.innerText.includes("kept-scrollback"));
  await page.waitForFunction(() => window.__mock.calls.includes("pty_resize"));
  await page.locator(".pane-view.focused .pane-main .term:not([hidden]) .xterm-helper-textarea").evaluate((ta) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "one\ntwo");
    ta.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => window.__mock.writes.some((w) => w.data.includes("one")));
  assert.ok((await writes()).includes("\x1b[200~one\rtwo\x1b[201~"), JSON.stringify(await writes()));
};

module.exports["typing while a shell starts isn't lost, and a quick exit can be restarted"] = async (page) => {
  // A slow start: the shell's prompt shows before its id arrives.
  await page.evaluate(() => (window.__mock.spawnDelay = 400));
  await page.keyboard.press("Meta+d");
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await page.keyboard.type("echo typed-early");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .xterm-rows").innerText.includes("typed-early\n"));
  // A tool's command, waiting for that early prompt, is typed too.
  await entry(page, "h1").click();
  await page.keyboard.press("Meta+Alt+Digit2");
  await page.waitForFunction(() => document.querySelector("#float-body .xterm-rows")?.innerText.includes("df -h"));
  await page.click("#float-close");
  await page.evaluate(() => (window.__mock.spawnDelay = 0));

  // The program ends before pty_spawn answers: the session isn't stuck
  // looking alive, and clicking it starts it again.
  await page.evaluate(() => (window.__mock.dieOnSpawn = true));
  await entry(page, "h2").click();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .xterm-rows")?.innerText.includes("connection to db-01 closed"));
  await page.waitForTimeout(150); // the late answer arrives
  await page.evaluate(() => (window.__mock.dieOnSpawn = false));
  await entry(page, "h2").click();
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .xterm-rows").innerText.includes("Welcome to 198.51.100.21"));
};

module.exports["small windows keep terminals usable and floating panes reachable"] = async (page) => {
  // Both drawers open, then a small window: the main terminal keeps most of
  // the room, and no program is squeezed to a couple of columns or a row.
  await page.keyboard.press("Meta+b");
  await page.locator("#tiles .pane-drawer.bottom:not([hidden]) .xterm").waitFor();
  await page.keyboard.press("Meta+Backslash");
  await page.locator("#tiles .pane-drawer.right:not([hidden]) .xterm").waitFor();
  await page.setViewportSize({ width: 520, height: 240 });
  await page.waitForTimeout(400);
  const sizes = await page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    return { main: box(".pane-main"), right: box(".pane-drawer.right"), bottom: box(".pane-drawer.bottom") };
  });
  assert.ok(sizes.main.width > sizes.right.width && sizes.main.height > sizes.bottom.height, JSON.stringify(sizes));
  for (const [id, s] of Object.entries(await page.evaluate(() => window.__mock.sizes))) {
    assert.ok(s.cols >= 10 && s.rows >= 3, `session ${id} is ${s.cols}x${s.rows}`);
  }
  await page.setViewportSize({ width: 1000, height: 640 });

  // A floating pane near the bottom right stays on screen when the window shrinks.
  await entry(page, "h1").click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: "Open in Floating Pane" }).click();
  const float = page.locator("#floating-panes .pane-view.floating");
  await float.waitFor();
  const head = await float.locator(".pane-head").boundingBox();
  await page.mouse.move(head.x + 60, head.y + 10);
  await page.mouse.down();
  await page.mouse.move(head.x + 60 + 400, head.y + 10 + 300, { steps: 4 });
  await page.mouse.up();
  await page.setViewportSize({ width: 700, height: 460 });
  await page.waitForTimeout(300);
  const [f, layer] = await page.evaluate(() =>
    [".pane-view.floating", "#floating-panes"].map((s) => document.querySelector(s).getBoundingClientRect().toJSON()),
  );
  assert.ok(f.left >= layer.left && f.top >= layer.top && f.right <= layer.right + 1 && f.bottom <= layer.bottom + 1, JSON.stringify({ f, layer }));
};

module.exports["held shortcuts run once, docked panes have no corner, older mouse reports arrive"] = async (page) => {
  // Holding ⌘D: one new split, not one per key repeat.
  await page.keyboard.down("Meta");
  await page.keyboard.down("d");
  for (let i = 0; i < 4; i++) await page.keyboard.down("d"); // repeats
  await page.keyboard.up("d");
  await page.keyboard.up("Meta");
  await page.waitForTimeout(300);
  assert.equal(await page.locator("#tiles .pane-view").count(), 2);

  // Float a pane and dock it again: its resize corner goes with the float.
  const head = page.locator(".pane-view.focused .pane-head");
  await head.hover();
  await head.locator(".pane-btn.float").click();
  await page.locator("#floating-panes .pane-view.floating .resize-grip").waitFor();
  assert.ok(await page.locator(".pane-view.floating .resize-grip").isVisible());
  await page.locator(".pane-view.floating .pane-head").hover();
  await page.locator(".pane-view.floating .pane-btn.float").click();
  await page.waitForFunction(() => !document.querySelector(".pane-view.floating"));
  assert.equal(await page.locator(".pane-view .resize-grip:visible").count(), 0);

  // A program using the older mouse encoding gets its clicks as raw bytes.
  await page.locator(".pane-view.focused .pane-main .xterm-helper-textarea").focus();
  await page.keyboard.type("tui-x10");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .xterm-rows").innerText.includes("full screen"));
  const id = await page.evaluate(() => [...window.__mock.sessions.values()].find((s) => s.tui).id);
  const at = await page.locator(".pane-view.focused .pane-main .xterm-screen").evaluate((el, id) => {
    const { rows, cols } = window.__mock.sizes[id];
    const r = el.getBoundingClientRect();
    return { x: r.left + 2.5 * (r.width / cols), y: r.top + 1.5 * (r.height / rows) };
  }, id);
  await page.mouse.click(at.x, at.y);
  await page.waitForFunction(() => window.__mock.bytes?.length >= 2);
  const sent = await page.evaluate(() => window.__mock.bytes.map((b) => [b.id, b.data]));
  // Press at column 3, row 2: ESC [ M, then button, column and row, each + 32.
  assert.deepEqual(sent[0], [id, [27, 91, 77, 32, 35, 34]]);
};
module.exports["command marks: ticks, jumping, copying output and past commands"] = async (page) => {
  await page.evaluate(() => {
    window.__copied = [];
    navigator.clipboard.writeText = async (t) => void window.__copied.push(t);
  });
  const rows = () => page.$$eval(".pane-view.focused .term:not([hidden]) .xterm-rows > div", (ds) => ds.map((d) => d.textContent));
  const topIs = (re) =>
    page
      .waitForFunction((src) => new RegExp(src).test(document.querySelector(".pane-view.focused .term:not([hidden]) .xterm-rows > div").textContent), re.source, { timeout: 3000 })
      .catch(async () => assert.fail(`top row: ${(await rows())[0]} (wanted ${re})`));
  const prompts = async (n) =>
    page.waitForFunction((n) => (document.querySelector(".pane-view.focused .xterm-rows").innerText.match(/macbook \$/g) || []).length >= n, n);
  await prompts(1);
  let n = 1;
  for (const cmd of ["echo hello", "seq 3", "false"]) {
    await enter(page, cmd);
    await prompts(++n);
  }
  // A quiet tick beside each, red for the one that failed, with its exit and time.
  const ticks = page.locator(".pane-view.focused .mark-gutter .mark-tick");
  await page.waitForFunction(() => document.querySelectorAll(".pane-view.focused .mark-tick").length === 3);
  assert.equal(await page.locator(".pane-view.focused .mark-tick.failed").count(), 1);
  assert.match(await ticks.nth(2).getAttribute("title"), /^false\nexit 1 · \d\.\d s$/);
  assert.match(await ticks.nth(0).getAttribute("title"), /^echo hello\nexit 0/);
  // Each tick sits on its prompt's row.
  const [tick, row] = await page.evaluate(() => {
    const t = document.querySelectorAll(".pane-view.focused .mark-tick")[1].getBoundingClientRect();
    const r = [...document.querySelectorAll(".pane-view.focused .xterm-rows > div")].find((d) => d.textContent.includes("$ seq 3")).getBoundingClientRect();
    return [t.top + t.height / 2, r.top + r.height / 2];
  });
  assert.ok(Math.abs(tick - row) < 3, `${tick} vs ${row}`);

  // Copy last output: "false" printed nothing; then "seq 3" does.
  await page.keyboard.press("Meta+Shift+c");
  await page.waitForFunction(() => /printed nothing/.test(document.getElementById("toast")?.textContent));
  await enter(page, "seq 3");
  await prompts(++n);
  await page.keyboard.press("Meta+Shift+c");
  await page.waitForFunction(() => window.__copied.length === 1);
  assert.equal(await page.evaluate(() => window.__copied[0]), "line 1\nline 2\nline 3");
  assert.match(await page.locator("#toast").textContent(), /Copied 3 lines of output from “seq 3”/);

  // Jump between commands: ⌘↑ puts a command's prompt at the top.
  await enter(page, "seq 60");
  await page.waitForFunction(() => /line 60\n.*macbook \$/.test(document.querySelector(".pane-view.focused .xterm-rows").innerText));
  await page.keyboard.press("Meta+ArrowUp");
  await page.waitForFunction(() => document.querySelector(".pane-view.focused .xterm-rows > div").textContent.includes("$ seq 60"));
  await page.keyboard.press("Meta+ArrowUp");
  await topIs(/\$ seq 3$/);
  await page.keyboard.press("Meta+ArrowUp");
  await topIs(/\$ false$/);
  await page.keyboard.press("Meta+ArrowDown");
  await topIs(/\$ seq 3$/);
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.press("Meta+ArrowDown");
  // Past the newest one: back at the prompt.
  await page.waitForFunction(() => /line 60$/.test([...document.querySelectorAll(".pane-view.focused .xterm-rows > div")].map((d) => d.textContent.trimEnd()).filter(Boolean).slice(-2)[0]));

  // The past commands, newest first, each once, with exit badges.
  await page.keyboard.press("Meta+Shift+k");
  await page.locator("#palette:not([hidden])").waitFor();
  const items = page.locator("#palette .palette-item");
  assert.deepEqual(await items.locator(".palette-title").allTextContents(), ["seq 60", "seq 3", "false", "echo hello"]);
  assert.equal(await items.nth(2).locator(".palette-badge.bad").textContent(), "✗ 1");
  assert.equal(await items.nth(0).locator(".palette-badge").textContent(), "✓");
  // Enter on one scrolls to it.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.locator("#palette").waitFor({ state: "hidden" });
  await topIs(/\$ false$/);
  // ⌥↩ types it at the prompt without running it.
  await page.keyboard.press("Meta+Shift+k");
  await page.locator("#palette:not([hidden])").waitFor();
  await page.keyboard.type("echo");
  await page.keyboard.press("Alt+Enter");
  await page.waitForFunction(() => /macbook \$ echo hello$/.test([...document.querySelectorAll(".pane-view.focused .xterm-rows > div")].map((d) => d.textContent.trimEnd()).filter(Boolean).pop()));
  await page.waitForTimeout(200);
  const tail = (await rows()).map((r) => r.trimEnd()).filter(Boolean).slice(-2);
  assert.deepEqual(tail, ["line 60", "alex@macbook $ echo hello"], "it didn't run");
  // ⌘K has the recent ones too, and the action that types one.
  await page.keyboard.press("Meta+k");
  await page.locator("#palette:not([hidden])").waitFor();
  await page.keyboard.type("past command");
  assert.equal(await items.first().locator(".palette-title").textContent(), "Type a past command at the prompt…");
  await page.keyboard.press("Escape");
};
module.exports["a floating pane's corner can't drag it bigger than the window"] = async (page) => {
  await page.keyboard.press("Meta+d");
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await page.locator(".pane-view.focused .pane-btn.float").click();
  const float = page.locator("#floating-panes .pane-view.floating");
  await float.waitFor();
  const grip = await float.locator(".resize-grip").boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 2000, grip.y + 2000, { steps: 4 });
  await page.mouse.up();
  const [pane, layer] = await page.evaluate(() =>
    [".pane-view.floating", "#floating-panes"].map((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return { right: r.right, bottom: r.bottom };
    }),
  );
  assert.ok(Math.abs(pane.right - layer.right) <= 1, JSON.stringify({ pane, layer }));
  assert.ok(Math.abs(pane.bottom - layer.bottom) <= 1, JSON.stringify({ pane, layer }));
  // And its corner is still there to drag it back.
  assert.ok(await float.locator(".resize-grip").isVisible());
  const back = await float.locator(".resize-grip").boundingBox();
  assert.ok(back.x + back.width <= layer.right + 1 && back.y + back.height <= layer.bottom + 1);
};
module.exports["double-clicking a divider evens out that split only"] = async (page) => {
  // Three panes: one on the left, two stacked on the right.
  await page.keyboard.press("Meta+d");
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 2);
  await page.keyboard.press("Meta+Shift+d");
  await page.waitForFunction(() => document.querySelectorAll("#tiles .pane-view").length === 3);
  const outer = page.locator("#tiles > .split > .divider");
  const inner = page.locator("#tiles > .split > .tile .split > .divider");
  assert.equal(await outer.getAttribute("title"), "Drag to resize · Double-click to equalize");
  // (Away from where the two dividers meet, which grabs the inner one.)
  const dragBy = async (div, dx, dy) => {
    const b = await div.boundingBox();
    const x = b.x + b.width / 2;
    const y = b.y + Math.min(b.height / 2, 100);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };
  const sizes = () =>
    page.evaluate(() => {
      const outer = document.querySelector("#tiles > .split");
      const [l, r] = outer.querySelectorAll(":scope > .tile");
      const [t, b] = document.querySelectorAll("#tiles > .split > .tile .split > .tile");
      return { left: l.offsetWidth, right: r.offsetWidth, top: t.offsetHeight, bottom: b.offsetHeight };
    });
  await dragBy(outer, -150, 0);
  await dragBy(inner, 0, 80);
  const before = await sizes();
  assert.ok(before.right - before.left > 250, JSON.stringify(before));
  assert.ok(before.top - before.bottom > 120, JSON.stringify(before));
  await outer.dblclick({ position: { x: 0, y: 100 } });
  const after = await sizes();
  assert.ok(Math.abs(after.left - after.right) <= 2, JSON.stringify(after));
  // The split inside keeps its own sizes.
  assert.ok(Math.abs(after.top - before.top) <= 2 && Math.abs(after.bottom - before.bottom) <= 2, JSON.stringify({ before, after }));
  await inner.dblclick();
  const last = await sizes();
  assert.ok(Math.abs(last.top - last.bottom) <= 2, JSON.stringify(last));
};
