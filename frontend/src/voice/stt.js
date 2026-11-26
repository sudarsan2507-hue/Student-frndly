import api from '../services/api';

/**
 * Speech to text.
 *  1. Web Speech API (Chrome, Edge, Safari incl. iOS): live interim text, no key.
 *  2. Fallback (e.g. Firefox): record with MediaRecorder until the user stops
 *     or goes quiet, then transcribe server-side with Groq Whisper
 *     (/api/assistant/transcribe, needs login + GROQ_API_KEY).
 */

const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
export const hasNativeSTT = !!SR;
export const canRecord = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder !== 'undefined';

/** Returns { stop() }. Callbacks: onInterim(text), onFinal(text), onError(code), onEnd(). */
export function listenNative({ onInterim, onFinal, onError, onEnd, lang = navigator.language || 'en-US' }) {
    const rec = new SR();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
            const r = e.results[i];
            if (r.isFinal) finalText += r[0].transcript;
            else interim += r[0].transcript;
        }
        onInterim?.((finalText + interim).trim());
    };
    rec.onerror = (e) => onError?.(e.error || 'error');
    rec.onend = () => { if (finalText.trim()) onFinal?.(finalText.trim()); onEnd?.(); };
    rec.start();
    return { stop: () => { try { rec.stop(); } catch { /* already stopped */ } } };
}

/**
 * Record from an existing mic stream, stop on silence (or after maxMs), then
 * transcribe on the server. Returns { stop(), done: Promise<string> }.
 */
export function listenRecorded(stream, { level, maxMs = 12000, silenceMs = 1400 } = {}) {
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const parts = [];
    rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
    let quietSince = 0, spoke = false, timer = 0;
    const started = Date.now();
    const tick = () => {
        const l = level?.() ?? 0;
        if (l > 0.06) { spoke = true; quietSince = 0; } else if (spoke && !quietSince) quietSince = Date.now();
        if ((spoke && quietSince && Date.now() - quietSince > silenceMs) || Date.now() - started > maxMs) stop();
        else timer = requestAnimationFrame(tick);
    };
    const stop = () => { cancelAnimationFrame(timer); if (rec.state !== 'inactive') rec.stop(); };
    const done = new Promise((resolve, reject) => {
        rec.onstop = async () => {
            try {
                const blob = new Blob(parts, { type: rec.mimeType || 'audio/webm' });
                if (!spoke || blob.size < 2000) return resolve('');
                const res = await api.post('/assistant/transcribe', blob, { headers: { 'Content-Type': blob.type.split(';')[0] } });
                resolve(res.data?.data?.text || '');
            } catch (err) { reject(err); }
        };
    });
    rec.start(250);
    timer = requestAnimationFrame(tick);
    return { stop, done };
}

/** Mic level meter (0..1) for the orb ring. Returns { level(), stream, close() }. */
export async function openMic() {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    return {
        stream,
        level: () => {
            an.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
            return Math.min(1, Math.sqrt(sum / buf.length) * 4);
        },
        close: () => { stream.getTracks().forEach((t) => t.stop()); ctx.close().catch(() => {}); },
    };
}
