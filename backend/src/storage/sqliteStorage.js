import fsSync from 'fs';
import Database from 'better-sqlite3';
import LibsqlDatabase from 'libsql';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';
import crypto from 'crypto';
import DataAccess from './dataAccess.js';
import logger from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Persistent database: when TURSO_DATABASE_URL is set, every instance talks
// to the same hosted database (Turso) through `libsql`, which has the same
// synchronous API as better-sqlite3. Rows from libsql carry an extra
// `_metadata` field; strip it so it never reaches API responses.
// Read lazily: ES imports run before server.js calls dotenv.config().
const tursoUrl = () => process.env.TURSO_DATABASE_URL;
const strip = (row) => {
    if (row && typeof row === 'object' && '_metadata' in row) { const { _metadata, ...rest } = row; return rest; }
    return row;
};
function openTurso() {
    const db = new LibsqlDatabase(tursoUrl(), { authToken: process.env.TURSO_AUTH_TOKEN });
    return {
        prepare(sql) {
            // libsql's remote mode doesn't bind named parameters (@name), which
            // the storage code uses throughout: rewrite them to positional ?
            // and pass the object's values in placeholder order.
            const names = [];
            const text = sql.replace(/[@:$]([A-Za-z_][A-Za-z0-9_]*)/g, (_, n) => { names.push(n); return '?'; });
            const st = db.prepare(text);
            const args = (a) => (names.length && a.length === 1 && a[0] && typeof a[0] === 'object' && !Array.isArray(a[0])
                ? names.map((n) => (a[0][n] === undefined ? null : a[0][n]))
                : a);
            return {
                get: (...a) => strip(st.get(...args(a))),
                all: (...a) => st.all(...args(a)).map(strip),
                run: (...a) => st.run(...args(a)),
            };
        },
        exec: (sql) => db.exec(sql),
        pragma: (p) => { try { return db.pragma(p); } catch { return []; } },
        transaction: (fn) => db.transaction(fn),
    };
}

// On Vercel (serverless) the deployment is read-only except /tmp: copy the
// committed demo database there on cold start. Data written there lasts only
// as long as the function instance (fine for the public demo).
const BUNDLED_DB = path.join(__dirname, '../../data/app.db');
const DB_PATH = process.env.VERCEL ? '/tmp/sf-data/app.db' : BUNDLED_DB;
if (process.env.VERCEL && !tursoUrl() && !fsSync.existsSync(DB_PATH)) {
    fsSync.mkdirSync('/tmp/sf-data', { recursive: true });
    for (const ext of ['', '-wal', '-shm']) {
        if (fsSync.existsSync(BUNDLED_DB + ext)) fsSync.copyFileSync(BUNDLED_DB + ext, DB_PATH + ext);
    }
}
const DATA_DIR = path.join(__dirname, '../../data');

/**
 * SQLite storage implementation using better-sqlite3.
 * Implements the full DataAccess interface.
 * Automatically migrates existing JSON data on first run.
 */
class SQLiteStorage extends DataAccess {
    constructor() {
        super();
        this.db = null;
        this.initialized = false;
    }

    // ─────────────────────────────────────────────────────────
    //  INITIALIZATION
    // ─────────────────────────────────────────────────────────

    async initialize() {
        if (this.initialized) return;

        // Open (or create) the database file
        const TURSO_URL = tursoUrl();
        this.db = TURSO_URL ? openTurso() : new Database(DB_PATH);

        // Enable WAL mode for better concurrency and performance (local file only)
        if (!TURSO_URL) this.db.pragma('journal_mode = WAL');
        this.db.pragma('foreign_keys = ON');

        // Create all tables
        this._createTables();

        // Migrate existing JSON data if tables are empty
        await this._migrateJsonData();

        // Ensure status column exists for older DBs (idempotent migration)
        try {
            this.db.exec(`ALTER TABLE users ADD COLUMN status TEXT DEFAULT 'approved'`);
            this.db.exec(`UPDATE users SET status = 'approved' WHERE status IS NULL`);
        } catch (e) { /* Column already exists — safe to ignore */ }

        this.initialized = true;
        logger.info(TURSO_URL ? 'Database initialized (Turso)' : `SQLite database initialized at ${DB_PATH}`);
    }

    _createTables() {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS users (
                id        TEXT PRIMARY KEY,
                email     TEXT UNIQUE NOT NULL,
                password  TEXT NOT NULL,
                name      TEXT,
                role      TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'admin')),
                status    TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
                createdAt TEXT,
                updatedAt TEXT
            );

            CREATE TABLE IF NOT EXISTS skills (
                id                      TEXT PRIMARY KEY,
                userId                  TEXT NOT NULL,
                name                    TEXT NOT NULL,
                category                TEXT DEFAULT 'General',
                initialProficiency      REAL DEFAULT 50 CHECK (initialProficiency >= 0 AND initialProficiency <= 100),
                lastPracticedAt         TEXT,
                halfLife                REAL DEFAULT 7 CHECK (halfLife > 0),
                baseDecayRate           REAL DEFAULT 0.1 CHECK (baseDecayRate >= 0),
                adaptiveDecayMultiplier REAL DEFAULT 1.0 CHECK (adaptiveDecayMultiplier >= 0),
                createdAt               TEXT,
                updatedAt               TEXT,
                FOREIGN KEY (userId) REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS quick_tests (
                id                     TEXT PRIMARY KEY,
                skillId                TEXT NOT NULL,
                userId                 TEXT NOT NULL,
                skillName              TEXT,
                questions              TEXT,
                answers                TEXT,
                score                  REAL,
                accuracy               REAL CHECK (accuracy IS NULL OR (accuracy >= 0 AND accuracy <= 100)),
                totalTime              REAL,
                averageTimePerQuestion REAL,
                responseTime           REAL,
                confidence             TEXT,
                completedAt            TEXT,
                createdAt              TEXT,
                FOREIGN KEY (skillId) REFERENCES skills(id),
                FOREIGN KEY (userId)  REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS calendar_events (
                id        TEXT PRIMARY KEY,
                userId    TEXT NOT NULL,
                skillId   TEXT,
                date      TEXT NOT NULL,
                type      TEXT NOT NULL CHECK (type IN ('practice', 'scheduled', 'test')),
                status    TEXT CHECK (status IS NULL OR status IN ('pending', 'completed', 'cancelled')),
                createdAt TEXT,
                FOREIGN KEY (userId) REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS personal_notes (
                id        TEXT PRIMARY KEY,
                userId    TEXT NOT NULL,
                date      TEXT NOT NULL,
                content   TEXT NOT NULL,
                createdAt TEXT,
                updatedAt TEXT,
                FOREIGN KEY (userId) REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS messages (
                id          TEXT PRIMARY KEY,
                fromUserId  TEXT NOT NULL,
                toUserId    TEXT NOT NULL,
                type        TEXT DEFAULT 'tip' CHECK (type IN ('tip', 'meeting', 'alert', 'feedback', 'announcement')),
                subject     TEXT,
                content     TEXT NOT NULL,
                meetingDate TEXT,
                isRead      INTEGER DEFAULT 0 CHECK (isRead IN (0, 1)),
                createdAt   TEXT,
                FOREIGN KEY (fromUserId) REFERENCES users(id),
                FOREIGN KEY (toUserId)   REFERENCES users(id)
            );

            CREATE TABLE IF NOT EXISTS admin_audit_log (
                id        TEXT PRIMARY KEY,
                adminId   TEXT NOT NULL,
                action    TEXT NOT NULL,
                targetId  TEXT,
                details   TEXT,
                createdAt TEXT NOT NULL,
                FOREIGN KEY (adminId) REFERENCES users(id)
            );

            CREATE INDEX IF NOT EXISTS idx_skills_userId         ON skills(userId);
            CREATE INDEX IF NOT EXISTS idx_quick_tests_userId    ON quick_tests(userId);
            CREATE INDEX IF NOT EXISTS idx_quick_tests_skillId   ON quick_tests(skillId);
            CREATE INDEX IF NOT EXISTS idx_calendar_userId       ON calendar_events(userId);
            CREATE INDEX IF NOT EXISTS idx_notes_userId          ON personal_notes(userId);
            CREATE INDEX IF NOT EXISTS idx_messages_toUserId     ON messages(toUserId);
            CREATE INDEX IF NOT EXISTS idx_messages_fromUserId   ON messages(fromUserId);
            CREATE INDEX IF NOT EXISTS idx_audit_adminId         ON admin_audit_log(adminId);
        `);
    }

    async _migrateJsonData() {
        // Migrate Users
        const userCount = this.db.prepare('SELECT COUNT(*) as c FROM users').get().c;
        if (userCount === 0) {
            try {
                const usersPath = path.join(DATA_DIR, 'users.json');
                const usersRaw = await fs.readFile(usersPath, 'utf-8');
                const users = JSON.parse(usersRaw);
                const insertUser = this.db.prepare(`
                    INSERT OR IGNORE INTO users (id, email, password, name, role, createdAt, updatedAt)
                    VALUES (@id, @email, @password, @name, @role, @createdAt, @updatedAt)
                `);
                const insertMany = this.db.transaction((rows) => {
                    for (const u of rows) insertUser.run({
                        id: u.id || crypto.randomUUID(),
                        email: u.email,
                        password: u.password,
                        name: u.name || null,
                        role: u.role || 'student',
                        createdAt: u.createdAt || new Date().toISOString(),
                        updatedAt: u.updatedAt || new Date().toISOString()
                    });
                });
                insertMany(users);
                logger.info(`Migrated ${users.length} users from users.json`);
            } catch (e) {
                logger.info('No users.json found to migrate, starting fresh.');
            }
        }

        // Migrate Skills
        const skillCount = this.db.prepare('SELECT COUNT(*) as c FROM skills').get().c;
        if (skillCount === 0) {
            try {
                const skillsRaw = await fs.readFile(path.join(DATA_DIR, 'skills.json'), 'utf-8');
                const skills = JSON.parse(skillsRaw);
                const ins = this.db.prepare(`
                    INSERT OR IGNORE INTO skills
                    (id, userId, name, category, initialProficiency, lastPracticedAt,
                     halfLife, baseDecayRate, adaptiveDecayMultiplier, createdAt, updatedAt)
                    VALUES (@id, @userId, @name, @category, @initialProficiency, @lastPracticedAt,
                            @halfLife, @baseDecayRate, @adaptiveDecayMultiplier, @createdAt, @updatedAt)
                `);
                const tx = this.db.transaction((rows) => { for (const s of rows) ins.run(s); });
                tx(skills);
                logger.info(`Migrated ${skills.length} skills from skills.json`);
            } catch (e) { /* No file — OK */ }
        }

        // Migrate Quick Tests
        const testCount = this.db.prepare('SELECT COUNT(*) as c FROM quick_tests').get().c;
        if (testCount === 0) {
            try {
                const testsRaw = await fs.readFile(path.join(DATA_DIR, 'quickTests.json'), 'utf-8');
                const tests = JSON.parse(testsRaw);
                const ins = this.db.prepare(`
                    INSERT OR IGNORE INTO quick_tests
                    (id, skillId, userId, skillName, questions, answers, score, accuracy,
                     totalTime, averageTimePerQuestion, responseTime, confidence, completedAt, createdAt)
                    VALUES (@id, @skillId, @userId, @skillName, @questions, @answers, @score, @accuracy,
                            @totalTime, @averageTimePerQuestion, @responseTime, @confidence, @completedAt, @createdAt)
                `);
                const tx = this.db.transaction((rows) => {
                    for (const t of rows) ins.run({
                        ...t,
                        questions: JSON.stringify(t.questions || []),
                        answers: JSON.stringify(t.answers || {})
                    });
                });
                tx(tests);
                logger.info(`Migrated ${tests.length} quick tests from quickTests.json`);
            } catch (e) { /* No file — OK */ }
        }

        // Migrate Calendar Events
        const evtCount = this.db.prepare('SELECT COUNT(*) as c FROM calendar_events').get().c;
        if (evtCount === 0) {
            try {
                const evtRaw = await fs.readFile(path.join(DATA_DIR, 'calendarEvents.json'), 'utf-8');
                const events = JSON.parse(evtRaw);
                const ins = this.db.prepare(`
                    INSERT OR IGNORE INTO calendar_events (id, userId, skillId, date, type, status, createdAt)
                    VALUES (@id, @userId, @skillId, @date, @type, @status, @createdAt)
                `);
                const tx = this.db.transaction((rows) => { for (const e of rows) ins.run(e); });
                tx(events);
                logger.info(`Migrated ${events.length} calendar events from calendarEvents.json`);
            } catch (e) { /* No file — OK */ }
        }

        // Migrate Personal Notes
        const noteCount = this.db.prepare('SELECT COUNT(*) as c FROM personal_notes').get().c;
        if (noteCount === 0) {
            try {
                const notesRaw = await fs.readFile(path.join(DATA_DIR, 'notes.json'), 'utf-8');
                const notes = JSON.parse(notesRaw);
                const ins = this.db.prepare(`
                    INSERT OR IGNORE INTO personal_notes (id, userId, date, content, createdAt, updatedAt)
                    VALUES (@id, @userId, @date, @content, @createdAt, @updatedAt)
                `);
                const tx = this.db.transaction((rows) => { for (const n of rows) ins.run(n); });
                tx(notes);
                logger.info(`Migrated ${notes.length} notes from notes.json`);
            } catch (e) { /* No file — OK */ }
        }
    }

    // ─────────────────────────────────────────────────────────
    //  USER OPERATIONS
    // ─────────────────────────────────────────────────────────

    async findUserByEmail(email) {
        return this.db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(email) || null;
    }

    async findUserById(id) {
        return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
    }

    async getAllUsers() {
        return this.db.prepare('SELECT * FROM users').all();
    }

    async createUser(userData) {
        const id = userData.id || crypto.randomUUID();
        const now = new Date().toISOString();
        const user = {
            id,
            email: userData.email,
            password: userData.password,
            name: userData.name || null,
            role: userData.role || 'student',
            status: userData.status || (userData.role === 'admin' ? 'approved' : 'pending'),
            createdAt: userData.createdAt || now,
            updatedAt: now
        };
        this.db.prepare(`
            INSERT INTO users (id, email, password, name, role, status, createdAt, updatedAt)
            VALUES (@id, @email, @password, @name, @role, @status, @createdAt, @updatedAt)
        `).run(user);
        return user;
    }

    async updateUser(id, userData) {
        const existing = await this.findUserById(id);
        if (!existing) return null;
        const updated = { ...existing, ...userData, id, updatedAt: new Date().toISOString() };
        this.db.prepare(`
            UPDATE users SET email=@email, password=@password, name=@name,
            role=@role, status=@status, updatedAt=@updatedAt WHERE id=@id
        `).run(updated);
        return updated;
    }

    // ─── ADMIN OPERATIONS ──────────────────────────────────────

    async getPendingUsers() {
        return this.db.prepare(`SELECT id, email, name, role, status, createdAt FROM users WHERE status = 'pending'`).all();
    }

    async approveUser(id) {
        this.db.prepare(`UPDATE users SET status = 'approved', updatedAt = ? WHERE id = ?`).run(new Date().toISOString(), id);
        return this.findUserById(id);
    }

    async rejectUser(id) {
        this.db.prepare(`UPDATE users SET status = 'rejected', updatedAt = ? WHERE id = ?`).run(new Date().toISOString(), id);
        return this.findUserById(id);
    }

    async getAllStudentsWithStats() {
        const students = this.db.prepare(`SELECT id, email, name, role, status, createdAt FROM users WHERE role = 'student'`).all();

        if (students.length === 0) return [];

        // Fetch all skills and tests in two queries instead of N×2
        const allSkills = this.db.prepare(`SELECT * FROM skills WHERE userId IN (SELECT id FROM users WHERE role = 'student')`).all();
        const allTests = this.db.prepare(`SELECT userId, accuracy FROM quick_tests WHERE completedAt IS NOT NULL AND userId IN (SELECT id FROM users WHERE role = 'student')`).all();

        const skillsByUser = new Map();
        for (const sk of allSkills) {
            if (!skillsByUser.has(sk.userId)) skillsByUser.set(sk.userId, []);
            skillsByUser.get(sk.userId).push(sk);
        }

        const testStatsByUser = new Map();
        for (const t of allTests) {
            if (!testStatsByUser.has(t.userId)) testStatsByUser.set(t.userId, { sum: 0, count: 0 });
            const entry = testStatsByUser.get(t.userId);
            entry.sum += Number(t.accuracy) || 0;
            entry.count += 1;
        }

        return students.map(student => {
            const skills = skillsByUser.get(student.id) || [];
            const testStats = testStatsByUser.get(student.id) || { sum: 0, count: 0 };

            const avgStrength = skills.length > 0
                ? Math.round(skills.reduce((s, sk) => s + (sk.initialProficiency || 50), 0) / skills.length)
                : 0;
            const avgAccuracy = testStats.count > 0
                ? Math.round(testStats.sum / testStats.count)
                : 0;

            return {
                ...student,
                totalSkills: skills.length,
                totalTests: testStats.count,
                avgStrength,
                avgAccuracy,
                skills
            };
        });
    }

    async deleteUser(id) {
        const result = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
        return result.changes > 0;
    }

    // ─────────────────────────────────────────────────────────
    //  SKILL OPERATIONS
    // ─────────────────────────────────────────────────────────

    async createSkill(skillData) {
        const now = new Date().toISOString();
        const skill = {
            id: skillData.id || String(Date.now()),
            userId: skillData.userId,
            name: skillData.name,
            category: skillData.category || 'General',
            initialProficiency: skillData.initialProficiency ?? 50,
            lastPracticedAt: skillData.lastPracticedAt || now,
            halfLife: skillData.halfLife ?? 7,
            baseDecayRate: skillData.baseDecayRate ?? 0.1,
            adaptiveDecayMultiplier: skillData.adaptiveDecayMultiplier ?? 1.0,
            createdAt: skillData.createdAt || now,
            updatedAt: skillData.updatedAt || now
        };
        this.db.prepare(`
            INSERT INTO skills (id, userId, name, category, initialProficiency, lastPracticedAt,
                                halfLife, baseDecayRate, adaptiveDecayMultiplier, createdAt, updatedAt)
            VALUES (@id, @userId, @name, @category, @initialProficiency, @lastPracticedAt,
                    @halfLife, @baseDecayRate, @adaptiveDecayMultiplier, @createdAt, @updatedAt)
        `).run(skill);
        return skill;
    }

    async findSkillById(id) {
        return this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) || null;
    }

    async findSkillsByUserId(userId) {
        return this.db.prepare('SELECT * FROM skills WHERE userId = ?').all(userId);
    }

    async updateSkill(id, skillData) {
        const existing = await this.findSkillById(id);
        if (!existing) return null;
        const updated = { ...existing, ...skillData, id, updatedAt: new Date().toISOString() };
        this.db.prepare(`
            UPDATE skills SET userId=@userId, name=@name, category=@category,
                initialProficiency=@initialProficiency, lastPracticedAt=@lastPracticedAt,
                halfLife=@halfLife, baseDecayRate=@baseDecayRate,
                adaptiveDecayMultiplier=@adaptiveDecayMultiplier, updatedAt=@updatedAt
            WHERE id=@id
        `).run(updated);
        return updated;
    }

    async deleteSkill(id) {
        const result = this.db.prepare('DELETE FROM skills WHERE id = ?').run(id);
        return result.changes > 0;
    }

    async markSkillAsPracticed(id) {
        return this.updateSkill(id, { lastPracticedAt: new Date().toISOString() });
    }

    // ─────────────────────────────────────────────────────────
    //  QUICK TEST OPERATIONS
    // ─────────────────────────────────────────────────────────

    _serializeTest(testData) {
        return {
            ...testData,
            questions: typeof testData.questions === 'string'
                ? testData.questions
                : JSON.stringify(testData.questions || []),
            answers: typeof testData.answers === 'string'
                ? testData.answers
                : JSON.stringify(testData.answers || {})
        };
    }

    _deserializeTest(row) {
        if (!row) return null;
        return {
            ...row,
            questions: typeof row.questions === 'string' ? JSON.parse(row.questions) : row.questions,
            answers: typeof row.answers === 'string' ? JSON.parse(row.answers) : row.answers
        };
    }

    async createQuickTest(testData) {
        const now = new Date().toISOString();
        const test = {
            id: testData.id || crypto.randomUUID(),
            skillId: testData.skillId,
            userId: testData.userId,
            skillName: testData.skillName || null,
            questions: typeof testData.questions === 'string'
                ? testData.questions
                : JSON.stringify(testData.questions || []),
            answers: typeof testData.answers === 'string'
                ? testData.answers
                : JSON.stringify(testData.answers || {}),
            score: testData.score ?? null,
            accuracy: testData.accuracy ?? null,
            totalTime: testData.totalTime ?? null,
            averageTimePerQuestion: testData.averageTimePerQuestion ?? null,
            responseTime: testData.responseTime ?? null,
            confidence: testData.confidence || null,
            completedAt: testData.completedAt || null,
            createdAt: testData.createdAt || now
        };
        this.db.prepare(`
            INSERT INTO quick_tests (id, skillId, userId, skillName, questions, answers,
                score, accuracy, totalTime, averageTimePerQuestion, responseTime,
                confidence, completedAt, createdAt)
            VALUES (@id, @skillId, @userId, @skillName, @questions, @answers,
                    @score, @accuracy, @totalTime, @averageTimePerQuestion, @responseTime,
                    @confidence, @completedAt, @createdAt)
        `).run(test);
        return this._deserializeTest(test);
    }

    async findQuickTestById(id) {
        const row = this.db.prepare('SELECT * FROM quick_tests WHERE id = ?').get(id);
        return this._deserializeTest(row);
    }

    async findQuickTestsBySkillId(skillId) {
        const rows = this.db.prepare('SELECT * FROM quick_tests WHERE skillId = ?').all(skillId);
        return rows.map(r => this._deserializeTest(r));
    }

    async findQuickTestsByUserId(userId) {
        const rows = this.db.prepare('SELECT * FROM quick_tests WHERE userId = ?').all(userId);
        return rows.map(r => this._deserializeTest(r));
    }

    async updateQuickTest(id, testData) {
        const existing = await this.findQuickTestById(id);
        if (!existing) return null;
        const merged = {
            ...existing,
            ...testData,
            id,
            questions: typeof testData.questions !== 'undefined'
                ? (typeof testData.questions === 'string' ? testData.questions : JSON.stringify(testData.questions))
                : (typeof existing.questions === 'string' ? existing.questions : JSON.stringify(existing.questions)),
            answers: typeof testData.answers !== 'undefined'
                ? (typeof testData.answers === 'string' ? testData.answers : JSON.stringify(testData.answers))
                : (typeof existing.answers === 'string' ? existing.answers : JSON.stringify(existing.answers))
        };
        this.db.prepare(`
            UPDATE quick_tests SET skillId=@skillId, userId=@userId, skillName=@skillName,
                questions=@questions, answers=@answers, score=@score, accuracy=@accuracy,
                totalTime=@totalTime, averageTimePerQuestion=@averageTimePerQuestion,
                responseTime=@responseTime, confidence=@confidence, completedAt=@completedAt
            WHERE id=@id
        `).run(merged);
        return this._deserializeTest(merged);
    }

    async deleteQuickTest(id) {
        const result = this.db.prepare('DELETE FROM quick_tests WHERE id = ?').run(id);
        return result.changes > 0;
    }

    // ─────────────────────────────────────────────────────────
    //  CALENDAR EVENT OPERATIONS
    // ─────────────────────────────────────────────────────────

    async createCalendarEvent(eventData) {
        const event = {
            id: eventData.id || crypto.randomUUID(),
            userId: eventData.userId,
            skillId: eventData.skillId || null,
            date: eventData.date,
            type: eventData.type,
            status: eventData.status || null,
            createdAt: eventData.createdAt || new Date().toISOString()
        };
        this.db.prepare(`
            INSERT INTO calendar_events (id, userId, skillId, date, type, status, createdAt)
            VALUES (@id, @userId, @skillId, @date, @type, @status, @createdAt)
        `).run(event);
        return event;
    }

    async findCalendarEventsByUserId(userId) {
        return this.db.prepare('SELECT * FROM calendar_events WHERE userId = ?').all(userId);
    }

    async deleteCalendarEvent(id) {
        const result = this.db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
        return result.changes > 0;
    }

    // ─────────────────────────────────────────────────────────
    //  PERSONAL NOTE OPERATIONS
    // ─────────────────────────────────────────────────────────

    async createNote(noteData) {
        if (!noteData.content || typeof noteData.content !== 'string') {
            throw new Error('Validation failed: content is required and must be a string');
        }
        const now = new Date().toISOString();
        const note = {
            id: noteData.id || crypto.randomUUID(),
            userId: noteData.userId,
            date: noteData.date,
            content: noteData.content.trim(),
            createdAt: noteData.createdAt || now,
            updatedAt: noteData.updatedAt || now
        };
        this.db.prepare(`
            INSERT INTO personal_notes (id, userId, date, content, createdAt, updatedAt)
            VALUES (@id, @userId, @date, @content, @createdAt, @updatedAt)
        `).run(note);
        return note;
    }

    async findNotesByUserId(userId, dateFilter = null) {
        if (dateFilter) {
            return this.db
                .prepare('SELECT * FROM personal_notes WHERE userId = ? AND date = ? ORDER BY updatedAt DESC')
                .all(userId, dateFilter);
        }
        return this.db
            .prepare('SELECT * FROM personal_notes WHERE userId = ? ORDER BY updatedAt DESC')
            .all(userId);
    }

    async findNoteById(id) {
        return this.db.prepare('SELECT * FROM personal_notes WHERE id = ?').get(id) || null;
    }

    async updateNote(id, updates) {
        const existing = await this.findNoteById(id);
        if (!existing) throw new Error('Note not found');
        const updated = {
            ...existing,
            ...(updates.content !== undefined ? { content: updates.content.trim() } : {}),
            ...(updates.date !== undefined ? { date: updates.date } : {}),
            updatedAt: new Date().toISOString()
        };
        this.db.prepare(`
            UPDATE personal_notes SET content=@content, date=@date, updatedAt=@updatedAt
            WHERE id=@id
        `).run(updated);
        return updated;
    }

    async deleteNote(id) {
        const existing = await this.findNoteById(id);
        if (!existing) throw new Error('Note not found');
        this.db.prepare('DELETE FROM personal_notes WHERE id = ?').run(id);
        return existing;
    }

    // ─── MESSAGE OPERATIONS ────────────────────────────────

    async createMessage({ fromUserId, toUserId, type, subject, content, meetingDate }) {
        const msg = {
            id: crypto.randomUUID(),
            fromUserId,
            toUserId,
            type: type || 'tip',
            subject: subject || null,
            content,
            meetingDate: meetingDate || null,
            isRead: 0,
            createdAt: new Date().toISOString()
        };
        this.db.prepare(`
            INSERT INTO messages (id, fromUserId, toUserId, type, subject, content, meetingDate, isRead, createdAt)
            VALUES (@id, @fromUserId, @toUserId, @type, @subject, @content, @meetingDate, @isRead, @createdAt)
        `).run(msg);
        return msg;
    }

    findMessagesForUser(userId) {
        return this.db.prepare(`
            SELECT m.*, u.name as fromName, u.email as fromEmail
            FROM messages m JOIN users u ON m.fromUserId = u.id
            WHERE m.toUserId = ? ORDER BY m.createdAt DESC
        `).all(userId);
    }

    findMessagesSentByAdmin(adminId, studentId = null) {
        if (studentId) {
            return this.db.prepare(`
                SELECT m.*, u.name as toName, u.email as toEmail
                FROM messages m JOIN users u ON m.toUserId = u.id
                WHERE m.fromUserId = ? AND m.toUserId = ? ORDER BY m.createdAt DESC
            `).all(adminId, studentId);
        }
        return this.db.prepare(`
            SELECT m.*, u.name as toName, u.email as toEmail
            FROM messages m JOIN users u ON m.toUserId = u.id
            WHERE m.fromUserId = ? ORDER BY m.createdAt DESC
        `).all(adminId);
    }

    markMessageRead(id) {
        this.db.prepare(`UPDATE messages SET isRead = 1 WHERE id = ?`).run(id);
    }

    getUnreadCount(userId) {
        return this.db.prepare(`SELECT COUNT(*) as c FROM messages WHERE toUserId = ? AND isRead = 0`).get(userId)?.c || 0;
    }

    // ── Admin audit log ──────────────────────────────────────
    insertAuditLog({ adminId, action, targetId, details }) {
        const id = crypto.randomUUID();
        this.db.prepare(
            `INSERT INTO admin_audit_log (id, adminId, action, targetId, details, createdAt)
             VALUES (?, ?, ?, ?, ?, ?)`
        ).run(id, adminId, action, targetId || null, details ? JSON.stringify(details) : null, new Date().toISOString());
        return id;
    }

    getAuditLog({ limit = 100, offset = 0 } = {}) {
        return this.db.prepare(
            `SELECT l.*, u.name AS adminName, u.email AS adminEmail
             FROM admin_audit_log l
             LEFT JOIN users u ON l.adminId = u.id
             ORDER BY l.createdAt DESC LIMIT ? OFFSET ?`
        ).all(limit, offset);
    }
}

export default SQLiteStorage;
