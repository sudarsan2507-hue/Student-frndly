import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import calendarService from '../services/calendarService';
import skillService from '../services/skillService';
import PersonalNotes from '../components/PersonalNotes';
import './Calendar.css';

/**
 * Calendar: a range view in the style of a two-month date-range picker.
 *  - Quick ranges on the left, two months side by side (one on phones).
 *  - Click a day to start a range, click a later day to end it; a third click
 *    starts again. The selected range drives the agenda below it.
 *  - Days with planned practice or finished tests carry a small dot.
 *  - The bar under the months schedules practice on the range's first day.
 *  - Notes follow the last day you clicked.
 *
 * All dates are handled as local "YYYY-MM-DD" keys. The old page used
 * toISOString(), which is UTC, so in time zones ahead of UTC clicking the
 * 30th selected the 29th.
 */

const pad = (n) => String(n).padStart(2, '0');
const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
// API dates are either plain days ("2026-12-02") or timestamps (test completion).
const eventKey = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : keyOf(new Date(s)));
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfWeek = (d) => addDays(d, -((d.getDay() + 6) % 7)); // Monday
const fmtLong = (k) => fromKey(k).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const fmtDay = (k) => fromKey(k).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function presetRange(id, today) {
    const t = fromKey(today);
    switch (id) {
        case 'today': return [today, today];
        case 'week': return [keyOf(startOfWeek(t)), keyOf(addDays(startOfWeek(t), 6))];
        case 'next7': return [today, keyOf(addDays(t, 6))];
        case 'month': return [keyOf(new Date(t.getFullYear(), t.getMonth(), 1)), keyOf(new Date(t.getFullYear(), t.getMonth() + 1, 0))];
        case 'nextmonth': return [keyOf(new Date(t.getFullYear(), t.getMonth() + 1, 1)), keyOf(new Date(t.getFullYear(), t.getMonth() + 2, 0))];
        case 'past30': return [keyOf(addDays(t, -29)), today];
        default: return [today, today];
    }
}
const PRESETS = [
    { id: 'today', label: 'Today' },
    { id: 'week', label: 'This week' },
    { id: 'next7', label: 'Next 7 days' },
    { id: 'month', label: 'This month' },
    { id: 'nextmonth', label: 'Next month' },
    { id: 'past30', label: 'Past 30 days' },
];

/** 6x7 grid of keys for a month, Monday first, including spill-over days. */
function monthGrid(year, month) {
    const first = new Date(year, month, 1);
    const start = startOfWeek(first);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

function MonthView({ year, month, onPrev, onNext, range, focusDay, today, dots, onPick, onHover, hoverKey }) {
    const days = monthGrid(year, month);
    const [a, b] = range;
    const liveEnd = b || (hoverKey && hoverKey >= a ? hoverKey : a); // preview while picking the end
    const title = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    return (
        <div className="cal-month">
            <div className="cal-month-head">
                {onPrev ? <button type="button" className="cal-nav" onClick={onPrev} aria-label="Previous month"><Chevron dir="left" /></button> : <span className="cal-nav-spacer" />}
                <h2 className="cal-month-title">{title}</h2>
                {onNext ? <button type="button" className="cal-nav" onClick={onNext} aria-label="Next month"><Chevron dir="right" /></button> : <span className="cal-nav-spacer" />}
            </div>
            <div className="cal-grid" role="grid" aria-label={title}>
                {WEEKDAYS.map((w) => <span key={w} className="cal-wd" role="columnheader">{w}</span>)}
                {days.map((d) => {
                    const k = keyOf(d);
                    const outside = d.getMonth() !== month;
                    // Spill-over days from the neighbouring month never show the range;
                    // that month's own grid shows it.
                    const inRange = !outside && k >= a && k <= liveEnd;
                    const isStart = !outside && k === a, isEnd = !outside && k === liveEnd;
                    const dot = dots.get(k);
                    const cls = ['cal-day',
                        outside && 'is-outside',
                        inRange && 'in-range', isStart && 'is-start', isEnd && 'is-end',
                        k === today && 'is-today', !outside && k === focusDay && 'is-focus',
                        d.getDay() === 1 && 'row-start', d.getDay() === 0 && 'row-end'].filter(Boolean).join(' ');
                    return (
                        <button
                            key={k}
                            type="button"
                            className={cls}
                            onClick={() => onPick(k)}
                            onMouseEnter={() => onHover(k)}
                            aria-pressed={inRange}
                            aria-label={`${fmtLong(k)}${dot ? `, ${dot.label}` : ''}`}
                        >
                            <span className="cal-day-num">{d.getDate()}</span>
                            {dot && <span className={`cal-dot cal-dot--${dot.kind}`} aria-hidden="true" />}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

const Calendar = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const today = keyOf(new Date());
    const [events, setEvents] = useState([]);
    const [skills, setSkills] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [range, setRange] = useState(() => presetRange('next7', today));
    const [preset, setPreset] = useState('next7');
    const [picking, setPicking] = useState(false); // waiting for the range end
    const [hoverKey, setHoverKey] = useState(null);
    const [focusDay, setFocusDay] = useState(today);
    const [anchor, setAnchor] = useState(() => { const t = new Date(); return { y: t.getFullYear(), m: t.getMonth() }; });
    const [skillId, setSkillId] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [done, setDone] = useState('');
    const scheduleRef = useRef(null);

    const load = async () => {
        try {
            const [ev, sk] = await Promise.all([calendarService.getEvents(), skillService.getUserSkills()]);
            setEvents(ev.data || []);
            setSkills(sk.data || []);
            setError('');
        } catch {
            setError("Couldn't load your calendar. Check your connection and reload the page.");
        } finally {
            setLoading(false);
        }
    };
    useEffect(() => { load(); }, []);
    // The voice assistant can add/schedule/practise skills; refresh when it does.
    useEffect(() => {
        const onChange = () => load();
        window.addEventListener('sf:data-changed', onChange);
        return () => window.removeEventListener('sf:data-changed', onChange);
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // "Schedule" from the skills list arrives with { scheduleSkill }: pick tomorrow, preselect the skill.
    useEffect(() => {
        const s = location.state?.scheduleSkill;
        if (!s) return;
        const tomorrow = keyOf(addDays(new Date(), 1));
        setRange([tomorrow, tomorrow]); setPreset(null); setFocusDay(tomorrow); setSkillId(s.id);
        navigate(location.pathname, { replace: true, state: null });
        setTimeout(() => scheduleRef.current?.focus(), 50);
    }, [location.state]); // eslint-disable-line react-hooks/exhaustive-deps

    const dots = useMemo(() => {
        const m = new Map();
        for (const e of events) {
            const k = eventKey(e.date);
            const planned = e.type !== 'test' && e.status !== 'completed' && e.status !== 'cancelled';
            const prev = m.get(k);
            if (!prev || (planned && prev.kind !== 'planned')) m.set(k, { kind: planned ? 'planned' : 'done', label: planned ? 'practice planned' : 'activity logged' });
        }
        return m;
    }, [events]);

    const [a, b] = range;
    const end = b || a;
    const agenda = useMemo(() => {
        const inRange = events.filter((e) => { const k = eventKey(e.date); return k >= a && k <= end; });
        const byDay = new Map();
        for (const e of inRange) { const k = eventKey(e.date); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(e); }
        return [...byDay.entries()].sort(([x], [y]) => x.localeCompare(y));
    }, [events, a, end]);

    const pick = (k) => {
        setFocusDay(k);
        setPreset(null);
        setDone('');
        if (!picking || k < a) { setRange([k, null]); setPicking(true); }
        else { setRange([a, k]); setPicking(false); }
    };
    const choosePreset = (id) => {
        const r = presetRange(id, today);
        setRange(r); setPreset(id); setPicking(false); setFocusDay(r[0]); setDone('');
        const s = fromKey(r[0]); setAnchor({ y: s.getFullYear(), m: s.getMonth() });
    };
    const shiftMonth = (n) => setAnchor(({ y, m }) => { const d = new Date(y, m + n, 1); return { y: d.getFullYear(), m: d.getMonth() }; });
    const next = new Date(anchor.y, anchor.m + 1, 1);

    const schedule = async (e) => {
        e.preventDefault();
        if (!skillId) return;
        setSubmitting(true); setError('');
        try {
            await calendarService.scheduleSession(skillId, a);
            const name = skills.find((s) => s.id === skillId)?.name || 'Practice';
            setDone(`${name} is on your calendar for ${fmtDay(a)}.`);
            setSkillId('');
            await load();
        } catch (err) {
            setError(err.response?.data?.message || "Couldn't schedule that. Try again.");
        } finally {
            setSubmitting(false);
        }
    };
    const remove = async (id) => {
        try { await calendarService.deleteEvent(id); await load(); }
        catch { setError("Couldn't remove that item. Try again."); }
    };

    const rangeText = end === a ? fmtLong(a) : `${fmtLong(a)} to ${fmtLong(end)}`;

    return (
        <div className="cal-page">
            <header className="cal-head">
                <h1>Calendar</h1>
                <p>Plan practice before a skill slips, and see what you've already done.</p>
            </header>

            {error && <p className="cal-error" role="alert">{error}</p>}

            <section className="cal-picker" aria-label="Choose dates">
                <nav className="cal-presets" aria-label="Quick ranges">
                    {PRESETS.map((p) => (
                        <button key={p.id} type="button" className={`cal-preset ${preset === p.id ? 'is-active' : ''}`}
                            aria-pressed={preset === p.id} onClick={() => choosePreset(p.id)}>
                            {p.label}
                        </button>
                    ))}
                </nav>

                <div className="cal-months" onMouseLeave={() => setHoverKey(null)}>
                    {loading ? (
                        <div className="cal-months-skel" aria-hidden="true"><div className="sk" /><div className="sk" /></div>
                    ) : (
                        <>
                            <MonthView year={anchor.y} month={anchor.m} onPrev={() => shiftMonth(-1)} onNext={() => shiftMonth(1)}
                                range={[a, b]} focusDay={focusDay} today={today} dots={dots} onPick={pick} onHover={picking ? setHoverKey : () => {}} hoverKey={picking ? hoverKey : null} />
                            <div className="cal-month-second">
                                <MonthView year={next.getFullYear()} month={next.getMonth()} onNext={() => shiftMonth(1)}
                                    range={[a, b]} focusDay={focusDay} today={today} dots={dots} onPick={pick} onHover={picking ? setHoverKey : () => {}} hoverKey={picking ? hoverKey : null} />
                            </div>
                        </>
                    )}
                </div>

                <form className="cal-bar" onSubmit={schedule}>
                    <div className="cal-bar-dates" aria-live="polite">
                        <span className="cal-field">{fmtLong(a)}</span>
                        <span className="cal-field-sep" aria-hidden="true">to</span>
                        <span className={`cal-field ${picking && !b ? 'is-pending' : ''}`}>{picking && !b ? 'Pick an end day' : fmtLong(end)}</span>
                    </div>
                    <div className="cal-bar-actions">
                        <label className="cal-visually-hidden" htmlFor="cal-skill">Skill to practise</label>
                        <select id="cal-skill" ref={scheduleRef} className="cal-select" value={skillId} onChange={(e) => setSkillId(e.target.value)} disabled={!skills.length}>
                            <option value="">{skills.length ? 'Choose a skill' : 'Add a skill first'}</option>
                            {skills.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                        <button type="submit" className="btn btn-primary" disabled={!skillId || submitting}>
                            {submitting ? 'Scheduling' : `Schedule for ${fromKey(a).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`}
                        </button>
                    </div>
                </form>
                {done && <p className="cal-done" role="status">{done}</p>}
            </section>

            <div className="cal-lower">
                <section className="cal-agenda" aria-labelledby="cal-agenda-title">
                    <h2 id="cal-agenda-title">{rangeText}</h2>
                    {loading ? (
                        <div className="cal-agenda-skel"><div className="sk" /><div className="sk" /><div className="sk" /></div>
                    ) : agenda.length === 0 ? (
                        <p className="cal-empty">
                            Nothing here yet. Choose a skill above to plan practice on {fmtDay(a)}, or pick another range.
                        </p>
                    ) : (
                        <ol className="cal-days">
                            {agenda.map(([k, items]) => (
                                <li key={k} className="cal-agenda-day">
                                    <button type="button" className={`cal-agenda-date ${k === focusDay ? 'is-focus' : ''}`} onClick={() => setFocusDay(k)}>
                                        {k === today ? 'Today' : fmtDay(k)}
                                    </button>
                                    <ul className="cal-items">
                                        {items.map((e) => {
                                            const planned = e.type !== 'test' && e.status !== 'completed' && e.status !== 'cancelled';
                                            return (
                                                <li key={e.id} className="cal-item">
                                                    <span className={`cal-dot cal-dot--${planned ? 'planned' : 'done'}`} aria-hidden="true" />
                                                    <span className="cal-item-main">
                                                        {e.skillId ? <Link to={`/skills/${e.skillId}`} className="cal-item-title">{e.title}</Link> : <span className="cal-item-title">{e.title}</span>}
                                                        <span className="cal-item-meta">
                                                            {e.type === 'test' ? `Quick test${e.accuracy != null ? `, ${e.accuracy}% correct` : ''}`
                                                                : `${e.type === 'practice' ? 'Practice' : 'Planned practice'}${e.status && e.status !== 'pending' ? `, ${e.status}` : ''}`}
                                                        </span>
                                                    </span>
                                                    {e.type !== 'test' && k >= today && (
                                                        <button type="button" className="cal-item-remove" onClick={() => remove(e.id)} aria-label={`Remove ${e.title} on ${fmtDay(k)}`}>Remove</button>
                                                    )}
                                                </li>
                                            );
                                        })}
                                    </ul>
                                </li>
                            ))}
                        </ol>
                    )}
                </section>

                <aside className="cal-notes">
                    <PersonalNotes selectedDate={focusDay} />
                </aside>
            </div>
        </div>
    );
};

function Chevron({ dir }) {
    return (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {dir === 'left' ? <path d="m15 18-6-6 6-6" /> : <path d="m9 18 6-6-6-6" />}
        </svg>
    );
}

export default Calendar;
