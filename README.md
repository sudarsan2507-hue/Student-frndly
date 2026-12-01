# StudentFrndly - Skill Decay & Knowledge Half-Life Tracker

Most learning apps track what you *studied*. This one tracks what you're *forgetting* - every skill decays on a half-life curve from the moment you stop practising it, and the app tells you exactly which one to touch today before it drops below "at risk."

**Live demo:** https://student-frndly.vercel.app · intro recording: [docs/login-intro.mp4](docs/login-intro.mp4)

| Demo account | Email | Password |
|---|---|---|
| Student | `gugugaga@test.com` | `password` |
| Admin | `admin@test.com` | `password` |

<p align="center">
  <img src="docs/screenshots/dashboard-light.png" alt="Dashboard, light mode" width="90%" />
</p>

## What it actually does

- **Decay-aware skills, not a static list.** Every skill has a live strength score computed from days-since-practice on a configurable half-life curve, floored at 10% so nothing ever reads as fully "dead."
- **Tells you what to do next**, not just what happened - the dashboard leads with the single weakest skill and a one-click "Test now," not a wall of stats.
- **Quick tests** log accuracy over time and feed back into the retention model, so scoring well on a test measurably restores strength, not just resets a timer.
- **A 2-week forecast chart** - see where each skill lands if you leave it alone, before it happens.
- **A two-month range calendar** with quick ranges, practice scheduling and an agenda per range, a knowledge-by-skill breakdown that explains *why* each skill is fading in its own numbers, student ↔ admin messaging, and an admin dashboard for reviewing company-account requests.
- **Voice assistant on every page.** Say "open my calendar", "test me on Python" or "go back" and it navigates locally, no key needed. Ask "what should I practise today?" and it answers from your own data: a hidden per-user Markdown dossier, searched with a small BM25 retrieval step and answered by Groq. Replies are spoken by an in-browser neural voice (Kokoro-82M) where the device supports it.
- **A 3D login and sign-up hero.** Characters assemble out of instanced cubes with real depth (Depth Anything V2), flip tile-by-tile into the actual artwork, morph into one another, and a squad of four floats through space in shifting formations. Built with three.js / react-three-fiber and GSAP, with a 2D fallback for reduced motion and machines without a GPU.
- **Auth**: email/password and Google OAuth, JWT-based, with role-gated routes (`student` / `admin`).
- **Dark mode + 4 accent palettes**, applied consistently across every page via CSS custom properties - not a filter, a second designed palette.

<p align="center">
  <img src="docs/screenshots/dashboard-dark.png" alt="Dashboard, dark mode" width="90%" />
</p>

## Screenshots

| Skills | Knowledge |
|---|---|
| ![Skills](docs/screenshots/skills.png) | ![Knowledge](docs/screenshots/knowledge.png) |

| Calendar |
|---|
| ![Calendar](docs/screenshots/calendar.png) |

## Architecture

- **Backend**: Node.js/Express, `better-sqlite3` for storage (file-backed, zero setup - no separate DB server to run), JWT auth, rate-limited auth routes, structured logging.
- **Frontend**: React 18 + Vite, `react-router-dom` v6, `framer-motion` for motion, plain per-component CSS on a shared design-token system (no CSS framework). three.js + `@react-three/fiber` + `@react-three/postprocessing` + GSAP for the auth hero; `kokoro-js` for speech.
- **Assistant**: per-user dossier (`backend/data/dossiers/`, git-ignored, never served) + BM25 retrieval + Groq (`openai/gpt-oss-20b` in JSON mode, Whisper for speech-to-text when the browser has no speech recognition).
- **Design system**: one token file (`frontend/src/index.css`) drives every color, radius, and shadow across the app - including a fully separate dark-mode palette, not an inverted light one.

```
├── backend/
│   ├── src/
│   │   ├── storage/       # better-sqlite3 data-access layer
│   │   ├── services/      # business logic (auth, skills, decay math, calendar, admin)
│   │   ├── controllers/   # request handlers
│   │   ├── routes/        # API endpoints
│   │   └── middleware/    # auth, rate limiting, error handling
│   └── data/               # sqlite db files
├── frontend/
│   └── src/
│       ├── pages/          # Dashboard, Skills, Knowledge, Calendar, Messages, Admin, Login, Signup...
│       ├── components/     # Sidebar, DecayChart, ThemeToggle, LoginHero, VoxelPortrait3D, VoiceAssistant...
│       ├── voice/          # local voice commands, speech in/out
│       ├── context/        # Auth, Theme, Motion
│       └── services/       # API client
└── docs/screenshots/        # images used in this README
```

## Getting started

### Prerequisites

- Node.js 18+
- npm

### Backend

```bash
cd backend
npm install
cp .env.example .env   # fill in JWT_SECRET; optional: GOOGLE_CLIENT_ID (Google login), GROQ_API_KEY (assistant answers)
npm run dev            # http://localhost:3000
```

### Frontend

```bash
cd frontend
npm install
npm run dev             # http://localhost:5173, proxies /api to :3000
```

### Try it

The committed database already contains the two demo accounts above (`gugugaga@test.com` / `admin@test.com`, password `password`).

### Deploy

- **Frontend → Vercel**: import the repo; `vercel.json` builds `frontend/`. Set `VITE_API_URL` (your backend URL ending in `/api`) and `VITE_GOOGLE_CLIENT_ID`.
- **Backend → Render**: New → Blueprint; `render.yaml` creates the service and asks for `FRONTEND_URL`, `GOOGLE_CLIENT_ID` and `GROQ_API_KEY`. Keep secrets out of `VITE_*` variables: those are bundled into the browser.

## Skill decay model

```
currentStrength = max(10, initialProficiency - (initialProficiency × decayRate × daysSinceLastPractice))
```

- Decays daily from the last practice/test date, floored at **10%** - a skill is never shown as fully gone.
- Recomputed live on every read; nothing is a stale cached number.
- Bands: **Mastered** (≥70%), **Fading** (40–69%), **At risk** (<40%) - the same thresholds are used on both the backend and the frontend so a skill can't read differently on two pages.

## API surface (selected)

All routes below require `Authorization: Bearer <token>` unless noted.

| Method | Route | What it does |
|---|---|---|
| `POST` | `/api/auth/login` | Email/password login |
| `POST` | `/api/auth/google` | Google OAuth login |
| `POST` | `/api/skills` | Create a skill |
| `GET` | `/api/skills` | List skills with live decay applied |
| `PATCH` | `/api/skills/:id/practice` | Mark practiced - resets the decay timer |
| `POST` | `/api/quick-test/:skillId/generate` | Generate a quick test for a skill |
| `POST` | `/api/quick-test/submit` | Submit answers - score feeds back into retention |
| `GET` | `/api/calendar` | Scheduled practice events |
| `GET` | `/api/messages` | Student ↔ admin messages |
| `GET` | `/api/admin/analytics` | *(admin)* Aggregate stats across all students |
| `POST` | `/api/assistant/ask` | Ask the assistant about your own data; may return a page to open |
| `POST` | `/api/assistant/transcribe` | Speech to text (Groq Whisper) |
| `GET` | `/api/health` | Liveness check |

## Roadmap

- [ ] Per-skill spaced-repetition scheduling suggestions (beyond "practice today")
- [ ] Export a skill's history as CSV
- [ ] Theme toggle on the logged-in pages
- [ ] Automated test coverage for the decay math and retention endpoints
