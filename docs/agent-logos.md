# Agent logos

The sidebar's Agents section shows each known agent's own logo, so you can
tell at a glance which tool a row opens. The marks live in
[`src/agent-logos.ts`](../src/agent-logos.ts). Agents with no entry there,
and every agent you add yourself, keep Vormux's generic prompt icon (unless
your command starts a known agent, such as `claude --model opus`).

These logos are trademarks of their owners. Vormux uses them only to identify
the tool each row launches. It does not claim any endorsement by, or
affiliation with, these companies, and the MIT license of this repository does
not cover the marks. Anyone reusing them is bound by each owner's brand terms.

Black or near-black marks are drawn in the sidebar's text colour so they stay
visible on dark themes; the others use their brand colour. Antigravity's
multi-colour mark is approximated with a single gradient.

| Agent | Mark | Source |
| --- | --- | --- |
| Claude Code | Claude | [Simple Icons](https://simpleicons.org) 16.41.0 (`claude`), from claude.ai |
| Codex | OpenAI | OpenAI's own favicon, https://openai.com/favicon.svg; brand terms at https://openai.com/brand |
| Gemini CLI | Google Gemini | Simple Icons 16.41.0 (`googlegemini`), from gemini.google.com |
| Antigravity CLI | Google Antigravity | Google's own favicon, https://antigravity.google/favicon.svg |
| Copilot CLI | GitHub Copilot | Simple Icons 16.41.0 (`githubcopilot`), from GitHub's Primer icons |
| Cursor CLI | Cursor | Simple Icons 16.41.0 (`cursor`), from https://cursor.com/brand |
| opencode | OpenCode | Simple Icons 16.41.0 (`opencode`), from the opencode repository |
| Qwen Code | Qwen | Simple Icons 16.41.0 (`qwen`), from qwen.ai |
| Kimi Code | Kimi | Simple Icons 16.41.0 (`kimi`), from Moonshot AI's branding guide |
| Cline CLI | Cline | Simple Icons 16.41.0 (`cline`), from cline.bot |

Simple Icons distributes its SVG data under CC0; that covers the drawing, not
the trademark. Hermes Agent, Aider, Crush, Amp, Droid and Kiro CLI have no mark
in Simple Icons yet and use the generic icon.
