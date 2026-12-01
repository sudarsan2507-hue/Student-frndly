// Vercel serverless entry: vercel.json rewrites /api/<path> to
// /api?__path=<path>; restore the original URL and hand the request to the
// Express app in backend/ (its routes start with /api).
import app, { ready } from '../backend/src/server.js';

export default async function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.searchParams.get('__path');
    if (p !== null) {
        url.searchParams.delete('__path');
        const q = url.searchParams.toString();
        req.url = `/api/${p}${q ? `?${q}` : ''}`;
    }
    await ready;
    return app(req, res);
}
