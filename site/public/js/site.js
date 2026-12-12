// vormux.app: page heartbeat, the live sidebar demo, scroll progress, copy buttons.
document.documentElement.classList.add("js");

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
// Vormux's default thresholds (Settings > Heartbeat): amber after 5 s quiet, red after 30 s.
const QUIET = 5;
const STUCK = 30;
const fmt = (s) => (s < 60 ? `${Math.floor(s)}s` : `${Math.floor(s / 60)}m ${String(Math.floor(s % 60)).padStart(2, "0")}s`);

/* ---------- the page's own heartbeat: scrolling is output ---------- */
const pulse = document.getElementById("pulse");
const read = document.getElementById("pulse-read");
const states = [...document.querySelectorAll("#states li")];
let lastOutput = performance.now();
let scrolledOnce = false;

function pageState(now) {
  if (!scrolledOnce) return ["idle", "page: idle"];
  const quiet = (now - lastOutput) / 1000;
  if (quiet < 1) return ["active", "page: scrolling"];
  if (quiet < QUIET) return ["busy", `page: quiet ${fmt(quiet)}`];
  if (quiet < STUCK) return ["quiet", `page: quiet ${fmt(quiet)}`];
  return ["stuck", `page: stuck ${fmt(quiet)}`];
}
function paintPage(now) {
  const [s, label] = pageState(now);
  if (pulse.dataset.s !== s) pulse.dataset.s = s;
  if (read.textContent !== label) read.textContent = label;
  pulse.title = label.replace("page: ", "This page: ");
  const legend = s === "busy" ? "active" : s;
  for (const li of states) li.classList.toggle("is-you", li.dataset.s === legend);
}
addEventListener("scroll", () => { scrolledOnce = true; lastOutput = performance.now(); }, { passive: true });

/* ---------- live sidebar demo ---------- */
// Each host runs a sample command. "stream" keeps printing, "hang" prints and
// goes quiet, "password" waits at a sudo prompt, "idle" sits at the prompt.
// Clicking a host is pressing Return in it: output arrives, then it ages again.
const hosts = [...document.querySelectorAll(".dh")].map((el) => {
  const h = { el, name: el.dataset.name, addr: el.dataset.addr, cmd: el.dataset.cmd, mode: el.dataset.mode, last: performance.now() - Number(el.dataset.age) * 1000, flowUntil: 0 };
  el.innerHTML = `<span class="led"></span><span class="nm"></span><span class="st"><b></b><span></span></span><span class="ad"></span>`;
  el.querySelector(".nm").textContent = h.name;
  el.querySelector(".ad").textContent = h.addr;
  h.cmdEl = el.querySelector(".st b");
  h.ageEl = el.querySelector(".st span");
  h.cmdEl.textContent = h.cmd || "at the prompt";
  el.addEventListener("click", () => {
    const now = performance.now();
    if (h.mode === "idle" || h.mode === "password") {
      // Return at a prompt: the command runs for a moment, then hangs.
      h.mode = "hang";
      h.cmd = h.name === "edge-fw" ? "show conf | display set" : "zfs send -R tank@nightly";
      h.cmdEl.textContent = h.cmd;
    }
    h.last = now;
    h.flowUntil = now + 1400;
  });
  return h;
});

function hostState(h, now) {
  if (h.mode === "idle") return ["idle", "", `${h.name}: at the prompt`];
  if (h.mode === "password") return ["password", "password?", `${h.name}: waiting for a password`];
  if (h.mode === "stream" || now < h.flowUntil) {
    h.last = now;
    return ["active", "output", `${h.name}: output arriving`];
  }
  const quiet = (now - h.last) / 1000;
  if (quiet < 1.2) return ["active", "output", `${h.name}: output arriving`];
  if (quiet < QUIET) return ["busy", `quiet ${fmt(quiet)}`, `${h.name}: running, quiet ${fmt(quiet)}`];
  if (quiet < STUCK) return ["quiet", `quiet ${fmt(quiet)}`, `${h.name}: no output for ${fmt(quiet)}`];
  return ["stuck", `stuck ${fmt(quiet)}`, `${h.name}: no output for ${fmt(quiet)}, may be stuck`];
}
function paintHosts(now) {
  for (const h of hosts) {
    const [s, age, label] = hostState(h, now);
    if (h.el.dataset.s !== s) h.el.dataset.s = s;
    if (h.ageEl.textContent !== age) h.ageEl.textContent = age;
    h.el.setAttribute("aria-label", `${label}. Press to send Return.`);
  }
}

/* ---------- scroll progress for pinned acts (--p, 0..1) ---------- */
const acts = [...document.querySelectorAll("[data-act]")];
const clamp = (v) => Math.min(1, Math.max(0, v));
function cueOpacity(p, spec) {
  const [from, to = 1.01, rin, rout] = spec.split(/\s+/).map(Number);
  const w = Math.min(to, 1) - from;
  const ri = rin ?? w * 0.3, ro = rout ?? w * 0.3;
  const up = ri === 0 ? (p >= from ? 1 : 0) : clamp((p - from) / ri);
  const down = to > 1 ? 1 : ro === 0 ? (p <= to ? 1 : 0) : clamp((to - p) / ro);
  return Math.min(up, down);
}
function paintActs() {
  const vh = innerHeight;
  for (const el of acts) {
    const r = el.getBoundingClientRect();
    if (r.bottom < -vh || r.top > 2 * vh) continue;
    const travel = Math.max(el.offsetHeight - vh, 1);
    el.style.setProperty("--p", clamp(-r.top / travel).toFixed(4));
  }
}
let actRaf = 0;
addEventListener("scroll", () => { if (!actRaf) actRaf = requestAnimationFrame(() => { actRaf = 0; paintActs(); }); }, { passive: true });
addEventListener("resize", paintActs);
paintActs();

/* ---------- fade-in once ---------- */
const io = new IntersectionObserver((es) => es.forEach((e) => {
  if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); }
}), { rootMargin: "0px 0px -10% 0px" });
document.querySelectorAll("[data-in]").forEach((el) => (reduce ? el.classList.add("is-in") : io.observe(el)));

/* ---------- hero recording: plays while on screen, never under reduced motion unless asked ---------- */
const vid = document.getElementById("hero-video");
const vbtn = document.getElementById("hero-toggle");
if (vid && vbtn) {
  let held = reduce; // reduced motion starts paused; the button still lets people play it
  const label = () => { vbtn.textContent = vid.paused ? "Play" : "Pause"; };
  vid.addEventListener("play", label);
  vid.addEventListener("pause", label);
  vbtn.hidden = false;
  label();
  vbtn.addEventListener("click", () => {
    if (vid.paused) { held = false; vid.play().catch(() => {}); }
    else { held = true; vid.pause(); }
  });
  new IntersectionObserver(([e]) => {
    if (held) return;
    if (e.isIntersecting) vid.play().catch(() => {});
    else vid.pause();
  }, { threshold: 0.25 }).observe(vid);
}

/* ---------- copy buttons ---------- */
for (const b of document.querySelectorAll("[data-copy]")) {
  b.addEventListener("click", async () => {
    const text = document.getElementById(b.dataset.copy).innerText.trim();
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = "Copied";
      b.dataset.done = "";
    } catch {
      getSelection().selectAllChildren(document.getElementById(b.dataset.copy));
      b.textContent = "Selected";
    }
    setTimeout(() => { b.textContent = "Copy"; delete b.dataset.done; }, 1600);
  });
}

/* ---------- one clock for both heartbeats, paused when the tab is hidden ---------- */
function tick() {
  const now = performance.now();
  paintPage(now);
  paintHosts(now);
}
tick();
let timer = setInterval(tick, 250);
document.addEventListener("visibilitychange", () => {
  clearInterval(timer);
  if (!document.hidden) { tick(); timer = setInterval(tick, 250); }
});
