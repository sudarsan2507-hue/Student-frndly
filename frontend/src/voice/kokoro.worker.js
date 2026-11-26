/* Kokoro-82M text-to-speech in a Web Worker (kokoro-js, Apache-2.0).
 * The ONNX model (~86 MB, q8) downloads from the Hugging Face CDN on first
 * use and is then cached by the browser. Runs on WebGPU when available.
 *   in:  { type: 'load', device }  |  { type: 'speak', id, text, voice }
 *   out: { type: 'ready' } | { type: 'audio', id, audio: Float32Array, rate } | { type: 'error', id?, message }
 */
import { KokoroTTS } from 'kokoro-js';

let tts = null;

self.onmessage = async (e) => {
    const msg = e.data;
    try {
        if (msg.type === 'load') {
            tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', {
                dtype: msg.device === 'webgpu' ? 'fp32' : 'q8',
                device: msg.device,
            });
            self.postMessage({ type: 'ready' });
        } else if (msg.type === 'speak') {
            if (!tts) throw new Error('not loaded');
            const out = await tts.generate(msg.text, { voice: msg.voice || 'af_heart' });
            self.postMessage({ type: 'audio', id: msg.id, audio: out.audio, rate: out.sampling_rate }, [out.audio.buffer]);
        }
    } catch (err) {
        self.postMessage({ type: 'error', id: msg.id, message: String(err?.message || err) });
    }
};
