// Takes the app screenshots used on the website: node site/tools/shots.cjs
// Runs the real Vormux frontend in Chromium against site/tools/demo-backend.js
// (made-up hosts, documentation-range IPs) and writes PNGs to /tmp/vormux-shots.
// site/tools/encode.sh turns them into the WebP files in site/assets/shots.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "../..");
const out = "/tmp/vormux-shots";
const PORT = 1511;
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const only = process.argv[2];

const entry = (page, id) => page.locator(`.host[data-id="${id}"]`);
async function enter(page, cmd) {
  const inTerm = await page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
  if (!inTerm) await page.locator(".pane-view.focused .pane-main .term:not([hidden]) .xterm-helper-textarea").focus();
  await page.keyboard.type(cmd);
  await page.keyboard.press("Enter");
}
async function menu(page, id, label) {
  await entry(page, id).click({ button: "right" });
  await page.locator(".context-menu .menu-item", { hasText: label }).click();
  await page.waitForTimeout(250);
}

async function newPage(browser, scale = 2) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 880 }, deviceScaleFactor: scale, userAgent: MAC_UA });
  await ctx.addInitScript({ path: path.join(__dirname, "demo-backend.js") });
  await ctx.addInitScript(() => {
    if (!localStorage.getItem("vormux.settings")) localStorage.setItem("vormux.settings", JSON.stringify({ accent: "graphite", fontSize: 13 }));
  });
  const page = await ctx.newPage();
  // A browser has no window vibrancy behind the sidebar; paint what macOS shows in dark mode.
  await ctx.addInitScript(() => addEventListener("DOMContentLoaded", () => {
    const st = document.createElement("style");
    st.textContent = "html,body{background:#1e1e20 !important}";
    document.head.append(st);
  }));
  page.on("pageerror", (e) => console.log("pageerror", String(e)));
  await page.goto(`http://localhost:${PORT}/`);
  await page.waitForSelector(".term:not([hidden]) .xterm");
  await page.waitForTimeout(400);
  return page;
}

/** The busy morning: four hosts working, one stuck, one quiet. */
async function busy(page) {
  await enter(page, "cd /Users/alex/code/infra");
  await enter(page, "git status");
  // Background sessions first, so they keep running behind the panes.
  await entry(page, "h4").click();
  await page.waitForTimeout(250);
  await enter(page, "zpool status tank");
  await enter(page, "rsync -a --info=progress2 /tank/vm/ backup:/vault/vm/");
  await entry(page, "local").click();
  await page.waitForTimeout(250);
  await menu(page, "h1", "Open in Split Right");
  await enter(page, "systemctl status nginx");
  await enter(page, "tail -f /var/log/nginx/access.log");
  await menu(page, "h2", "Open in Split Down");
  await enter(page, "uptime");
  await enter(page, "apt-get upgrade -y");
  // Quiet for 30 seconds turns red. The migration starts later so it is only amber.
  await page.waitForTimeout(16000);
  await entry(page, "h3").click();
  await page.waitForTimeout(250);
  await enter(page, "pvesh create /nodes/pve-02/qemu/104/migrate --target pve-01");
  await entry(page, "h2").click();
  await page.waitForTimeout(17000);
  await page.mouse.move(700, 870);
}

const shots = {
  /** Frames for the README's animated demo: the busy morning at 4x, then rack view. */
  async demo(browser) {
    const page = await newPage(browser, 1);
    const dir = `${out}/demo`;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    let n = 0, on = true;
    const grab = (async () => {
      while (on) {
        const t = Date.now();
        await page.screenshot({ path: `${dir}/${String(n++).padStart(4, "0")}.png` });
        await page.waitForTimeout(Math.max(0, 400 - (Date.now() - t)));
      }
    })();
    await page.mouse.move(700, 870);
    await busy(page);
    await page.keyboard.press("Shift+Meta+r");
    await page.locator("#rack:not([hidden])").waitFor();
    const fit = page.locator(".rack-btn", { hasText: "Fit All" });
    if (await fit.count()) await fit.click();
    await page.mouse.move(1430, 400);
    await page.waitForTimeout(4000);
    on = false;
    await grab;
    await page.context().close();
  },

  async hero(browser) {
    const page = await newPage(browser);
    await busy(page);
    await page.screenshot({ path: `${out}/hero.png` });
    // Rack view of the same sessions.
    await page.keyboard.press("Shift+Meta+r");
    await page.locator("#rack:not([hidden])").waitFor();
    await page.waitForTimeout(500);
    const fit = page.locator(".rack-btn", { hasText: "Fit All" });
    if (await fit.count()) await fit.click();
    await page.waitForTimeout(800);
    await page.mouse.move(1430, 400);
    await page.screenshot({ path: `${out}/rack.png` });
    await page.keyboard.press("Shift+Meta+r");
    await page.waitForTimeout(400);
    // Command palette.
    await page.keyboard.press("Meta+k");
    await page.locator(".palette-input").waitFor();
    await page.keyboard.type("ba");
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/palette.png` });
    await page.keyboard.press("Escape");
    await page.context().close();
  },

  async notes(browser) {
    const page = await newPage(browser);
    const note = async (id, text) => {
      await entry(page, id).click({ button: "right" });
      await page.locator(".context-menu .menu-item", { hasText: "Add Note…" }).click();
      await page.locator(".note-card .note-text").fill(text);
      await page.keyboard.press("Escape");
      await page.locator(".note-card").waitFor({ state: "detached" });
    };
    await note("h1", "Behind the load balancer, drain first");
    await note("h4", "Scrub runs Sundays 02:00");
    await entry(page, "h5").click();
    await page.waitForTimeout(300);
    await enter(page, "uptime");
    await entry(page, "h5").click({ button: "right" });
    await page.locator(".context-menu .menu-item", { hasText: "Add Note…" }).click();
    await page.locator(".note-card .note-text").fill("Change window Sat 06:00\nCall the NOC before touching rules.\nConsole cable is in rack B, shelf 2.");
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/notes.png` });
    await page.context().close();
  },

  /** The Agents section: an agent opened in the project you're in, then sections collapsed. */
  async agents(browser) {
    const page = await newPage(browser);
    await enter(page, "cd /Users/alex/code/infra");
    await enter(page, "git status");
    await menu(page, "agent:claude", "Open in Split Right");
    await page.waitForTimeout(900);
    await entry(page, "h1").click();
    await page.waitForTimeout(300);
    await enter(page, "systemctl status nginx");
    await entry(page, "agent:claude").click();
    await page.waitForTimeout(500);
    await page.mouse.move(700, 870);
    await page.screenshot({ path: `${out}/agents.png` });
    await page.locator('.sidebar-section[data-section="hosts"] .section-toggle').click();
    await page.locator('.sidebar-section[data-section="workspaces"] .section-toggle').click();
    await page.waitForTimeout(300);
    await page.mouse.move(700, 870);
    await page.screenshot({ path: `${out}/collapsed.png` });
    await page.context().close();
  },

  async settings(browser) {
    const page = await newPage(browser);
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.keyboard.press("Meta+,")]);
    await popup.setViewportSize({ width: 860, height: 600 });
    await popup.waitForLoadState();
    await popup.waitForTimeout(600);
    await popup.screenshot({ path: `${out}/settings.png` });
    await page.context().close();
  },
};

async function main() {
  fs.mkdirSync(out, { recursive: true });
  const vite = spawn(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "--port", String(PORT), "--strictPort"], { cwd: root, stdio: "pipe" });
  await new Promise((res, rej) => {
    vite.stdout.on("data", (d) => String(d).includes("Local") && res());
    vite.on("exit", (c) => rej(new Error(`vite exited ${c}`)));
  });
  const browser = await chromium.launch();
  try {
    for (const [name, fn] of Object.entries(shots)) {
      if (only && name !== only) continue;
      await fn(browser);
      console.log("shot", name);
    }
  } finally {
    await browser.close();
    vite.kill();
  }
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
