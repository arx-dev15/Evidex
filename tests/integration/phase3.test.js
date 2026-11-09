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
const redis_1 = require("../../apps/api/src/plugins/redis");
const project_repository_1 = require("../../apps/api/src/repositories/project.repository");
const document_repository_1 = require("../../apps/api/src/repositories/document.repository");
const migrate_1 = require("../../infra/scripts/migrate");
(0, node_test_1.describe)('GroundGuard Phase 3 Document Ingestion & RAG Foundation Test Suite', () => {
    const app = (0, app_1.buildApp)();
    let userAToken;
    let userAId;
    let userBToken;
    let userBId;
    let projectAId;
    let projectBId;
    let documentAId;
    const validSamplePdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 55 >>\nstream\nBT\n/F1 12 Tf\n72 712 Td\n(Sample GroundGuard PDF Text for RAG testing) Tj\nET\nendstream\nendobj\nxref\n0 5\n0000000000 65535 f\n0000000009 00000 n\n0000000058 00000 n\n0000000115 00000 n\n0000000214 00000 n\ntrailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n318\n%%EOF');
    (0, node_test_1.before)(async () => {
        // Check if live Postgres is reachable; if not, use pg-mem pool for unit/integration tests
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
        const pool = database_1.dbManager.getPool();
        await pool.query("DELETE FROM projects WHERE name LIKE 'Test Project Phase 3%'");
        await pool.query("DELETE FROM users WHERE email LIKE '%@testphase3.com'");
        // Register User A
        const resA = await app.inject({
            method: 'POST',
            url: '/v1/auth/register',
            payload: { email: 'usera@testphase3.com', password: 'Password123!', name: 'User A' },
        });
        const bodyA = JSON.parse(resA.payload);
        userAToken = bodyA.token;
        userAId = bodyA.user.id;
        // Register User B
        const resB = await app.inject({
            method: 'POST',
            url: '/v1/auth/register',
            payload: { email: 'userb@testphase3.com', password: 'Password123!', name: 'User B' },
        });
        const bodyB = JSON.parse(resB.payload);
        userBToken = bodyB.token;
        userBId = bodyB.user.id;
        // Create Project A & Project B
        const projA = await project_repository_1.projectRepository.createProject({ userId: userAId, name: 'Test Project Phase 3 Alpha' });
        projectAId = projA.id;
        const projB = await project_repository_1.projectRepository.createProject({ userId: userBId, name: 'Test Project Phase 3 Beta' });
        projectBId = projB.id;
    });
    (0, node_test_1.after)(async () => {
        try {
            const pool = database_1.dbManager.getPool();
            await pool.query("DELETE FROM documents WHERE filename LIKE 'sample%'");
            await pool.query("DELETE FROM projects WHERE name LIKE 'Test Project Phase 3%'");
            await pool.query("DELETE FROM users WHERE email LIKE '%@testphase3.com'");
            await database_1.dbManager.close();
            await app.close();
            await redis_1.redisManager.close();
        }
        catch (_) { }
    });
    (0, node_test_1.describe)('1. PDF Document Upload & Ingestion Integration', () => {
        (0, node_test_1.test)('1.1 Should upload PDF, persist document metadata, and process ingestion', async () => {
            const boundary = '--------------------------testboundary123';
            const multipartPayload = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
                validSamplePdf,
                Buffer.from(`\r\n--${boundary}--\r\n`),
            ]);
            const res = await app.inject({
                method: 'POST',
                url: `/v1/projects/${projectAId}/documents`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                    'content-type': `multipart/form-data; boundary=${boundary}`,
                },
                payload: multipartPayload,
            });
            node_assert_1.default.strictEqual(res.statusCode, 201);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(body.document);
            node_assert_1.default.ok(body.document.id.startsWith('doc_'));
            node_assert_1.default.strictEqual(body.document.projectId, projectAId);
            node_assert_1.default.strictEqual(body.document.filename, 'sample.pdf');
            node_assert_1.default.ok(body.document.status);
            documentAId = body.document.id;
            // Verify PostgreSQL persistence
            const dbDoc = await document_repository_1.documentRepository.findDocumentById(documentAId);
            node_assert_1.default.ok(dbDoc);
            node_assert_1.default.strictEqual(dbDoc.projectId, projectAId);
        });
        (0, node_test_1.test)('1.2 Should list documents in Project A correctly', async () => {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/projects/${projectAId}/documents`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(Array.isArray(body.documents));
            node_assert_1.default.strictEqual(body.documents.length, 1);
            node_assert_1.default.strictEqual(body.documents[0].id, documentAId);
        });
        (0, node_test_1.test)('1.3 Should get single Document A details by documentId', async () => {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/documents/${documentAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.document.id, documentAId);
        });
        (0, node_test_1.test)('1.4 Should get Document A status', async () => {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/documents/${documentAId}/status`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.documentId, documentAId);
            node_assert_1.default.ok(body.status);
        });
    });
    (0, node_test_1.describe)('2. Strict Multi-Tenant Isolation Invariants', () => {
        (0, node_test_1.test)('2.1 MANDATORY: User B cannot upload documents to User A project (404)', async () => {
            const boundary = '--------------------------testboundary123';
            const multipartPayload = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="hacked.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
                validSamplePdf,
                Buffer.from(`\r\n--${boundary}--\r\n`),
            ]);
            const res = await app.inject({
                method: 'POST',
                url: `/v1/projects/${projectAId}/documents`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                    'content-type': `multipart/form-data; boundary=${boundary}`,
                },
                payload: multipartPayload,
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
        });
        (0, node_test_1.test)('2.2 MANDATORY: User B listing /v1/projects/:projectIdA/documents returns 404', async () => {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/projects/${projectAId}/documents`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
        });
        (0, node_test_1.test)('2.3 MANDATORY: User B reading GET /v1/documents/:documentIdA returns 404', async () => {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/documents/${documentAId}`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
        });
        (0, node_test_1.test)('2.4 MANDATORY: User B reading GET /v1/documents/:documentIdA/status returns 404', async () => {
            const res = await app.inject({
                method: 'GET',
                url: `/v1/documents/${documentAId}/status`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
        });
        (0, node_test_1.test)('2.5 MANDATORY: User B deleting DELETE /v1/documents/:documentIdA returns 404', async () => {
            const res = await app.inject({
                method: 'DELETE',
                url: `/v1/documents/${documentAId}`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 404);
        });
    });
    (0, node_test_1.describe)('3. Input Validation & Error Sanitization', () => {
        (0, node_test_1.test)('3.1 Should reject non-PDF text file upload with 400 Bad Request', async () => {
            const boundary = '--------------------------testboundary456';
            const invalidPayload = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="invalid.txt"\r\nContent-Type: text/plain\r\n\r\n`),
                Buffer.from('Hello plain text file not a pdf'),
                Buffer.from(`\r\n--${boundary}--\r\n`),
            ]);
            const res = await app.inject({
                method: 'POST',
                url: `/v1/projects/${projectAId}/documents`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                    'content-type': `multipart/form-data; boundary=${boundary}`,
                },
                payload: invalidPayload,
            });
            node_assert_1.default.strictEqual(res.statusCode, 400);
            const body = JSON.parse(res.payload);
            node_assert_1.default.strictEqual(body.error.code, 'BAD_REQUEST');
            node_assert_1.default.ok(body.error.message.includes('not a valid PDF'));
        });
        (0, node_test_1.test)('3.2 Should reject empty file upload with 400 Bad Request', async () => {
            const boundary = '--------------------------testboundary789';
            const emptyPayload = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="empty.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
                Buffer.from(''),
                Buffer.from(`\r\n--${boundary}--\r\n`),
            ]);
            const res = await app.inject({
                method: 'POST',
                url: `/v1/projects/${projectAId}/documents`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                    'content-type': `multipart/form-data; boundary=${boundary}`,
                },
                payload: emptyPayload,
            });
            node_assert_1.default.strictEqual(res.statusCode, 400);
        });
    });
    (0, node_test_1.describe)('4. Atomic Deletion & Cascading Cleanups', () => {
        (0, node_test_1.test)('4.1 User A DELETE /v1/documents/:documentIdA succeeds', async () => {
            const res = await app.inject({
                method: 'DELETE',
                url: `/v1/documents/${documentAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
            const body = JSON.parse(res.payload);
            node_assert_1.default.ok(body.message.includes('deleted successfully'));
            // Verify subsequent GET returns 404
            const getRes = await app.inject({
                method: 'GET',
                url: `/v1/documents/${documentAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(getRes.statusCode, 404);
        });
    });
    (0, node_test_1.describe)('5. Phase 1 & Phase 2 Regressions Check', () => {
        (0, node_test_1.test)('5.1 /health should return 200 OK', async () => {
            const res = await app.inject({
                method: 'GET',
                url: '/health',
            });
            node_assert_1.default.strictEqual(res.statusCode, 200);
        });
        (0, node_test_1.test)('5.2 GET /v1/auth/me should return User A context', async () => {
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
        });
    });
});
