"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = __importDefault(require("node:assert"));
const node_crypto_1 = __importDefault(require("node:crypto"));
const pg_mem_1 = require("pg-mem");
const app_1 = require("../app");
const database_1 = require("../plugins/database");
const migrate_1 = require("../plugins/migrate");
const generation_events_1 = require("../services/generation-events");
const generation_repository_1 = require("../repositories/generation.repository");
function hashApiKey(raw) {
    return node_crypto_1.default.createHash('sha256').update(raw).digest('hex');
}
async function setupTestDb() {
    const memDb = (0, pg_mem_1.newDb)();
    memDb.public.interceptQueries((q) => {
        if (q.includes('CREATE EXTENSION'))
            return [];
        return null;
    });
    const memPool = memDb.adapters.createPg().Pool;
    const testPool = new memPool();
    database_1.dbManager.setTestPool(testPool);
    await (0, migrate_1.runMigrations)(database_1.dbManager.getPool(), { isPgMem: true });
    return database_1.dbManager.getPool();
}
async function runTests() {
    console.log('=== Starting Phase 9, 11, 12 Integration Test Suite ===');
    process.env.JWT_SECRET = 'test-jwt-secret-for-groundguard-integration-runs';
    process.env.RATE_LIMIT_DISABLED = 'false';
    const pool = await setupTestDb();
    const app = (0, app_1.buildApp)();
    await app.ready();
    let userAId;
    let userBId;
    let tokenA;
    let tokenB;
    let projectAId;
    let projectBId;
    let rawApiKeyA;
    let apiKeyAId;
    // 1. Auth Setup
    console.log('[Test 1] User Registration & Authentication');
    const regARes = await app.inject({
        method: 'POST',
        url: '/v1/auth/register',
        payload: { email: 'userA@example.com', password: 'password123', name: 'User A' },
    });
    node_assert_1.default.strictEqual(regARes.statusCode, 201);
    const authA = JSON.parse(regARes.payload);
    tokenA = authA.token;
    userAId = authA.user.id;
    const regBRes = await app.inject({
        method: 'POST',
        url: '/v1/auth/register',
        payload: { email: 'userB@example.com', password: 'password123', name: 'User B' },
    });
    node_assert_1.default.strictEqual(regBRes.statusCode, 201);
    const authB = JSON.parse(regBRes.payload);
    tokenB = authB.token;
    userBId = authB.user.id;
    // 2. Project Creation
    console.log('[Test 2] Project Creation');
    const projARes = await app.inject({
        method: 'POST',
        url: '/v1/projects',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { name: 'Project Alpha' },
    });
    node_assert_1.default.strictEqual(projARes.statusCode, 201);
    projectAId = JSON.parse(projARes.payload).project.id;
    const projBRes = await app.inject({
        method: 'POST',
        url: '/v1/projects',
        headers: { authorization: `Bearer ${tokenB}` },
        payload: { name: 'Project Beta' },
    });
    node_assert_1.default.strictEqual(projBRes.statusCode, 201);
    projectBId = JSON.parse(projBRes.payload).project.id;
    // 3. Phase 11 & 12: API Keys Management & Storage Security
    console.log('[Test 3] API Key Creation, Single Raw Key Return, SHA-256 Storage');
    const createKeyRes = await app.inject({
        method: 'POST',
        url: '/v1/api-keys',
        headers: { authorization: `Bearer ${tokenA}` },
        payload: { projectId: projectAId, name: 'Alpha Ingestion Key' },
    });
    node_assert_1.default.strictEqual(createKeyRes.statusCode, 201);
    const keyBody = JSON.parse(createKeyRes.payload);
    node_assert_1.default.ok(keyBody.secretKey.startsWith('gg_'), 'API key must start with prefix gg_');
    rawApiKeyA = keyBody.secretKey;
    apiKeyAId = keyBody.apiKey.id;
    // Verify DB does not contain plaintext key
    const dbKeyCheck = await pool.query('SELECT key_hash FROM api_keys WHERE id = $1', [apiKeyAId]);
    node_assert_1.default.strictEqual(dbKeyCheck.rowCount, 1);
    node_assert_1.default.notStrictEqual(dbKeyCheck.rows[0].key_hash, rawApiKeyA, 'Plaintext key must NEVER be stored in DB');
    node_assert_1.default.strictEqual(dbKeyCheck.rows[0].key_hash, hashApiKey(rawApiKeyA), 'DB must store SHA-256 hash');
    // Verify GET /api-keys does not return raw key
    const listKeysRes = await app.inject({
        method: 'GET',
        url: '/v1/api-keys',
        headers: { authorization: `Bearer ${tokenA}` },
    });
    node_assert_1.default.strictEqual(listKeysRes.statusCode, 200);
    const listBody = JSON.parse(listKeysRes.payload);
    const found = listBody.apiKeys.find((k) => k.id === apiKeyAId);
    node_assert_1.default.ok(found);
    node_assert_1.default.strictEqual(found.secretKey, undefined, 'GET /api-keys must never expose secretKey');
    // 4. Phase 11 & 12: API Key Scope Isolation (Key A must NOT access Project B)
    console.log('[Test 4] API Key Project Scope Isolation');
    // API key A accessing Project A -> allowed
    const keyAccessARes = await app.inject({
        method: 'GET',
        url: `/v1/projects/${projectAId}`,
        headers: { authorization: `Bearer ${rawApiKeyA}` },
    });
    node_assert_1.default.strictEqual(keyAccessARes.statusCode, 200, 'API Key A should access Project A');
    // API key A accessing Project B -> FORBIDDEN (403)
    const keyAccessBRes = await app.inject({
        method: 'GET',
        url: `/v1/projects/${projectBId}`,
        headers: { authorization: `Bearer ${rawApiKeyA}` },
    });
    node_assert_1.default.strictEqual(keyAccessBRes.statusCode, 403, 'API Key A must NOT access Project B (Scope violation)');
    // 5. Phase 11: API Key Revocation
    console.log('[Test 5] API Key Revocation');
    const revokeRes = await app.inject({
        method: 'DELETE',
        url: `/v1/api-keys/${apiKeyAId}`,
        headers: { authorization: `Bearer ${tokenA}` },
    });
    node_assert_1.default.strictEqual(revokeRes.statusCode, 200);
    // Authenticating with revoked key must fail
    const revokedAccessRes = await app.inject({
        method: 'GET',
        url: `/v1/projects/${projectAId}`,
        headers: { authorization: `Bearer ${rawApiKeyA}` },
    });
    node_assert_1.default.strictEqual(revokedAccessRes.statusCode, 401, 'Revoked API key must NOT authenticate');
    // 6. Phase 12: Tenant / Project Isolation between User A and User B
    console.log('[Test 6] Tenant / Project Isolation (User B cannot access Project A)');
    const crossProjectRes = await app.inject({
        method: 'GET',
        url: `/v1/projects/${projectAId}`,
        headers: { authorization: `Bearer ${tokenB}` },
    });
    node_assert_1.default.strictEqual(crossProjectRes.statusCode, 404, 'User B must not see Project A');
    // 7. Phase 12: Path Traversal & Input Limits
    console.log('[Test 7] Filename Length & Malformed Upload Limits in Documents API');
    const excessiveName = 'a'.repeat(260) + '.pdf';
    const traversalRes = await app.inject({
        method: 'POST',
        url: `/v1/projects/${projectAId}/documents`,
        headers: {
            authorization: `Bearer ${tokenA}`,
            'content-type': 'multipart/form-data; boundary=----WebKitFormBoundary7MA4YWxkTrZu0gW',
        },
        payload: '------WebKitFormBoundary7MA4YWxkTrZu0gW\r\n' +
            `Content-Disposition: form-data; name="file"; filename="${excessiveName}"\r\n` +
            'Content-Type: application/pdf\r\n\r\n' +
            '%PDF-1.4 test\r\n' +
            '------WebKitFormBoundary7MA4YWxkTrZu0gW--\r\n',
    });
    node_assert_1.default.strictEqual(traversalRes.statusCode, 400, 'Filename exceeding 255 chars must be rejected');
    // 8. Phase 9: Generation & SSE Authorization & Replay
    console.log('[Test 8] SSE Authorization & Cross-Project Isolation');
    // Create a generation in Project A directly in DB for deterministic testing
    const genRow = await generation_repository_1.generationRepository.createGeneration({
        requestId: 'req-test-123',
        projectId: projectAId,
        query: 'What is GroundGuard?',
        maxRecoveryAttempts: 2,
    });
    const generationId = genRow.id;
    // User B tries to subscribe to User A's generation events -> FORBIDDEN (404/403)
    const sseBRes = await app.inject({
        method: 'GET',
        url: `/v1/generations/${generationId}/events`,
        headers: { authorization: `Bearer ${tokenB}` },
    });
    node_assert_1.default.ok(sseBRes.statusCode === 403 || sseBRes.statusCode === 404, 'User B must NOT subscribe to User A generation SSE events');
    // User A subscribes to User A generation events - test replay
    generation_events_1.generationEvents.publish(generationId, 'generation.started', { generationId, status: 'generating' });
    generation_events_1.generationEvents.publish(generationId, 'sentence.verified', {
        sentence: 'GroundGuard is an enterprise verification engine.',
        claimId: 'claim-1',
        label: 'entailment',
    });
    const historyEvents = generation_events_1.generationEvents.history(generationId);
    node_assert_1.default.strictEqual(historyEvents.length, 2, 'History should contain 2 events');
    node_assert_1.default.strictEqual(historyEvents[0].event, 'generation.started');
    node_assert_1.default.strictEqual(historyEvents[1].event, 'sentence.verified');
    // 9. Phase 9: Cancellation & Cancellation Invariant
    console.log('[Test 9] Cancellation & Invariant Protection against Late Overwrite');
    // Cancel the generation
    const cancelRes = await app.inject({
        method: 'POST',
        url: `/v1/generations/${generationId}/cancel`,
        headers: { authorization: `Bearer ${tokenA}` },
    });
    node_assert_1.default.strictEqual(cancelRes.statusCode, 200);
    const checkCancelled = await generation_repository_1.generationRepository.findGenerationById(generationId);
    node_assert_1.default.strictEqual(checkCancelled?.status, 'cancelled');
    // Attempt late completion overwrite
    await generation_repository_1.generationRepository.updateGeneration(generationId, {
        status: 'completed',
        answer: 'Late completed response from worker',
    });
    // Verify that the status remains CANCELLED and was not overwritten
    const verifyStillCancelled = await generation_repository_1.generationRepository.findGenerationById(generationId);
    node_assert_1.default.strictEqual(verifyStillCancelled?.status, 'cancelled', 'CRITICAL INVARIANT: Late completion worker MUST NOT overwrite cancelled status');
    // 10. Phase 11: Evaluations API
    console.log('[Test 10] Project Evaluations API & Metrics');
    const evalCreateRes = await app.inject({
        method: 'POST',
        url: `/v1/projects/${projectAId}/evaluations`,
        headers: { authorization: `Bearer ${tokenA}` },
        payload: {
            name: 'Q3 Verification Benchmark',
            dataset: 'groundguard-v1',
            config: { threshold: 0.35 },
        },
    });
    node_assert_1.default.strictEqual(evalCreateRes.statusCode, 201);
    const evalObj = JSON.parse(evalCreateRes.payload).evaluation;
    node_assert_1.default.ok(evalObj.id);
    // Query evaluations list
    const evalListRes = await app.inject({
        method: 'GET',
        url: `/v1/projects/${projectAId}/evaluations`,
        headers: { authorization: `Bearer ${tokenA}` },
    });
    node_assert_1.default.strictEqual(evalListRes.statusCode, 200);
    const evalList = JSON.parse(evalListRes.payload).evaluations;
    node_assert_1.default.strictEqual(evalList.length, 1);
    // Query evaluation details & results
    const evalGetRes = await app.inject({
        method: 'GET',
        url: `/v1/evaluations/${evalObj.id}`,
        headers: { authorization: `Bearer ${tokenA}` },
    });
    node_assert_1.default.strictEqual(evalGetRes.statusCode, 200);
    const evalResultsRes = await app.inject({
        method: 'GET',
        url: `/v1/evaluations/${evalObj.id}/results`,
        headers: { authorization: `Bearer ${tokenA}` },
    });
    node_assert_1.default.strictEqual(evalResultsRes.statusCode, 200);
    // Query project metrics
    const metricsRes = await app.inject({
        method: 'GET',
        url: `/v1/projects/${projectAId}/metrics`,
        headers: { authorization: `Bearer ${tokenA}` },
    });
    node_assert_1.default.strictEqual(metricsRes.statusCode, 200);
    const metrics = JSON.parse(metricsRes.payload);
    node_assert_1.default.strictEqual(typeof metrics.totalGenerations, 'number');
    node_assert_1.default.strictEqual(typeof metrics.groundingPassRate, 'number');
    // 11. Phase 12: Rate Limiting
    console.log('[Test 11] Rate Limiter Middleware Rejection (429)');
    // Exhaust auth limit with small loop
    let rateLimited = false;
    for (let i = 0; i < 25; i++) {
        const res = await app.inject({
            method: 'POST',
            url: '/v1/auth/login',
            payload: { email: 'userA@example.com', password: 'wrongpassword' },
        });
        if (res.statusCode === 429) {
            rateLimited = true;
            node_assert_1.default.ok(res.headers['retry-after'], 'Rate limited response must include Retry-After header');
            break;
        }
    }
    node_assert_1.default.ok(rateLimited, 'Rate limiter should return 429 after exceeding limit');
    await app.close();
    await database_1.dbManager.close();
    console.log('=== All Phase 9, 11, 12 Integration Tests PASSED Successfully! ===');
}
runTests().catch((err) => {
    console.error('Integration test failed:', err);
    process.exit(1);
});
