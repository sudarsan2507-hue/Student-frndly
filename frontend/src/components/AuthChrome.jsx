import React from 'react';
import { motion } from 'framer-motion';

/**
 * Shared pieces for the auth pages (Login, Signup), which both sit on the
 * full-screen LoginHero.
 *
 * Card entrance, in the hero's visual language: the card is revealed top to
 * bottom behind a bright accent line (like the tile-flip wave), then its
 * contents rise in one after another. Plays once per mount; Replay remounts.
 */
export const EASE_OUT = [0.16, 1, 0.3, 1];

export const CARD_REVEAL = {
    hidden: { clipPath: 'inset(0% 0% 100% 0% round 20px)', y: 14 },
    show: {
        clipPath: 'inset(0% 0% 0% 0% round 20px)', y: 0,
        transition: { duration: 0.8, ease: EASE_OUT, delayChildren: 0.18, staggerChildren: 0.07 },
    },
};

export const CARD_ITEM = {
    hidden: { opacity: 0, y: 12 },
    show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: EASE_OUT } },
};

/** Bright accent line riding the leading edge of a CARD_REVEAL (styled by .lr-sweep). */
export function SweepLine() {
    return (
        <motion.span
            className="lr-sweep"
            aria-hidden="true"
            initial={{ y: '-100%', opacity: 1 }}
            animate={{ y: '0%', opacity: [1, 1, 0] }}
            transition={{ duration: 0.8, ease: EASE_OUT, opacity: { duration: 1.1, times: [0, 0.7, 1] } }}
        />
    );
}

/** "Replay intro" pill (styled by .lr-replay; icon-only on narrow screens). */
export function ReplayButton({ onClick }) {
    return (
        <button type="button" className="lr-replay" aria-label="Replay intro" onClick={onClick}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /></svg>
            <span className="lr-replay-label">Replay intro</span>
        </button>
    );
}

/** True when the OS asks for reduced motion (the hero renders static then, so there is nothing to replay). */
export const osPrefersReducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
