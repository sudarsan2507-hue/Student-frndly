/**
 * Text to speech.
 *  - Neural voice: Kokoro-82M in a Web Worker (kokoro.worker.js), only on
 *    desktop browsers with WebGPU and enough memory. On phones the model
 *    can crash the tab, and on CPU-only WASM it runs slower than real time.
 *    It loads in the background on first use; until it's ready (or if it
 *    fails), replies use the browser's built-in voice.
 *  - Built-in voice: speechSynthesis, available in every major browser.
 */

const isMobile = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const neuralCapable = typeof window !== 'undefined' && !!navigator.gpu && !isMobile && (navigator.deviceMemory ?? 8) >= 4;

let worker = null, ready = false, failed = false, seq = 0, ctx = null, current = null;
const pending = new Map();

function ensureWorker() {
    if (!neuralCapable || worker || failed) return;
    worker = new Worker(new URL('./kokoro.worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'ready') ready = true;
        else if (m.type === 'audio') pending.get(m.id)?.resolve(m);
        else if (m.type === 'error') {
            if (m.id != null) pending.get(m.id)?.reject(new Error(m.message));
            else { failed = true; worker.terminate(); worker = null; }
        }
        if (m.id != null && m.type !== 'ready') pending.delete(m.id);
    };
    worker.onerror = () => { failed = true; worker?.terminate(); worker = null; };
    worker.postMessage({ type: 'load', device: 'webgpu' });
}

/** Start fetching the neural voice early (e.g. when the panel opens). */
export const warmUp = () => ensureWorker();
export const voiceKind = () => (ready ? 'neural' : 'built-in');

function speakBuiltIn(text) {
    return new Promise((resolve) => {
        const synth = window.speechSynthesis;
        if (!synth) return resolve();
        synth.cancel();
        const u = new SpeechSynthesisUtterance(text);
        const voices = synth.getVoices();
        const lang = (navigator.language || 'en').slice(0, 2);
        u.voice = voices.find((v) => v.lang.startsWith(lang) && /natural|neural|google|samantha|aria|jenny/i.test(v.name))
            || voices.find((v) => v.lang.startsWith(lang)) || null;
        u.rate = 1.03;
        u.onend = u.onerror = () => resolve();
        synth.speak(u);
    });
}

async function speakNeural(text) {
    const id = ++seq;
    const msg = await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ type: 'speak', id, text });
    });
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    const buf = ctx.createBuffer(1, msg.audio.length, msg.rate);
    buf.copyToChannel(msg.audio, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    current = src;
    await new Promise((resolve) => { src.onended = resolve; src.start(); });
    current = null;
}

/** Speak and resolve when finished. Never throws. */
export async function speak(text, { muted = false } = {}) {
    if (muted || !text) return;
    ensureWorker();
    if (ready && worker) {
        try { return await speakNeural(text); } catch { /* fall through to built-in */ }
    }
    return speakBuiltIn(text);
}

export function stopSpeaking() {
    window.speechSynthesis?.cancel();
    try { current?.stop(); } catch { /* not playing */ }
    current = null;
}
