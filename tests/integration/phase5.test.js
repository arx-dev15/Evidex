"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = __importDefault(require("node:assert"));
const node_test_1 = require("node:test");
const pg_mem_1 = require("pg-mem");
const app_1 = require("../../apps/api/src/app");
const database_1 = require("../../apps/api/src/plugins/database");
const migrate_1 = require("../../infra/scripts/migrate");
(0, node_test_1.describe)('GroundGuard Phase 5 Conversations + Grounded RAG Generation Test Suite', () => {
    const app = (0, app_1.buildApp)();
    let userAToken;
    let userAId;
    let userBToken;
    let userBId;
    let projectAId;
    let projectBId;
    let conversationAId;
    (0, node_test_1.before)(async () => {
        // 1. Establish database connection or test pool
        const liveHealth = await database_1.dbManager.checkHealth();
        if (!liveHealth.ok) {
            const memDb = (0, pg_mem_1.newDb)();
            memDb.public.interceptQueries((q) => {
                if (q.includes('CREATE EXTENSION'))
                    return [];
                return null;
            });
            const memPool = memDb.adapters.createPg().Pool;
            const testPool = new memPool();
            database_1.dbManager.setTestPool(testPool);
        }
        // 2. Run migrations (including 005, 006, 007)
        await (0, migrate_1.runMigrations)(database_1.dbManager.getPool());
        const pool = database_1.dbManager.getPool();
        await pool.query("DELETE FROM projects WHERE name LIKE 'Phase 5 Test Project%'");
        await pool.query("DELETE FROM users WHERE email LIKE '%@testphase5.com'");
        // 3. Register User A
        const resA = await app.inject({
            method: 'POST',
            url: '/v1/auth/register',
            payload: { email: 'usera@testphase5.com', password: 'Password123!', name: 'User A' },
        });
        const bodyA = JSON.parse(resA.payload);
        userAToken = bodyA.token;
        userAId = bodyA.user.id;
        // 4. Register User B
        const resB = await app.inject({
            method: 'POST',
            url: '/v1/auth/register',
            payload: { email: 'userb@testphase5.com', password: 'Password123!', name: 'User B' },
        });
        const bodyB = JSON.parse(resB.payload);
        userBToken = bodyB.token;
        userBId = bodyB.user.id;
        // 5. Create Project A (owned by User A)
        const pResA = await app.inject({
            method: 'POST',
            url: '/v1/projects',
            headers: { authorization: `Bearer ${userAToken}` },
            payload: { name: 'Phase 5 Test Project A', description: 'Testing conversations and generation' },
        });
        const pBodyA = JSON.parse(pResA.payload);
        projectAId = pBodyA.project.id;
        // 6. Create Project B (owned by User B)
        const pResB = await app.inject({
            method: 'POST',
            url: '/v1/projects',
            headers: { authorization: `Bearer ${userBToken}` },
            payload: { name: 'Phase 5 Test Project B', description: 'Isolated project for User B' },
        });
        const pBodyB = JSON.parse(pResB.payload);
        projectBId = pBodyB.project.id;
    });
    (0, node_test_1.after)(async () => {
        const pool = database_1.dbManager.getPool();
        await pool.query("DELETE FROM projects WHERE name LIKE 'Phase 5 Test Project%'");
        await pool.query("DELETE FROM users WHERE email LIKE '%@testphase5.com'");
    });
    // ==========================================
    // Section 1: Conversation Ownership & Lifecycle
    // ==========================================
    (0, node_test_1.test)('User A can create a conversation in Project A', async () => {
        const res = await app.inject({
            method: 'POST',
            url: `/v1/projects/${projectAId}/conversations`,
            headers: { authorization: `Bearer ${userAToken}` },
            payload: { title: 'Piping Design Discussion' },
        });
        node_assert_1.default.strictEqual(res.statusCode, 201);
        const body = JSON.parse(res.payload);
        node_assert_1.default.ok(body.conversation);
        node_assert_1.default.strictEqual(body.conversation.projectId, projectAId);
        node_assert_1.default.strictEqual(body.conversation.title, 'Piping Design Discussion');
        node_assert_1.default.ok(body.conversation.id.startsWith('conv_'));
        conversationAId = body.conversation.id;
    });
    (0, node_test_1.test)('User A can list conversations in Project A', async () => {
        const res = await app.inject({
            method: 'GET',
            url: `/v1/projects/${projectAId}/conversations`,
            headers: { authorization: `Bearer ${userAToken}` },
        });
        node_assert_1.default.strictEqual(res.statusCode, 200);
        const body = JSON.parse(res.payload);
        node_assert_1.default.ok(Array.isArray(body.conversations));
        node_assert_1.default.strictEqual(body.conversations.length, 1);
        node_assert_1.default.strictEqual(body.conversations[0].id, conversationAId);
    });
    (0, node_test_1.test)('User A can retrieve conversation by ID via project route', async () => {
        const res = await app.inject({
            method: 'GET',
            url: `/v1/projects/${projectAId}/conversations/${conversationAId}`,
            headers: { authorization: `Bearer ${userAToken}` },
        });
        node_assert_1.default.strictEqual(res.statusCode, 200);
        const body = JSON.parse(res.payload);
        node_assert_1.default.strictEqual(body.conversation.id, conversationAId);
    });
    // ==========================================
    // Section 2: Project Isolation & Authorization
    // ==========================================
    (0, node_test_1.test)('User B cannot view or access User A conversation (project isolation)', async () => {
        const res = await app.inject({
            method: 'GET',
            url: `/v1/projects/${projectAId}/conversations/${conversationAId}`,
            headers: { authorization: `Bearer ${userBToken}` },
        });
        // User B does not own Project A -> 404
        node_assert_1.default.strictEqual(res.statusCode, 404);
    });
    (0, node_test_1.test)('User A conversation cannot be accessed under a different project ID', async () => {
        const res = await app.inject({
            method: 'GET',
            url: `/v1/projects/${projectBId}/conversations/${conversationAId}`,
            headers: { authorization: `Bearer ${userBToken}` },
        });
        // Conversation A belongs to Project A, not Project B -> 404
        node_assert_1.default.strictEqual(res.statusCode, 404);
    });
    (0, node_test_1.test)('User B cannot post a message to User A conversation', async () => {
        const res = await app.inject({
            method: 'POST',
            url: `/v1/projects/${projectAId}/conversations/${conversationAId}/messages`,
            headers: { authorization: `Bearer ${userBToken}` },
            payload: { content: 'Unauthorized message attempt' },
        });
        node_assert_1.default.strictEqual(res.statusCode, 404);
    });
    // ==========================================
    // Section 3: Messages & Sufficiency Abstention Gate
    // ==========================================
    (0, node_test_1.test)('Posting a question to empty project triggers retrieval and abstains cleanly (zero evidence)', async () => {
        const res = await app.inject({
            method: 'POST',
            url: `/v1/projects/${projectAId}/conversations/${conversationAId}/messages`,
            headers: { authorization: `Bearer ${userAToken}` },
            payload: { content: 'What is the operating pressure of boiler B-201?' },
        });
        node_assert_1.default.strictEqual(res.statusCode, 200);
        const body = JSON.parse(res.payload);
        // Verify structured response per Phase 5 spec
        node_assert_1.default.ok(body.requestId, 'requestId must be present');
        node_assert_1.default.ok(body.generationId, 'generationId must be present');
        node_assert_1.default.strictEqual(body.conversationId, conversationAId);
        node_assert_1.default.strictEqual(body.status, 'completed');
        node_assert_1.default.ok(body.answer, 'answer must be provided');
        node_assert_1.default.match(body.answer, /(?:no ready documents|not contain sufficient evidence)/i);
        node_assert_1.default.strictEqual(body.modelVersion, 'groundguard-abstention-gate');
        node_assert_1.default.strictEqual(body.metadata?.abstention, true);
        node_assert_1.default.strictEqual(body.sufficiency?.sufficient, false);
        // Verify userMessage was persisted
        node_assert_1.default.ok(body.userMessage);
        node_assert_1.default.strictEqual(body.userMessage.role, 'user');
        node_assert_1.default.strictEqual(body.userMessage.content, 'What is the operating pressure of boiler B-201?');
        // Verify assistant message was persisted
        node_assert_1.default.ok(body.message);
        node_assert_1.default.strictEqual(body.message.role, 'assistant');
        node_assert_1.default.strictEqual(body.message.content, body.answer);
        node_assert_1.default.strictEqual(body.message.generationId, body.generationId);
    });
    (0, node_test_1.test)('Conversation history contains both user question and assistant abstention message', async () => {
        const res = await app.inject({
            method: 'GET',
            url: `/v1/projects/${projectAId}/conversations/${conversationAId}/messages`,
            headers: { authorization: `Bearer ${userAToken}` },
        });
        node_assert_1.default.strictEqual(res.statusCode, 200);
        const body = JSON.parse(res.payload);
        node_assert_1.default.ok(Array.isArray(body.messages));
        node_assert_1.default.strictEqual(body.messages.length, 2);
        const [userMsg, assistantMsg] = body.messages;
        node_assert_1.default.strictEqual(userMsg.role, 'user');
        node_assert_1.default.strictEqual(userMsg.content, 'What is the operating pressure of boiler B-201?');
        node_assert_1.default.strictEqual(assistantMsg.role, 'assistant');
        node_assert_1.default.match(assistantMsg.content, /(?:no ready documents|not contain sufficient evidence)/i);
    });
    // ==========================================
    // Section 4: Request Validation
    // ==========================================
    (0, node_test_1.test)('Rejects empty or blank message content with 400 Bad Request', async () => {
        const res = await app.inject({
            method: 'POST',
            url: `/v1/projects/${projectAId}/conversations/${conversationAId}/messages`,
            headers: { authorization: `Bearer ${userAToken}` },
            payload: { content: '   ' },
        });
        node_assert_1.default.strictEqual(res.statusCode, 400);
    });
    (0, node_test_1.test)('Rejects non-object payload with 400 Bad Request', async () => {
        const res = await app.inject({
            method: 'POST',
            url: `/v1/projects/${projectAId}/conversations/${conversationAId}/messages`,
            headers: { authorization: `Bearer ${userAToken}`, 'content-type': 'application/json' },
            payload: JSON.stringify('invalid payload'),
        });
        node_assert_1.default.strictEqual(res.statusCode, 400);
    });
    (0, node_test_1.after)(async () => {
        await app.close();
        await database_1.dbManager.getPool().end();
    });
});
