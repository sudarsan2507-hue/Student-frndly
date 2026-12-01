import crypto from 'crypto';
import AuthService from '../services/authService.js';

/**
 * Authentication middleware
 * Validates JWT tokens and protects routes
 */
const createAuthMiddleware = (storage) => {
    const authService = new AuthService(storage);

    /**
     * Verify JWT token from Authorization header
     * Attaches decoded user info to req.user
     */
    const authenticateToken = (req, res, next) => {
        const authHeader = req.headers['authorization'];
        const token = authHeader && authHeader.split(' ')[1]; // Extract "Bearer TOKEN"

        if (!token) {
            return res.status(401).json({
                success: false,
                message: 'Access token is required'
            });
        }

        const decoded = authService.verifyToken(token);

        if (!decoded) {
            return res.status(403).json({
                success: false,
                message: 'Invalid or expired token'
            });
        }

        // Attach user info to request
        req.user = decoded;

        // Serverless (Vercel): each instance has its own temporary copy of the
        // database, so an account created on one instance (e.g. a Google
        // sign-up) is missing on another, and its requests fail with "User not
        // found". The token is signed by us, so restore a minimal account from
        // its claims. Never done on persistent storage.
        if (process.env.VERCEL && decoded?.id && storage.findUserById && storage.createUser) {
            Promise.resolve(storage.findUserById(decoded.id))
                .then((u) => u || storage.createUser({
                    id: decoded.id,
                    email: decoded.email,
                    name: String(decoded.email || '').split('@')[0],
                    password: crypto.randomUUID(),
                    role: decoded.role === 'admin' ? 'admin' : 'student',
                    status: 'approved',
                }))
                .then(() => next(), () => next());
            return;
        }
        next();
    };

    return { authenticateToken };
};

export default createAuthMiddleware;
