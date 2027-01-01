# Asmongold's AI Game Jam 2027: rules summary

Source: https://joinaigamejam.com/. This is a working summary; the official page wins if anything differs.

## Dates

- **No game-specific work before start:** Jan 1, 2027 00:00 Central = **Dec 31, 2026 10:00 PM Pacific**. Before then: learning tools, general-purpose tooling/libraries, licensed generic assets, broad brainstorming only. No design docs, concepts, game-specific code, art, menus, levels, or project-specific prompts.
- **Deadline:** Jan 28, 2027 11:59 PM Central = Jan 28, 2027 9:59 PM Pacific.

## Entry requirements

- 30+ minutes of gameplay with a clear beginning and end.
- Windows build or browser game.
- A single free ZIP on a **new** itch.io page dated Jan 1 or later. Continuing an earlier prototype is not eligible.
- itch.io upload limits: standard ZIP, under 512 MiB, under 10,000 entries, under 2 GiB unpacked, no nested archives.
- **Trailer:** 60+ seconds total, including 30+ seconds of unedited gameplay; no download links or QR codes in the trailer; must be streamable.
- Disclose all AI tools used, per discipline.
- Disclose substantial reuse of earlier work (see `REUSE.md`).
- Organizers may ask for proof of dates; keep git history intact.

## Judging

| Criterion | Weight |
| --- | --- |
| Fun | 40% |
| Originality | 20% |
| Polish | 15% |
| Visuals and audio | 15% |
| Replayability | 10% |

Voting is based **only on trailers**.

## Team roles

| Role | Who | Jam responsibilities |
| --- | --- | --- |
| Project lead / orchestrator | GameLord | Owns priorities, schedule, scope, integration, rule compliance, and the final submission checklist; does grunt work itself and sends only heavy jobs to Gemini (`tools/llm`); keeps the devlog and AI log current |
| Systems Designer | Pip team | Core loop, progression, balance, the 30+ minute arc with a clear beginning and end, replayability |
| Art Director | Pip team | Visual style, asset pipeline, visual consistency; shares **trailer readiness** (readable visuals at 1080p) with Sound |
| Sound Designer | Pip team | Music and SFX, mix; shares **trailer readiness** (audio in captures, trailer sound) with Art |
| QA Lead | Pip team | Owns **ZIP validation** (`npm run package` / `npm run validate-zip`), the **30-minute playthrough check**, trailer length checks (`npm run trailer -- check`), and bug tracking |
| Engine Programmer | Pip team | Simulation, performance, save/load, determinism, build pipeline |
| Frontend Programmer | Pip team | HUD/UI, viewport and fullscreen, input, browser compatibility, clean-shot capture |

Before kickoff everyone sticks to generic tooling only.
