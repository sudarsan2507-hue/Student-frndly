/**
 * Local voice commands: navigation and app control that never leave the
 * browser and work without the Groq key or even being logged in.
 * Anything this doesn't recognise goes to the assistant (/api/assistant/ask).
 *
 * parse(text, { loggedIn, isAdmin }) -> action | null
 *   { type: 'navigate', to, say }
 *   { type: 'back' } | { type: 'forward' }
 *   { type: 'scroll', dir: 'up'|'down'|'top'|'bottom' }
 *   { type: 'logout' } | { type: 'theme', mode: 'dark'|'light'|'toggle' }
 *   { type: 'help' } | { type: 'stop' }
 *   { type: 'skill', name, test }   (resolved against the user's skills by the caller)
 */

const NAV = [
    { to: '/dashboard', words: ['dashboard', 'home', 'home page', 'overview', 'main page'], say: 'Opening your dashboard.', auth: true },
    { to: '/skills', words: ['skills', 'skill list', 'my skills', 'all skills'], say: 'Here are your skills.', auth: true },
    { to: '/knowledge', words: ['knowledge', 'knowledge tracker', 'retention', 'topics'], say: 'Opening the knowledge tracker.', auth: true },
    { to: '/calendar', words: ['calendar', 'schedule', 'my schedule', 'planner'], say: 'Opening your calendar.', auth: true },
    { to: '/messages', words: ['messages', 'inbox', 'my messages', 'notifications'], say: 'Opening your messages.', auth: true },
    { to: '/check-in', words: ['check in', 'check-in', 'quick check'], say: 'Opening the check-in.', auth: true },
    { to: '/admin', words: ['admin', 'admin dashboard', 'admin panel'], say: 'Opening the admin dashboard.', auth: true, admin: true },
    { to: '/signup', words: ['sign up', 'signup', 'create account', 'create an account', 'register', 'new account'], say: 'Opening sign up.' },
    { to: '/login', words: ['log in page', 'login page', 'sign in page', 'go to login', 'go to log in'], say: 'Opening the log in page.' },
];

const norm = (s) => ` ${String(s).toLowerCase().replace(/[^a-z0-9' -]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
const has = (t, ...ws) => ws.some((w) => t.includes(` ${w} `));
const GO = /\b(go to|go|open|show( me)?|take me to|navigate to|switch to|bring up|pull up|view|see)\b/;

export function parse(text, { loggedIn = false, isAdmin = false } = {}) {
    const t = norm(text);
    if (!t.trim()) return null;

    const short = t.trim().split(' ').length <= 4; // "go back", "scroll down", not "how do I get my skills back up"
    if (/^ (stop|cancel|never ?mind|be quiet|shut up|quiet) $/.test(t)) return { type: 'stop' };
    if (has(t, 'help', 'what can i say', 'what can you do', 'commands')) return { type: 'help' };
    if (has(t, 'go back', 'previous page')) return { type: 'back' };
    if (has(t, 'go forward', 'next page')) return { type: 'forward' };
    if (has(t, 'scroll to top', 'top of the page', 'go to top')) return { type: 'scroll', dir: 'top' };
    if (has(t, 'scroll to bottom', 'bottom of the page', 'go to bottom')) return { type: 'scroll', dir: 'bottom' };
    if (has(t, 'scroll down', 'page down')) return { type: 'scroll', dir: 'down' };
    if (has(t, 'scroll up', 'page up')) return { type: 'scroll', dir: 'up' };
    if (has(t, 'log out', 'logout', 'sign out', 'signout', 'log me out')) return loggedIn ? { type: 'logout' } : null;
    if (has(t, 'dark mode', 'dark theme', 'night mode')) return { type: 'theme', mode: 'dark' };
    if (has(t, 'light mode', 'light theme', 'day mode')) return { type: 'theme', mode: 'light' };
    if (has(t, 'toggle theme', 'switch theme', 'change theme')) return { type: 'theme', mode: 'toggle' };

    // "test me on python", "start a test for react", "open spanish vocabulary"
    const testM = t.match(/\b(?:test me on|quiz me on|start (?:a )?(?:quick )?test (?:on|for)|test (?:on|for)|take (?:a )?test (?:on|for))\s+(.+?)\s*$/);
    if (testM && loggedIn) return { type: 'skill', name: testM[1], test: true };

    // Page navigation. Only on a short, command-like utterance, so questions
    // like "how many skills are at risk" go to the assistant instead.
    const words = t.trim().split(' ').length;
    const looksLikeCommand = GO.test(t) || words <= 3;
    if (looksLikeCommand) {
        for (const n of NAV) {
            if (n.admin && !isAdmin) continue;
            if (n.auth && !loggedIn) continue;
            if (n.words.some((w) => t.includes(` ${w} `))) return { type: 'navigate', to: n.to, say: n.say };
        }
        if (!loggedIn && has(t, 'log in', 'login', 'sign in')) return { type: 'navigate', to: '/login', say: 'Opening the log in page.' };
    }

    // Bare one-word controls, only after page names had their chance
    // ("sign up" is a page, "up" alone scrolls).
    if (short && has(t, 'back')) return { type: 'back' };
    if (short && has(t, 'forward')) return { type: 'forward' };
    if (short && has(t, 'down', 'lower')) return { type: 'scroll', dir: 'down' };
    if (short && has(t, 'up', 'higher')) return { type: 'scroll', dir: 'up' };

    // "open <skill name>" -> resolve against the user's skills
    const openM = t.match(/\b(?:open|show(?: me)?|go to|take me to|pull up)\s+(?:my\s+)?(.+?)(?:\s+skill)?\s*$/);
    if (openM && loggedIn) return { type: 'skill', name: openM[1], test: false };

    return null;
}

/** Best fuzzy match of a spoken name against skill names (token overlap), or null. */
export function matchSkill(spoken, skills) {
    const toks = norm(spoken).trim().split(' ').filter((w) => w.length > 1);
    let best = null;
    for (const s of skills || []) {
        const name = norm(s.name).trim();
        const nt = name.split(' ');
        const hit = toks.filter((w) => nt.some((n) => n.startsWith(w) || w.startsWith(n))).length;
        const score = hit / Math.max(nt.length, toks.length) + (name.includes(norm(spoken).trim()) ? 1 : 0);
        if (hit && (!best || score > best.score)) best = { skill: s, score };
    }
    return best && best.score >= 0.34 ? best.skill : null;
}

export const HELP_TEXT = 'Say a page, like "open my calendar" or "go to skills". Say "open" and a skill name to see it, or "test me on" a skill. Say "go back", "scroll down", "dark mode" or "log out". Ask about your progress, like "what should I practise today?", or ask me to do things: "add a skill for TOC", "schedule Python for tomorrow", "I practised React today".';
