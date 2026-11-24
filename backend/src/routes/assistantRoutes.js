import express from 'express';

/**
 * /api/assistant: voice/text assistant. All routes need a logged-in user;
 * every answer is built only from that user's own dossier.
 *
 *   GET  /status      -> { configured }  (is GROQ_API_KEY set?)
 *   POST /ask         { text, page, history } -> { reply, navigate }
 *   POST /transcribe  raw audio body (audio/*) -> { text }   (Groq Whisper)
 */

// Small per-user rate limit, so one client can't burn the shared Groq quota.
function perUserLimiter(max, windowMs) {
    const hits = new Map();
    return (req, res, next) => {
        const now = Date.now();
        const list = (hits.get(req.user.id) || []).filter((t) => now - t < windowMs);
        if (list.length >= max) {
            return res.status(429).json({ success: false, message: 'Too many requests, slow down a little.' });
        }
        list.push(now);
        hits.set(req.user.id, list);
        if (hits.size > 5000) hits.clear();
        next();
    };
}

const createAssistantRoutes = (assistantService, authMiddleware) => {
    const router = express.Router();
    router.use(authMiddleware.authenticateToken);
    const limit = perUserLimiter(20, 60 * 1000);

    router.get('/status', (req, res) => {
        res.json({ success: true, data: { configured: assistantService.configured } });
    });

    router.post('/ask', limit, async (req, res, next) => {
        try {
            const { text, page, history } = req.body || {};
            const out = await assistantService.ask(req.user, text, {
                page: typeof page === 'string' ? page.slice(0, 80) : '',
                history: Array.isArray(history) ? history : [],
            });
            res.json({ success: true, data: out });
        } catch (err) {
            if (err.status) return res.status(err.status).json({ success: false, message: err.message });
            next(err);
        }
    });

    router.post(
        '/transcribe',
        limit,
        express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '8mb' }),
        async (req, res, next) => {
            try {
                if (!req.body || !req.body.length) return res.status(400).json({ success: false, message: 'No audio received' });
                const text = await assistantService.transcribe(req.body, req.headers['content-type'] || 'audio/webm');
                res.json({ success: true, data: { text } });
            } catch (err) {
                if (err.status) return res.status(err.status).json({ success: false, message: err.message });
                next(err);
            }
        },
    );

    return router;
};

export default createAssistantRoutes;
