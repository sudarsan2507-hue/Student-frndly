// Vercel serverless entry: every /api/* request goes to the Express app in
// backend/. The app's routes already start with /api, and req.url keeps the
// original path, so Express routes it as usual.
import app, { ready } from '../backend/src/server.js';

export default async function handler(req, res) {
    await ready;
    return app(req, res);
}
