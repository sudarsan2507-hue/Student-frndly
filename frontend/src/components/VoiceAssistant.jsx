import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import api from '../services/api';
import skillService from '../services/skillService';
import authService from '../services/authService';
import { parse, matchSkill, HELP_TEXT } from '../voice/commands';
import { hasNativeSTT, canRecord, listenNative, listenRecorded, openMic } from '../voice/stt';
import { speak, stopSpeaking, warmUp } from '../voice/tts';
import './VoiceAssistant.css';

/**
 * Global voice assistant: a mic orb on every page.
 *  - Navigation and app control (pages, skills, back, scroll, theme, log out)
 *    are handled locally by voice/commands.js. No key, works logged out.
 *  - Anything else, when logged in, goes to /api/assistant/ask, which answers
 *    from the user's own hidden dossier (server-side RAG + Groq) and may also
 *    return a page to open.
 *  - Replies are spoken (voice/tts.js) and shown in the panel. Typing works
 *    too, for quiet places and browsers without speech recognition.
 * Shortcut: Alt+V to talk, Esc to stop/close.
 */

const PAGE_NAMES = {
    '/dashboard': 'Dashboard', '/skills': 'Skills', '/knowledge': 'Knowledge', '/calendar': 'Calendar',
    '/messages': 'Messages', '/admin': 'Admin', '/login': 'Log in', '/signup': 'Sign up', '/check-in': 'Check-in',
};

export default function VoiceAssistant() {
    const navigate = useNavigate();
    const location = useLocation();
    const { user, logout } = useAuth() || {};
    const theme = useTheme();
    const loggedIn = !!user;
    const isAdmin = loggedIn && authService.getTokenRole?.() === 'admin';

    const [open, setOpen] = useState(false);
    const [phase, setPhase] = useState('idle'); // idle | listening | thinking | speaking
    const [interim, setInterim] = useState('');
    const [log, setLog] = useState([]);         // { role: 'user'|'assistant', text }
    const [note, setNote] = useState('');        // status / error line
    const [muted, setMuted] = useState(() => localStorage.getItem('sf-voice-muted') === '1');
    const [configured, setConfigured] = useState(null);
    const [draft, setDraft] = useState('');

    const orbRef = useRef(null);
    const mic = useRef(null);
    const listener = useRef(null);
    const raf = useRef(0);
    const skillsCache = useRef(null);
    const logEnd = useRef(null);
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    useEffect(() => { localStorage.setItem('sf-voice-muted', muted ? '1' : '0'); }, [muted]);
    useEffect(() => { logEnd.current?.scrollIntoView({ block: 'end' }); }, [log, interim]);
    useEffect(() => {
        if (!loggedIn) { setConfigured(null); skillsCache.current = null; return; }
        api.get('/assistant/status').then((r) => setConfigured(!!r.data?.data?.configured)).catch(() => setConfigured(false));
    }, [loggedIn]);

    const say = useCallback(async (text) => {
        setLog((l) => [...l.slice(-11), { role: 'assistant', text }]);
        if (muted) { setPhase('idle'); return; }
        setPhase('speaking');
        await speak(text);
        setPhase((p) => (p === 'speaking' ? 'idle' : p));
    }, [muted]);

    const stopMeter = () => {
        cancelAnimationFrame(raf.current);
        orbRef.current?.style.setProperty('--lvl', '0');
        mic.current?.close();
        mic.current = null;
    };

    const stopListening = useCallback(() => {
        listener.current?.stop();
        listener.current = null;
    }, []);

    const getSkills = async () => {
        if (!skillsCache.current) {
            // the service returns the API envelope { success, data: [...] }
            const r = await skillService.getUserSkills().catch(() => null);
            skillsCache.current = Array.isArray(r) ? r : Array.isArray(r?.data) ? r.data : [];
        }
        return skillsCache.current;
    };

    // ── Handle one utterance: local command first, then the assistant ──
    const handle = useCallback(async (raw) => {
        const text = String(raw || '').trim();
        setInterim('');
        if (!text) { setPhase('idle'); setNote("I didn't catch that. Try again."); return; }
        setNote('');
        setLog((l) => [...l.slice(-11), { role: 'user', text }]);

        const action = parse(text, { loggedIn, isAdmin });
        if (action) {
            switch (action.type) {
                case 'stop': stopSpeaking(); setPhase('idle'); return;
                case 'help': return say(HELP_TEXT);
                case 'navigate': navigate(action.to); return say(action.say);
                case 'back': navigate(-1); return say('Going back.');
                case 'forward': navigate(1); return say('Going forward.');
                case 'scroll': {
                    const el = document.scrollingElement || document.documentElement;
                    const by = { down: 0.8, up: -0.8 }[action.dir];
                    if (by) window.scrollBy({ top: by * window.innerHeight, behavior: reduced ? 'auto' : 'smooth' });
                    else window.scrollTo({ top: action.dir === 'top' ? 0 : el.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
                    setPhase('idle');
                    return;
                }
                case 'theme': {
                    const next = action.mode === 'toggle' ? (theme?.mode === 'dark' ? 'light' : 'dark') : action.mode;
                    theme?.setMode?.(next);
                    return say(next === 'dark' ? 'Dark mode on.' : 'Light mode on.');
                }
                case 'logout':
                    await say('Logging you out.');
                    await logout?.();
                    navigate('/login');
                    return;
                case 'skill': {
                    const skill = matchSkill(action.name, await getSkills());
                    if (skill) {
                        if (action.test) { navigate('/skills', { state: { startTestSkillId: skill.id } }); return say(`Starting a quick test on ${skill.name}.`); }
                        navigate(`/skills/${skill.id}`);
                        return say(`Here's ${skill.name}.`);
                    }
                    break; // not a skill name: let the assistant try
                }
                default: break;
            }
        }

        if (!loggedIn) {
            setPhase('idle');
            return say('Log in first and I can answer questions about your skills. You can still say "sign up" or "log in page".');
        }
        if (configured === false) {
            setPhase('idle');
            return say("Questions about your data aren't switched on yet. You can still move around by voice; say help for examples.");
        }
        setPhase('thinking');
        try {
            const history = log.slice(-6).map((h) => ({ role: h.role, content: h.text }));
            const res = await api.post('/assistant/ask', { text, page: PAGE_NAMES[location.pathname] || location.pathname, history });
            const { reply, navigate: to, startTestSkillId, changed } = res.data?.data || {};
            if (changed) {
                // The assistant added/scheduled/practised something: drop the
                // cached skill list and let open pages reload their data.
                skillsCache.current = null;
                window.dispatchEvent(new CustomEvent('sf:data-changed'));
            }
            if (startTestSkillId) navigate('/skills', { state: { startTestSkillId } });
            else if (to) navigate(to);
            await say(reply || "I couldn't find an answer to that.");
        } catch (err) {
            const status = err.response?.status;
            setPhase('idle');
            await say(status === 429 ? "I'm getting a lot of requests. Give it a few seconds and ask again."
                : status === 503 ? "Questions about your data aren't switched on yet."
                    : "I couldn't reach the assistant. Check your connection and try again.");
        }
    }, [loggedIn, isAdmin, configured, log, location.pathname, navigate, logout, say, theme, reduced]);

    // ── Listening ──
    const startListening = useCallback(async () => {
        stopSpeaking();
        setOpen(true);
        setNote('');
        setInterim('');
        warmUp();
        if (!hasNativeSTT && !(canRecord && loggedIn && configured)) {
            setNote(canRecord && !loggedIn
                ? 'This browser has no speech recognition. Log in to use voice here, or type below.'
                : "Voice input isn't available in this browser. Type below instead.");
            return;
        }
        try {
            mic.current = await openMic();
        } catch {
            setNote('Microphone blocked. Allow it for this site in the browser settings, or type below.');
            return;
        }
        setPhase('listening');
        const loop = () => {
            orbRef.current?.style.setProperty('--lvl', reduced ? '0' : mic.current?.level().toFixed(3));
            raf.current = requestAnimationFrame(loop);
        };
        loop();

        if (hasNativeSTT) {
            listener.current = listenNative({
                onInterim: setInterim,
                onFinal: (t) => { stopMeter(); handle(t); },
                onError: (code) => {
                    stopMeter();
                    setPhase('idle');
                    if (code === 'not-allowed' || code === 'service-not-allowed') setNote('Microphone blocked. Allow it for this site in the browser settings, or type below.');
                    else if (code === 'no-speech') setNote("I didn't hear anything. Tap the mic and try again.");
                    else if (code !== 'aborted') setNote("Speech recognition stopped. Tap the mic to try again.");
                },
                onEnd: () => { stopMeter(); setPhase((p) => (p === 'listening' ? 'idle' : p)); },
            });
        } else {
            const rec = listenRecorded(mic.current.stream, { level: () => mic.current?.level() ?? 0 });
            listener.current = rec;
            rec.done
                .then((t) => { stopMeter(); setPhase('thinking'); return handle(t); })
                .catch(() => { stopMeter(); setPhase('idle'); setNote("I couldn't transcribe that. Try again or type below."); });
        }
    }, [loggedIn, configured, handle, reduced]);

    const toggle = useCallback(() => {
        if (phase === 'listening') { stopListening(); return; }
        startListening();
    }, [phase, startListening, stopListening]);

    useEffect(() => {
        const onKey = (e) => {
            if (e.altKey && (e.key === 'v' || e.key === 'V')) { e.preventDefault(); toggle(); }
            else if (e.key === 'Escape' && open) { stopListening(); stopSpeaking(); setPhase('idle'); setOpen(false); }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [toggle, open, stopListening]);

    useEffect(() => () => { stopListening(); stopMeter(); stopSpeaking(); }, [stopListening]);

    const submitDraft = (e) => {
        e.preventDefault();
        const t = draft.trim();
        if (!t) return;
        setDraft('');
        stopSpeaking();
        handle(t);
    };

    const status = {
        listening: 'Listening',
        thinking: 'Working on it',
        speaking: 'Speaking',
        idle: loggedIn ? 'Ask about your skills, or say a page' : 'Say a page, like "sign up"',
    }[phase];

    return (
        <div className={`va-root ${loggedIn ? 'va-root--app' : ''}`}>
            <AnimatePresence>
                {open && (
                    <motion.section
                        className="va-panel"
                        role="dialog"
                        aria-label="Voice assistant"
                        initial={reduced ? false : { opacity: 0, y: 12, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97, transition: { duration: 0.16 } }}
                        transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    >
                        <header className="va-head">
                            <p className="va-status" aria-live="polite">{status}</p>
                            <div className="va-head-actions">
                                <button type="button" className="va-icon-btn" onClick={() => { setMuted((m) => !m); stopSpeaking(); }}
                                    aria-pressed={muted} aria-label={muted ? 'Turn spoken replies on' : 'Turn spoken replies off'} title={muted ? 'Spoken replies off' : 'Spoken replies on'}>
                                    {muted ? <IconMuted /> : <IconSpeaker />}
                                </button>
                                <button type="button" className="va-icon-btn" onClick={() => { stopListening(); stopSpeaking(); setPhase('idle'); setOpen(false); }} aria-label="Close voice assistant">
                                    <IconClose />
                                </button>
                            </div>
                        </header>

                        <div className="va-log">
                            {!log.length && !interim && (
                                <p className="va-empty">
                                    {loggedIn
                                        ? 'Try "what should I practise today?", "add a skill for TOC" or "schedule Python for tomorrow".'
                                        : 'Try "sign up" or "open the log in page". Log in to ask about your progress.'}
                                </p>
                            )}
                            {log.map((m, i) => (
                                <p key={i} className={`va-line va-line--${m.role}`}>{m.text}</p>
                            ))}
                            {interim && <p className="va-line va-line--user va-line--interim">{interim}</p>}
                            <span ref={logEnd} />
                        </div>

                        {note && <p className="va-note" role="status">{note}</p>}

                        <form className="va-form" onSubmit={submitDraft}>
                            <input
                                className="va-input"
                                value={draft}
                                onChange={(e) => setDraft(e.target.value)}
                                placeholder="Type a question or a page"
                                aria-label="Type a question or a page"
                            />
                            <button type="submit" className="va-send" disabled={!draft.trim()} aria-label="Send">
                                <IconSend />
                            </button>
                        </form>
                    </motion.section>
                )}
            </AnimatePresence>

            <button
                ref={orbRef}
                type="button"
                className={`va-orb va-orb--${phase}`}
                onClick={toggle}
                aria-label={phase === 'listening' ? 'Stop listening' : 'Talk to the assistant (Alt+V)'}
                aria-pressed={phase === 'listening'}
                title="Talk to the assistant (Alt+V)"
            >
                <span className="va-orb-ring" aria-hidden="true" />
                {phase === 'thinking' ? <span className="va-orb-dots" aria-hidden="true"><i /><i /><i /></span> : <IconMic />}
            </button>
        </div>
    );
}

/* Icons: same stroke style as the rest of the app's inline icons (24 grid, 1.8 stroke). */
const Svg = ({ children, size = 20 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const IconMic = () => <Svg size={22}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></Svg>;
const IconSpeaker = () => <Svg size={17}><path d="M11 5 6 9H3v6h3l5 4z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></Svg>;
const IconMuted = () => <Svg size={17}><path d="M11 5 6 9H3v6h3l5 4z" /><path d="m22 9-6 6" /><path d="m16 9 6 6" /></Svg>;
const IconClose = () => <Svg size={17}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></Svg>;
const IconSend = () => <Svg size={17}><path d="m22 2-7 20-4-9-9-4z" /><path d="M22 2 11 13" /></Svg>;
