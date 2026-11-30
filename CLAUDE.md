# CLAUDE.md

Skill Decay & Knowledge Half-Life Tracker. Express + better-sqlite3 backend (`backend/`, port 3000), React 18 + Vite frontend (`frontend/`, port 5173, proxies `/api` → 3000). Plain CSS, one `.css` per page/component under `frontend/src/pages` and `frontend/src/components`. Most pages sit behind login (`ProtectedRoute`), so UI verification needs a logged-in session.

## UI work: mandatory workflow

**The UI has been rebuilt around the design system below — keep it coherent.** Every UI change — new component, restyle, layout tweak, even "just fix the spacing" — follows this sequence. Skipping a step means the task is not done.

### 1. Design decision first (before writing any JSX/CSS)

Invoke one of the design skills in `.claude/skills/` and let it drive the decision. Pick by surface:

| Surface | Skill to invoke | Why |
|---|---|---|
| Existing dashboard / product pages (Dashboard, KnowledgeTracker, Calendar, SkillDetail, AdminDashboard, Sidebar, cards, charts) | `redesign-skill` (name: `redesign-existing-projects`) **or** `frontend-design` | Audit-first; built for upgrading existing app UI without breaking it. `taste-skill` explicitly excludes dashboards / multi-step product UI. |
| Login, Signup, PostLoginCheckIn, any landing-style page | `taste-skill` (name: `design-taste-frontend`) **or** `frontend-design` | These are the surfaces taste-skill is built for. |
| Brand new component with no existing reference | `frontend-design` | General aesthetic direction, typography, anti-default choices. |

State the design direction in one or two sentences (type, spacing scale, color intent, motion level) *before* editing files. Keep it consistent with the rest of the app — don't let one page drift into a different visual language. The Design system section below is the current direction; a redesign skill should refine it, not replace it, unless the user asks for a new look.

Other skills in `.claude/skills/` (`minimalist-skill`, `soft-skill`, `brutalist-skill`, `stitch-skill`, `imagegen-*`, `brandkit`, `image-to-code-skill`, `output-skill`) are available but optional; use only if the task calls for that specific style or workflow.

### 2. Implement

Match existing patterns: functional components, per-component CSS files, `framer-motion` for motion (respect `MotionContext`), `react-router-dom` v6.

### 3. Verify rendering with `webapp-testing` (Playwright) — required

Do **not** report a UI task as complete on the basis of "the code looks right" or a successful `vite build`. Invoke the `webapp-testing` skill and actually render the page:

1. Start the app. Either both servers are already running, or use the skill's helper:
   ```bash
   python .claude/skills/webapp-testing/scripts/with_server.py \
     --server "cd backend && npm run dev" --port 3000 \
     --server "cd frontend && npm run dev" --port 5173 \
     -- python <your_check_script>.py
   ```
2. In the Playwright script: `chromium.launch(headless=True)`, navigate to the changed route, log in first if the route is protected, `page.wait_for_load_state('networkidle')`, then `page.screenshot(full_page=True)`.
3. **Look at the screenshot** (Read the PNG). Confirm the change is visible, nothing overlaps or overflows, and the page still works at a narrow viewport (`page.set_viewport_size({"width": 400, "height": 800})`) if the change touches layout.
4. Capture console errors (see `.claude/skills/webapp-testing/examples/console_logging.py`); a React error or failed asset load means the task is not done.
5. Put scripts and screenshots in the session scratchpad, not the repo.

Runtime: Python Playwright (`python -m pip install playwright && python -m playwright install chromium`) — already installed on this machine. Node Playwright is not installed.

## Design system (established, follow it)

**The app has a real reference: [ui-references/original-15ede1608e9e4297a1a1b589c4e087b4.mp4](ui-references/original-15ede1608e9e4297a1a1b589c4e087b4.mp4).** It's a 7-second entrance animation of the "Educactus" dashboard template this app was originally built from (same hero-copy pattern, same widget layout, same seeded filenames — `C2_Proficient.pdf`, `Computing SB 1-3.pdf`). **Check this file before any UI redesign work** — an earlier session missed it and spent a long thread on a dark-theme 3D character that had nothing to do with the project's actual visual identity. Extract frames with ffmpeg (`ffmpeg -ss <seconds> -i ui-references/*.mp4 -vframes 1 out.png` — use a real time-seek, not `-vf select='eq(n,N)'`, which can land on a blank loading frame) if you need to re-check it; don't guess colors, sample them.

The current design system is built to match that reference — light lavender page, white cards, one purple brand accent, a separate teal action color. Extend it; don't drift back toward a dark theme without the user asking.

**Tokens live in [frontend/src/index.css](frontend/src/index.css) — never hardcode a hex value in a component stylesheet.**

- Surfaces: `--paper` (`#F1F1FD`, app bg), `--surface` (white cards), `--surface-2` (subtle hover tint)
- Text: `--text` (near-black, **all headings/body copy** — do not use `--ink` for text color)
- Brand accent (purple, `#5A51BE`, sampled from the reference): `--accent` / `--accent-hover` / `--accent-soft` — links, focus rings, sidebar active state, selection
- `--ink` / `--ink-2` / `--ink-3` are the **same purple**, used specifically for interactive dark-surface roles (`.btn-primary` background, active nav pill, active calendar day, admin table header). This is a deliberate split: `color: var(--ink)` for text would make every heading purple, which the reference does *not* do — headings stay `var(--text)`. If you add a new `var(--ink)` usage, ask whether it's a background (→ `--ink` is right) or a heading/label (→ use `--text`).
- Secondary action color (teal, `#3F9E85`, also sampled from the reference — it visibly splits "brand" purple from "do this" teal on its CTA buttons): `--cta` / `--cta-hover` / `--cta-soft`, plus a `.btn.btn-cta` class in App.css. Reserve this for the one or two loudest actions on a page (Login/Signup submit) — it is not a second general-purpose accent.
- Retention semantics, used only for data — never decoration: `--strong` / `--fading` / `--weak` (+ `-soft` variants)
- Shape/depth: `--r-sm|md|lg` (8/12/20px — generous, rounded, matching the reference), `--shadow-1|2` (purple-tinted), `--focus`
- Type: `--font-display` (Bricolage Grotesque, headings) and `--font-ui` (Instrument Sans, body), loaded from [frontend/index.html](frontend/index.html).

**Shared classes** in [frontend/src/App.css](frontend/src/App.css): `.btn` + `.btn-primary|accent|cta|ghost|small|danger`, `.link`, `.sk` (skeleton), `.spinner`, `.retry-btn`. Use these rather than writing new button styles.

**Sidebar** ([frontend/src/components/Sidebar.css](frontend/src/components/Sidebar.css)) is **light** (white/lavender, purple active-item pill) — matching the reference exactly. It used to be a dark ink rail; if you see references to that elsewhere (old screenshots, memory, prior chat), they're stale.

**Retention bands** come from [frontend/src/utils/decayCalculations.js](frontend/src/utils/decayCalculations.js) — `bandOf()`, `bandLabel`, `bandColor`, `AT_RISK` (40) and `MASTERED` (70). Thresholds match the backend so the same skill can't read "Strong" on one page and "Fading" on another. Import them; don't re-derive thresholds inline. The Knowledge page used to show the backend's own "Stable/Strong/Critical/Fading" status (computed from decay speed and inactivity, not strength) with hard-coded hex colours, so a 10% skill read "Fading" there and "At risk" everywhere else. `knowledgeService` now returns only `decayExplanation` (in the skill's own numbers, whole days), and the page derives label, colour and counts from `bandOf`/`AT_RISK`/`MASTERED`. Don't add a parallel status field back.

**Decay math** is in that same file and mirrors `backend/src/services/skillService.js#calculateCurrentStrength`, including the 10% floor. `DecayChart` and `Sparkline` in [frontend/src/components/DecayChart.jsx](frontend/src/components/DecayChart.jsx) render it as inline SVG — no chart library.

**Signup** uses the same full-screen hero as Login (`<LoginHero>`, all five characters, pills, replay) with the `lr-*` chrome (Signup.jsx imports Login.css explicitly). Its two steps plus the success state live in one glass `.sg-card` docked right (bottom on narrow screens) that appears after the first reveal with the shared `CARD_REVEAL` sweep; steps still slide inside it, and the card uses framer `layout` so the height change between steps animates. Shared auth pieces (`CARD_REVEAL`, `CARD_ITEM`, `SweepLine`, `ReplayButton`, `osPrefersReducedMotion`) are in [frontend/src/components/AuthChrome.jsx](frontend/src/components/AuthChrome.jsx). Don't re-declare them per page. [StudyScene.jsx](frontend/src/components/StudyScene.jsx) (the old flat SVG girl at a desk) is no longer imported anywhere.

**Login hero** is [frontend/src/components/LoginHero.jsx](frontend/src/components/LoginHero.jsx), a chooser: when WebGL exists and motion is allowed (`MotionContext` + `prefers-reduced-motion`) it lazy-loads [VoxelPortrait3D.jsx](frontend/src/components/VoxelPortrait3D.jsx); otherwise (or if the 3D scene throws) it renders the Canvas2D [VoxelPortrait.jsx](frontend/src/components/VoxelPortrait.jsx), which also owns the static/reduced-motion case and only ever shows the first portrait. `hasWebGL()` also rejects **software rasterisers** (SwiftShader, llvmpipe, Microsoft Basic Render Driver, read via `WEBGL_debug_renderer_info`): there the 3D intro ran at a few fps, starved the main thread, and the auth cards took 27-31s to appear. LoginHero also fires `onComplete` after at most 8s as a safety net. Note this means Playwright's default headless shell (SwiftShader) now gets the 2D hero; use the GPU launch args below to test the 3D path.

**Portraits** are listed in [frontend/src/assets/portraits/index.js](frontend/src/assets/portraits/index.js) (cycle order, cigar-ember `glow` boxes, alt text, provenance). First and main: `kitty`, the user's own cat-girl reference art (`Reference/kawaii-cat-girl-*.png`, crop `(770, 0, 4245, 2880)`, 1200x995 bust, edges feathered, eye boxes boosted for bloom). Then `squad`: the four full-body gun-and-cigar women (`violet`, `copper`, `teal`, `silver`) composed side by side into one wide 1696x1200 lineup so they fill the screen horizontally; the single-girl files are kept in the folder but are not in the rotation. The four were, generated with **Qwen-Image** (Apache-2.0) via the public `mcp-tools/Qwen-Image` HF Space using one shared style prompt so they read as a set; the user's HF connector has `gradio=none`, so generation went through `gradio_client` in Python. Then offline: background removed with **rembg `isnet-anime`**; each figure scaled to 98.5% height and centred in an **800x1200** frame (whole figures, no crop edges). Portraits may differ in aspect and grid density: each entry sets `cols` [desktop, narrow] and `aspect`, and the hero tweens `S.worldW`/`S.worldH` during a morph so the camera re-fits each one (wide pictures need more columns, or slim figures dissolve into a few blocks); WebP; depth via Depth Anything V2 Small. **Never cut portraits out with a luminance threshold**: on line-art it deletes the black outlines and dark hair, which only shows up on the light theme (that bug shipped once). The 2D fallback shows `kitty`.

- **3D path** (three.js + `@react-three/fiber` v8 / `drei` v9 / `@react-three/postprocessing` v2, pinned to the React 18 lines; `gsap`). Each portrait goes through **assemble** (instanced rounded cubes fly in, from a scattered shell for the intro or from the previous character's cubes for a morph, and settle in relief from the depth map), **flatten** (relief presses onto one plane while the camera settles dead-front at exactly the distance where that plane matches `.vp3-real`'s 92%x92% `object-fit: contain` box; `MARGIN` in the JSX), then **reveal** (a wave sweeps down the figure and each cube flips like a tile into an instanced plane textured with its own slice of the cutout, using per-instance UVs injected via `onBeforeCompile`, with a bloom flash riding the wave). The finished mosaic is pixel-identical to the `<img>` (measured mean diff ~1.5/765), so the swap is an instant class change; **don't add a CSS crossfade back**, it only shows a double exposure. Changing character runs reveal and flatten in reverse, then a morph. Bloom (threshold 1.3) only catches eye/cigar-ember cubes and the reveal flash. **Performance:** no depth-of-field pass (it took the squad morph from 57 to 32 fps on an Intel HD 520); `multisampling={2}`, `dpr` capped at 1.5, `RoundedBoxGeometry` with 1 segment. Mid-morph on the HD 520 is ~39 fps. Measure with a rAF counter in Playwright before adding post-processing back. Cycling waits while an input has focus; the Canvas stays mounted with `frameloop="never"` while an image is showing. **Size:** `.voxel-content` starts at 64px (desktop) and the image box is 98% (`MARGIN` 0.98), so characters use nearly the full height; the tagline has a `::before` scrim because wide portraits reach under it. **Engagement:** bottom-right pills (`.vp3-pills`, desktop only) show the current character with a progress bar to the next and jump on click; clicking/tapping the character advances; once revealed, the stage breathes (CSS loop, paused rather than removed when not idle) and tilts toward the cursor. Both transforms sit on wrappers around the canvas *and* the cutouts, so the handover still lines up. `.lr-form-side` is `pointer-events: none` so clicks reach the hero. `Login.jsx` remounts the hero with a `key` for **Replay intro** (hidden when motion is off, including OS reduced-motion); Replay also replays the card entrance once (welcome card leaves and returns after the reveal; an open form card keeps its input and re-runs its entrance via `cardKey`). Card entrance (`CARD_REVEAL` + `SweepLine` in Login.jsx): clip-path reveal top to bottom with an accent line on the leading edge, echoing the tile-flip wave, then staggered contents. Demo recording: [docs/login-intro.mp4](docs/login-intro.mp4).
- **Headless verification**: Playwright's default headless shell uses SwiftShader and times out on this scene. Launch with `channel="chromium", args=["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"]` to get the real GPU. The theme comes from `localStorage['sf-theme-mode']`, not `color_scheme`. Playwright's `record_video_dir` works with the same launch args; convert with ffmpeg.
- Both paths stay **front-facing at rest**, never a true isometric projection: isometric is for a 3D scene viewed at an angle, and applied to a front-facing portrait it rotates the face into an unrecognisable diagonal smear. The [Login.jsx](frontend/src/pages/Login.jsx) card floats static on top of the full-bleed hero; both heroes fire `onComplete` once, which brings in the frosted-glass welcome card (`.lr-welcome.lr-glass`; the form card shares `.lr-glass`). **Phones** (verified at 390x844 and 360x740 with touch emulation, ~60 fps): the top bar is `pointer-events: none` with clickable children, because on phones the replay button sits in its gap and was untappable; at ≤400px the welcome CTAs stack (side by side, "Create account" wrapped); at ≤920px wide and ≤780px tall the tagline's sub-line is hidden and the hero box starts at 124px; the signup card is capped at `100dvh - 150px` and scrolls inside. On narrow viewports the card docks to the bottom (`Login.css`'s 920px breakpoint) and `.voxel-content` reserves space for it so the card doesn't cover the character.

**Celestial squad scene**: portraits with `float: true` + `bodies` (only `squad`) don't flatten into an `<img>`. After the morph they **drift**: each cube is tagged with its nearest body (`bodies[].cx`), and `bodyPose()` turns/bobs/drifts each girl about her own centre, spread apart (`SPREAD`) at staggered depths, while `Cosmos` fades in a two-layer twinkling starfield, a halo sprite and tilted orbit ring per body in its `hue`, and faint constellation lines between heads. A feathered `.vp3-space` oval (`--space`/`--space-glow` tokens, same in both themes) sits behind it so the tagline and card keep the page colour. The canvas keeps rendering while the squad floats (~30-34 fps on an Intel HD 520). Leaving the squad settles bodies back into the lineup (`float` to 0) before morphing, because morph plans start from lineup positions. On narrow screens the camera aims lower while afloat so the squad clears the docked card.

**Voice assistant** ([frontend/src/components/VoiceAssistant.jsx](frontend/src/components/VoiceAssistant.jsx), mounted once in App.jsx inside the router, on every page): mic orb bottom-right (above the phone tab bar; the login pills sit at `right: 96px` and the auth cards pad 88px at the bottom on phones to make room; z-index 1000 so it stays usable over modals). Alt+V talks, Esc closes, and a text box works the same way. [voice/commands.js](frontend/src/voice/commands.js) handles navigation and app control locally (pages, "open <skill>", "test me on <skill>" via SkillList's `startTestSkillId`, back, scroll, theme, log out, help), with no key and even when logged out; page names are matched **before** the bare one-word controls ("sign up" must not hit "up" = scroll). Everything else goes to `POST /api/assistant/ask`. Speech in: Web Speech API, falling back to MediaRecorder + Groq Whisper (`/api/assistant/transcribe`). Speech out ([voice/tts.js](frontend/src/voice/tts.js)): Kokoro-82M in a Web Worker on desktop WebGPU only (a ~86 MB model fetched from the HF CDN on first use), and the browser's `speechSynthesis` everywhere else and while Kokoro loads.

**Assistant backend**: [userDossierService.js](backend/src/services/userDossierService.js) renders all of a user's data (profile summary, skills with live strength, tests, calendar, notes, messages, an admin student overview, plus a static app guide) into `backend/data/dossiers/<userId>.md`. That folder is **git-ignored and never served**; no route returns the file, and the user isn't shown it. It's rebuilt when older than 30s. Retrieval is BM25 over one chunk per entry (the profile summary is always included). [assistantService.js](backend/src/services/assistantService.js) calls Groq in JSON mode (`{reply, navigate}`), validates `navigate` against an allow-list plus the user's own skill pages, and treats the context as data, not instructions. Config in `backend/.env`: `GROQ_API_KEY` (without it, `/status` reports `configured: false` and the UI says questions aren't switched on), `GROQ_MODEL` (default `openai/gpt-oss-20b`), `GROQ_STT_MODEL`. Rate limit: 20 requests/min per user.

**Calendar** ([Calendar.jsx](frontend/src/pages/Calendar.jsx), redesigned after a user-supplied date-range-picker reference): quick ranges, two months side by side (one under 1100px), Monday first, range band with ink end caps, dots for planned (accent) and done (muted) days, a bar that schedules practice on the range's first day (no modal), an agenda for the range with Remove on future items, and notes for the last clicked day. **Dates are local `YYYY-MM-DD` keys** (`keyOf`/`fromKey`); the old page used `toISOString()` (UTC), so in zones ahead of UTC it selected the previous day. Spill-over days never show range or focus styling. `/api/calendar` returns only completed tests with `accuracy` (0-100), never `score` (a raw count of correct answers) and no hex colours.

**Dark mode + accent palettes** are [frontend/src/context/ThemeContext.jsx](frontend/src/context/ThemeContext.jsx) + [frontend/src/components/ThemeToggle.jsx](frontend/src/components/ThemeToggle.jsx), applied via `data-theme`/`data-palette` attributes on `<html>` (see the token overrides at the top of [frontend/src/index.css](frontend/src/index.css)) and persisted to `localStorage` (`sf-theme-mode`, `sf-theme-palette`) — an inline script in [frontend/index.html](frontend/index.html)'s `<head>` applies both before React hydrates, to avoid a flash of the wrong theme. Dark mode is a **deliberately designed second palette** (own `--paper`/`--surface`/`--text`/shadow values in `:root[data-theme="dark"]`), not an automatic inversion — if you touch it, verify with a screenshot that text contrast and card shadows still read correctly, not just that colours flipped. `ThemeToggle` is wired into the Login and Signup top bars; it is not yet on any logged-in page.

### CSS collisions: the trap in this codebase

Page stylesheets are plain global CSS imported per-page, so **every rule applies to every route once bundled.** Generic names (`.stat-label`, `.decay-chart`, `.form-group`, `.btn-primary`) have collided across files here before and caused real layout bugs. So:

- Prefix new page classes (`.dash-`, `.sl-`, `.kt-`, `.sm-`, `.ci-`) or scope to a container (`.results-stats .stat-label`).
- Before adding a class, check it is not already defined elsewhere:
  ```bash
  grep -rn "^\.your-class[ ,{:]" --include=*.css frontend/src
  ```

## Skills directory

`.claude/skills/` is git-ignored — it's a local copy of upstream skill repos, not project source:

- `taste-skill`, `taste-skill-v1`, `redesign-skill`, `minimalist-skill`, `soft-skill`, `brutalist-skill`, `stitch-skill`, `gpt-tasteskill`, `output-skill`, `image-to-code-skill`, `imagegen-frontend-web`, `imagegen-frontend-mobile`, `brandkit` — from https://github.com/Leonxlnx/taste-skill
- `frontend-design`, `webapp-testing` — from https://github.com/anthropics/skills

Re-create on a fresh clone by copying each `skills/<name>/` folder from those repos into `.claude/skills/<name>/`. Skill invocation names come from the `name:` field in each `SKILL.md`, which can differ from the folder name (e.g. folder `taste-skill` → name `design-taste-frontend`).

## Git

Do not commit or push unless the user explicitly asks in that message. When asked to commit, do not add a `Co-Authored-By` line.
