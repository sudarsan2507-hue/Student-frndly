import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Per-user "dossier": every piece of a user's app data rendered as one
 * Markdown file, used as the knowledge base for the voice/text assistant.
 *
 * - Stored server-side at backend/data/dossiers/<userId>.md (git-ignored).
 * - Never sent to the browser. No route returns it; the assistant only
 *   returns its own answer. The user is not shown it.
 * - Rebuilt from the database when older than STALE_MS, so it tracks
 *   practice, tests, calendar changes without wiring every write path.
 *
 * Retrieval is a small lexical RAG: the file is split into chunks (one per
 * skill, test, event, note, message, plus summary and app-guide sections)
 * and ranked with BM25 against the question. No embeddings service needed.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DOSSIER_DIR = process.env.VERCEL ? '/tmp/sf-data/dossiers' : path.resolve(__dirname, '../../data/dossiers');
const STALE_MS = 30 * 1000;

// Spoken-friendly dates ("13 Sept 2026"): replies are read aloud.
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'never');
const pct = (n) => `${Math.round(Number(n) || 0)}%`;
const band = (s) => (s >= 70 ? 'Mastered' : s >= 40 ? 'Fading' : 'At risk'); // same thresholds as decayCalculations.js

/** Static description of the app, so "how does X work / where do I find Y" is answerable. */
const APP_GUIDE = `## App guide
### Pages
- Dashboard (/dashboard): today's overview, the single weakest skill first with a one-click test, retention summary.
- Skills (/skills): every tracked skill with live strength, band, sparkline; add a skill, mark practised, schedule, test, delete. Each skill has a detail page (/skills/<id>) with its decay chart and 2-week forecast.
- Knowledge (/knowledge): retention by topic, recent test accuracy per skill, decay explanation.
- Calendar (/calendar): scheduled practice and tests by day; personal notes per date.
- Messages (/messages): tips, meetings, alerts and feedback sent by admins.
- Admin (/admin, admins only): student analytics and company-account approvals.
### How decay works
- A skill starts at its initial proficiency and loses (initial proficiency x decay rate) points for every day since it was last practised, never dropping below 10%.
- Bands: Mastered 70% and above, Fading 40-69%, At risk below 40%.
- Marking a skill practised resets its clock. A quick test re-measures it; good scores slow future decay (adaptive decay multiplier below 1), poor scores speed it up.`;

export default class UserDossierService {
    constructor(storage, skillService) {
        this.storage = storage;
        this.skillService = skillService;
        this.cache = new Map(); // userId -> { builtAt, markdown, chunks, index }
        fs.mkdirSync(DOSSIER_DIR, { recursive: true });
    }

    fileFor(userId) {
        // ids are UUID-ish; strip anything path-like defensively
        return path.join(DOSSIER_DIR, `${String(userId).replace(/[^a-zA-Z0-9_-]/g, '')}.md`);
    }

    /** Build (or reuse a fresh) dossier and its retrieval index. */
    async get(userId) {
        const hit = this.cache.get(userId);
        if (hit && Date.now() - hit.builtAt < STALE_MS) return hit;
        const markdown = await this.buildMarkdown(userId);
        fs.writeFileSync(this.fileFor(userId), markdown, 'utf8');
        const chunks = chunkMarkdown(markdown);
        const entry = { builtAt: Date.now(), markdown, chunks, index: buildIndex(chunks) };
        this.cache.set(userId, entry);
        return entry;
    }

    invalidate(userId) {
        this.cache.delete(userId);
    }

    async buildMarkdown(userId) {
        const user = await this.storage.findUserById(userId);
        if (!user) throw new Error('User not found');
        const skills = (await this.skillService.getUserSkills(userId)) || [];
        const tests = ((await this.storage.findQuickTestsByUserId(userId)) || [])
            .filter((t) => t && t.completedAt)
            .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));
        const events = ((await this.storage.findCalendarEventsByUserId(userId)) || [])
            .sort((a, b) => String(a.date).localeCompare(String(b.date)));
        const notes = (await this.storage.findNotesByUserId(userId)) || [];
        const messages = this.storage.findMessagesForUser ? this.storage.findMessagesForUser(userId) || [] : [];
        const skillName = Object.fromEntries(skills.map((s) => [s.id, s.name]));
        const today = new Date().toISOString().slice(0, 10);

        const sorted = [...skills].sort((a, b) => a.currentStrength - b.currentStrength);
        const atRisk = sorted.filter((s) => s.currentStrength < 40);
        const fading = sorted.filter((s) => s.currentStrength >= 40 && s.currentStrength < 70);
        const mastered = sorted.filter((s) => s.currentStrength >= 70);
        const upcoming = events.filter((e) => e.date >= today && e.status !== 'cancelled' && e.status !== 'completed');

        const out = [];
        out.push(`# Dossier: ${user.name || user.email}`);
        out.push(`Generated ${new Date().toISOString()}. Today is ${today}.`);
        out.push('');
        out.push('## Profile summary');
        out.push(`- Name: ${user.name || 'not set'}; email: ${user.email}; role: ${user.role}; account status: ${user.status}; member since ${fmtDate(user.createdAt)}.`);
        out.push(`- Tracking ${skills.length} skill(s): ${atRisk.length} at risk, ${fading.length} fading, ${mastered.length} mastered.`);
        if (sorted.length) {
            out.push(`- Weakest skill right now: ${sorted[0].name} at ${pct(sorted[0].currentStrength)}. Strongest: ${sorted[sorted.length - 1].name} at ${pct(sorted[sorted.length - 1].currentStrength)}.`);
        }
        out.push(`- Quick tests completed: ${tests.length}${tests.length ? `; most recent ${fmtDate(tests[0].completedAt)} on ${tests[0].skillName || skillName[tests[0].skillId] || 'a skill'} (${pct(tests[0].accuracy)})` : ''}.`);
        out.push(`- Upcoming calendar items: ${upcoming.length}${upcoming.length ? `; next on ${upcoming[0].date} (${upcoming[0].type}${skillName[upcoming[0].skillId] ? `, ${skillName[upcoming[0].skillId]}` : ''})` : ''}.`);
        out.push(`- Unread messages: ${messages.filter((m) => !m.isRead).length} of ${messages.length}.`);
        out.push('');

        out.push('## Skills');
        if (!skills.length) out.push('- No skills tracked yet.');
        for (const s of sorted) {
            const sTests = tests.filter((t) => t.skillId === s.id);
            const avg = sTests.length ? sTests.slice(0, 5).reduce((a, t) => a + (Number(t.accuracy) || 0), 0) / Math.min(5, sTests.length) : null;
            out.push(`### Skill: ${s.name}`);
            out.push(`- Category: ${s.category || 'General'}; skill page: /skills/${s.id}`);
            out.push(`- Current strength ${pct(s.currentStrength)} (${band(s.currentStrength)}); started at ${pct(s.initialProficiency)}.`);
            out.push(`- Last practised ${fmtDate(s.lastPracticedAt)} (${s.daysSinceLastPractice == null ? '?' : Math.floor(s.daysSinceLastPractice)} days ago); half-life ${s.halfLife ?? 7} days; decay rate ${s.baseDecayRate ?? 0.1}; adaptive multiplier ${Number(s.adaptiveDecayMultiplier ?? 1).toFixed(2)} (${(s.adaptiveDecayMultiplier ?? 1) < 1 ? 'tests are slowing decay' : (s.adaptiveDecayMultiplier ?? 1) > 1 ? 'tests are speeding decay' : 'neutral'}).`);
            out.push(`- Quick tests on this skill: ${sTests.length}${avg !== null ? `; average accuracy of last ${Math.min(5, sTests.length)}: ${pct(avg)}` : ''}.`);
        }
        out.push('');

        out.push('## Quick test history');
        if (!tests.length) out.push('- No tests taken yet.');
        for (const t of tests.slice(0, 40)) {
            out.push(`### Test on ${fmtDate(t.completedAt)}: ${t.skillName || skillName[t.skillId] || 'unknown skill'}`);
            out.push(`- Accuracy ${pct(t.accuracy)}; score ${t.score ?? '?'}; total time ${Math.round(Number(t.totalTime) || 0)}s; confidence ${t.confidence || 'n/a'}.`);
        }
        out.push('');

        out.push('## Calendar');
        if (!events.length) out.push('- Nothing scheduled.');
        for (const e of events.slice(-60)) {
            out.push(`### Calendar ${e.date}: ${e.type}${skillName[e.skillId] ? ` for ${skillName[e.skillId]}` : ''}`);
            out.push(`- Status ${e.status || 'pending'}${e.date < today ? ' (past)' : e.date === today ? ' (today)' : ' (upcoming)'}.`);
        }
        out.push('');

        out.push('## Personal notes');
        if (!notes.length) out.push('- No notes.');
        for (const n of notes.slice(0, 40)) {
            out.push(`### Note ${n.date}`);
            out.push(`- ${String(n.content).replace(/\s+/g, ' ').slice(0, 600)}`);
        }
        out.push('');

        out.push('## Messages');
        if (!messages.length) out.push('- No messages.');
        for (const m of messages.slice(0, 30)) {
            out.push(`### Message ${fmtDate(m.createdAt)}: ${m.type}${m.subject ? `, "${m.subject}"` : ''} from ${m.fromName || 'admin'}`);
            out.push(`- ${m.isRead ? 'Read' : 'Unread'}${m.meetingDate ? `; meeting on ${m.meetingDate}` : ''}. ${String(m.content).replace(/\s+/g, ' ').slice(0, 500)}`);
        }
        out.push('');

        if (user.role === 'admin' && this.storage.getAllStudentsWithStats) {
            const students = (await this.storage.getAllStudentsWithStats()) || [];
            out.push('## Admin: students');
            for (const st of students.slice(0, 60)) {
                out.push(`### Student: ${st.name || st.email}`);
                out.push(`- ${Object.entries(st).filter(([k]) => !['password', 'id'].includes(k)).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join('; ').slice(0, 500)}`);
            }
            out.push('');
        }

        out.push(APP_GUIDE);
        return out.join('\n');
    }

    /** Top-k chunks for a question; the profile summary is always included. */
    async retrieve(userId, question, k = 6) {
        const { chunks, index } = await this.get(userId);
        const summary = chunks.find((c) => c.title === 'Profile summary');
        const ranked = bm25(index, tokenize(question))
            .filter((r) => r.score > 0 && chunks[r.i] !== summary)
            .slice(0, k)
            .map((r) => chunks[r.i]);
        return [summary, ...ranked].filter(Boolean);
    }
}

// ── Chunking + BM25 ──────────────────────────────────────────────────────

/** One chunk per "###" entry; "##" sections without sub-entries are one chunk each. */
export function chunkMarkdown(md) {
    const chunks = [];
    let section = '';
    let cur = null;
    const flush = () => { if (cur && cur.lines.length) chunks.push({ title: cur.title, section: cur.section, text: cur.lines.join('\n') }); };
    for (const line of md.split('\n')) {
        if (line.startsWith('## ')) {
            flush();
            section = line.slice(3).trim();
            cur = { title: section, section, lines: [line] };
        } else if (line.startsWith('### ')) {
            flush();
            cur = { title: line.slice(4).trim(), section, lines: [`## ${section}`, line] };
        } else if (cur && line.trim()) {
            cur.lines.push(line);
        }
    }
    flush();
    // The guide's ### subsections should stay together with their heading.
    return chunks.filter((c) => c.text.split('\n').length > 1);
}

const STOP = new Set('a an the is are was were be been my me i you your of to in on for and or with at by it its this that what which how do does did have has can could should would will about from as any all show tell give please'.split(' '));
export const tokenize = (s) => String(s).toLowerCase().replace(/[^a-z0-9%/ ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w));

function buildIndex(chunks) {
    const docs = chunks.map((c) => tokenize(`${c.title} ${c.section} ${c.text}`));
    const df = new Map();
    docs.forEach((d) => new Set(d).forEach((t) => df.set(t, (df.get(t) || 0) + 1)));
    const avgdl = docs.reduce((a, d) => a + d.length, 0) / Math.max(1, docs.length);
    return { docs, df, avgdl, N: docs.length };
}

function bm25({ docs, df, avgdl, N }, q, k1 = 1.4, b = 0.75) {
    return docs.map((d, i) => {
        const tf = new Map();
        d.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1));
        let score = 0;
        for (const t of new Set(q)) {
            const f = tf.get(t);
            if (!f) continue;
            const idf = Math.log(1 + (N - df.get(t) + 0.5) / (df.get(t) + 0.5));
            score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avgdl)));
        }
        return { i, score };
    }).sort((x, y) => y.score - x.score);
}
