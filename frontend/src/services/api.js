import axios from 'axios';

// Local dev: relative '/api', proxied to localhost:3000 by Vite (see
// vite.config.js) — no env var needed. Production (Vercel): the static
// frontend has no backend of its own, so VITE_API_URL must point at the
// deployed backend's full API path (e.g.
// https://student-frndly-backend.onrender.com/api — matches
// frontend/.env.example, which already documented this convention).
// Falls back to '/api' if unset, which is only correct when a backend is
// actually reachable at that same origin.
// A deployed build can never reach "localhost": if the configured URL points
// there (a leftover local value in the host's env settings), use this site's
// own /api, which is where the Vercel deployment serves the backend
// (api/[...slug].mjs).
const configured = import.meta.env.VITE_API_URL;
const API_BASE_URL = configured && !(import.meta.env.PROD && /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(configured))
    ? configured
    : '/api';

/**
 * Axios instance with authentication interceptors
 */
const api = axios.create({
    baseURL: API_BASE_URL,
    headers: {
        'Content-Type': 'application/json'
    }
});

/**
 * Request interceptor - Attach JWT token to all requests
 */
api.interceptors.request.use(
    (config) => {
        const token = localStorage.getItem('authToken');

        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }

        return config;
    },
    (error) => {
        return Promise.reject(error);
    }
);

/**
 * Response interceptor - Handle 401 errors
 */
api.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response?.status === 401) {
            // Token expired or invalid, clear auth data
            localStorage.removeItem('authToken');
            localStorage.removeItem('user');

            // Redirect to login if not already there
            if (window.location.pathname !== '/login') {
                window.location.href = '/login';
            }
        }

        return Promise.reject(error);
    }
);

export default api;
