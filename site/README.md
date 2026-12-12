# vormux.app

The website for Vormux. Plain HTML, CSS and one script, no build step. Everything that is served lives in `public/`.

## Preview locally

```bash
cd site/public && python3 -m http.server 4500
```

Then open http://localhost:4500.

## Deploy on Cloudflare Pages

Create a Pages project connected to this repository with:

- Production branch: `main`
- Build command: none
- Build output directory: `site/public`

Pages serves `public/_headers` as-is (a strict Content-Security-Policy: same-origin scripts, styles, fonts and images only). Add `vormux.app` under the project's Custom domains; since the domain is on Cloudflare, it sets up the DNS record itself.

## Screenshots

The app screenshots are real: `tools/shots.cjs` runs the Vormux frontend in Chromium against `tools/demo-backend.js`, a copy of the e2e test backend with invented hosts and documentation-range IPs (RFC 5737). Never use screenshots that show real hosts or addresses.

```bash
npm install                      # at the repo root, once
node site/tools/shots.cjs        # writes PNGs to /tmp/vormux-shots (takes about a minute)
python3 site/tools/encode.py     # WebP versions into site/public/assets/shots
node site/tools/og.cjs           # link-preview card, site/public/assets/og.png
```

### The README's moving pictures

The repo README opens with `docs/readme/banner.svg`, an SVG animated with CSS (GitHub runs no scripts in a README but does play CSS animation inside an SVG image), and shows `docs/readme/demo.webp`, the real app recorded at 4x. Each has a still (`banner-still.svg`, `demo-still.webp`) that the README serves to people who ask their system for reduced motion.

```bash
pip install fonttools brotli pillow
python3 site/tools/readme-banner.py   # banner.svg and banner-still.svg (text drawn as Geist paths)
node site/tools/shots.cjs demo        # frames into /tmp/vormux-shots/demo (about 45 seconds)
```

Then turn the frames into `demo.webp` with Pillow at 1200 px wide, 100 ms a frame, 2.5 s on the last (quality 60, `minimize_size`), and save frame 85 as `demo-still.webp`.

The hero plays the same recording as a video (`public/assets/video/hero.webm` and `.mp4`, made from the demo frames with ffmpeg at 10 fps plus a 2 second hold on the last frame; VP9 at CRF 38, H.264 at CRF 26). It plays only while on screen, has a Pause button, and stays paused on its poster (`hero-1440.webp`) under reduced motion until someone presses Play. The download section's icon is inline SVG whose vortex turns and border breathes, also only without reduced motion.

When you change a CSS or JS file, bump its `?v=` in `index.html` so browsers pick up the new one.

## Design notes

`BRIEF.md` has the intent (journey, feeling curve, the heartbeat as the signature move); `design/FINGERPRINTS.md` logs the build; `design/preview/` holds the review screenshots.
