"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = __importDefault(require("node:assert"));
const node_test_1 = require("node:test");
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const pg_mem_1 = require("pg-mem");
const app_1 = require("../../apps/api/src/app");
const env_1 = require("../../apps/api/src/config/env");
const database_1 = require("../../apps/api/src/plugins/database");
const redis_1 = require("../../apps/api/src/plugins/redis");
const user_repository_1 = require("../../apps/api/src/repositories/user.repository");
const migrate_1 = require("../../infra/scripts/migrate");
(0, node_test_1.describe)('GroundGuard Phase 2 Auth & Project Isolation Test Suite', () => {
    const app = (0, app_1.buildApp)();
    let userAToken;
    let userAId;
    let userBToken;
    let userBId;
    let projectAId;
    (0, node_test_1.before)(async () => {
        // Check if live Postgres is reachable; if not, use pg-mem pool for database testing
        const liveHealth = await database_1.dbManager.checkHealth();
        if (!liveHealth.ok) {
            const memDb = (0, pg_mem_1.newDb)();
            memDb.public.interceptQueries((q) => {
                if (q.includes('CREATE EXTENSION'))
                    return [];
                return null;
            });
            memDb.registerExtension('vector', (schema) => {
                schema.registerEquivalentType({
                    name: 'vector',
                    equivalentTo: schema.getType('text'),
                });
            });
            const memPool = memDb.adapters.createPg().Pool;
            const testPool = new memPool();
            database_1.dbManager.setTestPool(testPool);
        }
        // 1. Run migrations to establish schema
        await (0, migrate_1.runMigrations)(database_1.dbManager.getPool());
        // Clean up test data if left over from previous runs
        const pool = database_1.dbManager.getPool();
        await pool.query("DELETE FROM projects WHERE name LIKE 'Test Project%'");
        await pool.query("DELETE FROM users WHERE email LIKE '%@testphase2.com'");
    });
    (0, node_test_1.after)(async () => {
        try {
            const pool = database_1.dbManager.getPool();
            await pool.query("DELETE FROM projects WHERE name LIKE 'Test Project%'");
            await pool.query("DELETE FROM users WHERE email LIKE '%@testphase2.com'");
            await database_1.dbManager.close();
            await app.close();
            await redis_1.redisManager.close();
        }
        catch (_) { }
    });
    (0, node_test_1.describe)('1. Registration & Password Hashing Invariants', () => {
        (0, node_test_1.test)('1.1 Should register a new valid user securely without exposing passwordHash', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/auth/register',
                payload: {
                    email: 'usera@testphase2.com',
                    password: 'Password123!',
                    name: 'User A',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 201);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(body.token);
            node_assert_1.default.ok(body.user.id.startsWith('usr_'));
            node_assert_1.default.strictEqual(body.user.email, 'usera@testphase2.com');
            node_assert_1.default.strictEqual(body.user.name, 'User A');
            node_assert_1.default.strictEqual(body.user.passwordHash, undefined, 'passwordHash must never be exposed');
            userAToken = body.token;
            userAId = body.user.id;
            // Verify DB persistence & password hashing
            const dbUser = await user_repository_1.userRepository.findByEmail('usera@testphase2.com');
            node_assert_1.default.ok(dbUser);
            node_assert_1.default.strictEqual(dbUser.email, 'usera@testphase2.com');
            node_assert_1.default.notStrictEqual(dbUser.passwordHash, 'Password123!', 'Stored password must be hashed');
            node_assert_1.default.ok(dbUser.passwordHash.startsWith('$2'), 'Must be bcrypt hash');
        });
        (0, node_test_1.test)('1.2 Should reject duplicate registration with 409 EMAIL_EXISTS', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/auth/register',
                payload: {
                    email: 'usera@testphase2.com',
                    password: 'AnotherPassword123!',
                    name: 'User A Duplicate',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 409);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'EMAIL_EXISTS');
        });
        (0, node_test_1.test)('1.3 Should reject registration missing required name parameter', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/auth/register',
                payload: {
                    email: 'noname@testphase2.com',
                    password: 'Password123!',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 400);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'BAD_REQUEST');
        });
    });
    (0, node_test_1.describe)('2. Login & Credential Validation', () => {
        (0, node_test_1.test)('2.1 Should login successfully with correct credentials', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/auth/login',
                payload: {
                    email: 'usera@testphase2.com',
                    password: 'Password123!',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(body.token);
            node_assert_1.default.strictEqual(body.user.id, userAId);
        });
        (0, node_test_1.test)('2.2 Should reject login with wrong password', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/auth/login',
                payload: {
                    email: 'usera@testphase2.com',
                    password: 'WrongPassword!',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 401);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'INVALID_CREDENTIALS');
        });
        (0, node_test_1.test)('2.3 Should reject login for non-existent email safely', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/auth/login',
                payload: {
                    email: 'unknown@testphase2.com',
                    password: 'Password123!',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 401);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'INVALID_CREDENTIALS');
        });
    });
    (0, node_test_1.describe)('3. JWT Authentication & Expiration Invariants', () => {
        (0, node_test_1.test)('3.1 GET /v1/auth/me should return current user for valid token', async () => {
            const res = await app.inject({
                method: 'GET',
                url: '/v1/auth/me',
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.user.id, userAId);
            node_assert_1.default.strictEqual(body.user.email, 'usera@testphase2.com');
        });
        (0, node_test_1.test)('3.2 Should reject expired JWT token with 401 UNAUTHORIZED', async () => {
            const expiredToken = jsonwebtoken_1.default.sign({ sub: userAId }, env_1.config.jwtSecret, { expiresIn: '-1s' });
            const res = await app.inject({
                method: 'GET',
                url: '/v1/auth/me',
                headers: {
                    authorization: `Bearer ${expiredToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 401);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'UNAUTHORIZED');
            node_assert_1.default.ok(body.error.message.includes('expired'));
        });
        (0, node_test_1.test)('3.3 Should reject JWT token for non-existent user with 401 UNAUTHORIZED', async () => {
            const nonexistentToken = jsonwebtoken_1.default.sign({ sub: 'usr_nonexistent_9999999999' }, env_1.config.jwtSecret, { expiresIn: '1h' });
            const res = await app.inject({
                method: 'GET',
                url: '/v1/auth/me',
                headers: {
                    authorization: `Bearer ${nonexistentToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 401);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'UNAUTHORIZED');
        });
        (0, node_test_1.test)('3.4 Should execute honest stateless logout acknowledgment', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/auth/logout',
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(body.message.includes('Logged out successfully'));
        });
    });
    (0, node_test_1.describe)('4. Project CRUD & Strict Cross-User Isolation', () => {
        (0, node_test_1.before)(async () => {
            // Register User B for cross-user authorization tests
            const resB = await app.inject({
                method: 'POST',
                url: '/v1/auth/register',
                payload: {
                    email: 'userb@testphase2.com',
                    password: 'Password123!',
                    name: 'User B',
                },
            });
            const bodyB = JSON.parse(resB.payload);
            userBToken = bodyB.token;
            userBId = bodyB.user.id;
        });
        (0, node_test_1.test)('4.1 User A creates Project A', async () => {
            const res = await app.inject({
                method: 'POST',
                url: '/v1/projects',
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
                payload: {
                    name: 'Test Project Alpha',
                    description: 'Project Alpha Description',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 201);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(body.project.id.startsWith('proj_'));
            node_assert_1.default.strictEqual(body.project.name, 'Test Project Alpha');
            node_assert_1.default.strictEqual(body.project.description, 'Project Alpha Description');
            node_assert_1.default.strictEqual(body.project.userId, undefined, 'Public contract should not expose internal userId');
            projectAId = body.project.id;
        });
        (0, node_test_1.test)('4.2 User A listing /v1/projects returns Project A', async () => {
            const res = await app.inject({
                method: 'GET',
                url: '/v1/projects',
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(Array.isArray(body.projects));
            node_assert_1.default.strictEqual(body.projects.length, 1);
            node_assert_1.default.strictEqual(body.projects[0].id, projectAId);
        });
        (0, node_test_1.test)('4.3 MANDATORY: User B listing /v1/projects must NEVER contain User A projects', async () => {
            const res = await app.inject({
                method: 'GET',
                url: '/v1/projects',
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.projects.length, 0, 'User B must see zero projects');
        });
        (0, node_test_1.test)('4.4 MANDATORY: User B accessing GET /v1/projects/:projectIdA must return 404', async () => {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'NOT_FOUND');
        });
        (0, node_test_1.test)('4.5 MANDATORY: User B accessing PATCH /v1/projects/:projectIdA must return 404', async () => {
            const res = await app.inject({
                method: 'PATCH',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
                payload: {
                    name: 'Hacked Name',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
        });
        (0, node_test_1.test)('4.6 MANDATORY: User B accessing DELETE /v1/projects/:projectIdA must return 404', async () => {
            const res = await app.inject({
                method: 'DELETE',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
        });
        (0, node_test_1.test)('4.7 User A PATCH with empty payload should return 400 Bad Request', async () => {
            const res = await app.inject({
                method: 'PATCH',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
                payload: {},
            });
            node_assert_1.default.strictEqual(res.statusCode, 400);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'BAD_REQUEST');
        });
        (0, node_test_1.test)('4.8a User A PATCH attempting protected/unsupported fields (userId, id, createdAt) fails with 400 BAD_REQUEST', async () => {
            const res = await app.inject({
                method: 'PATCH',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
                payload: {
                    name: 'Updated Project Alpha',
                    userId: 'usr_hacked_123',
                    id: 'proj_hacked_123',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 400);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'BAD_REQUEST');
            node_assert_1.default.ok(body.error.message.includes('Unsupported or protected field'));
        });
        (0, node_test_1.test)('4.8b User A PATCH updating name with valid fields succeeds', async () => {
            const res = await app.inject({
                method: 'PATCH',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
                payload: {
                    name: 'Updated Project Alpha',
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.project.id, projectAId, 'ID must remain unchanged');
            node_assert_1.default.strictEqual(body.project.name, 'Updated Project Alpha');
        });
        (0, node_test_1.test)('4.9 User A DELETE removes project successfully', async () => {
            const deleteRes = await app.inject({
                method: 'DELETE',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(deleteRes.statusCode, 200);
            // Verify subsequent GET returns 404
            const getRes = await app.inject({
                method: 'GET',
                url: `/v1/projects/${projectAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(getRes.statusCode, 404);
        });
    });
    (0, node_test_1.describe)('5. Phase 1 Regressions Check', () => {
        (0, node_test_1.test)('5.1 /health should return 200 OK', async () => {
            const res = await app.inject({
                method: 'GET',
                url: '/health',
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
        });
        (0, node_test_1.test)('5.2 /health/readiness should execute dependency check', async () => {
            const res = await app.inject({
                method: 'GET',
                url: '/health/readiness',
            });
            node_assert_1.default.ok(res.statusCode === 200 || res.statusCode === 503);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(body.dependencies);
            node_assert_1.default.ok(body.dependencies.postgres);
        });
    });
});
