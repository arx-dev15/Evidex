"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_assert_1 = __importDefault(require("node:assert"));
const node_test_1 = require("node:test");
const pg_mem_1 = require("pg-mem");
const app_1 = require("../../apps/api/src/app");
const database_1 = require("../../apps/api/src/plugins/database");
const redis_1 = require("../../apps/api/src/plugins/redis");
const project_repository_1 = require("../../apps/api/src/repositories/project.repository");
const migrate_1 = require("../../infra/scripts/migrate");
const ai_client_1 = require("../../apps/api/src/clients/ai.client");
(0, node_test_1.describe)('GroundGuard Phase 3: Secure Ingestion + Knowledge Indexing Foundation Test Suite', () => {
    const app = (0, app_1.buildApp)();
    let userAToken;
    let userAId;
    let userBToken;
    let userBId;
    let projectAId;
    let projectBId;
    let documentAId;
    // Valid PDF buffers generated and verified with docling
    const samplePdfWithRelations = node_fs_1.default.readFileSync(node_path_1.default.resolve(__dirname, '../fixtures/test_relations.pdf'));
    const samplePdfNoRelations = node_fs_1.default.readFileSync(node_path_1.default.resolve(__dirname, '../fixtures/test_no_rel.pdf'));
    const samplePdfProjectB = node_fs_1.default.readFileSync(node_path_1.default.resolve(__dirname, '../fixtures/test_beta.pdf'));
    (0, node_test_1.before)(async () => {
        // Check if live Postgres is reachable; if not, use pg-mem pool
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
        // Run migrations including 003_chunk_lineage_metadata.sql
        await (0, migrate_1.runMigrations)(database_1.dbManager.getPool());
        const pool = database_1.dbManager.getPool();
        await pool.query("DELETE FROM projects WHERE name LIKE 'Knowledge Test Project%'");
        await pool.query("DELETE FROM users WHERE email LIKE '%@knowledgetest.com'");
        // Register User A
        const resA = await app.inject({
            method: 'POST',
            url: '/v1/auth/register',
            payload: { email: 'usera@knowledgetest.com', password: 'Password123!', name: 'User A' },
        });
        const bodyA = JSON.parse(resA.payload);
        userAToken = bodyA.token;
        userAId = bodyA.user.id;
        // Register User B
        const resB = await app.inject({
            method: 'POST',
            url: '/v1/auth/register',
            payload: { email: 'userb@knowledgetest.com', password: 'Password123!', name: 'User B' },
        });
        const bodyB = JSON.parse(resB.payload);
        userBToken = bodyB.token;
        userBId = bodyB.user.id;
        // Create Project A and Project B
        const projA = await project_repository_1.projectRepository.createProject({ userId: userAId, name: 'Knowledge Test Project Alpha' });
        projectAId = projA.id;
        const projB = await project_repository_1.projectRepository.createProject({ userId: userBId, name: 'Knowledge Test Project Beta' });
        projectBId = projB.id;
    });
    (0, node_test_1.after)(async () => {
        try {
            const pool = database_1.dbManager.getPool();
            await pool.query("DELETE FROM documents WHERE filename LIKE 'sample%'");
            await pool.query("DELETE FROM projects WHERE name LIKE 'Knowledge Test Project%'");
            await pool.query("DELETE FROM users WHERE email LIKE '%@knowledgetest.com'");
            await database_1.dbManager.close();
            await app.close();
            await redis_1.redisManager.close();
        }
        catch (_) { }
    });
    (0, node_test_1.describe)('1. Multi-Store Ingestion & Verification (PostgreSQL, Qdrant, Tantivy, NetworkX)', () => {
        (0, node_test_1.test)('1.1 Should upload PDF with tags and relations, resulting in status=ready across all stores', async () => {
            const boundary = '--------------------------boundaryPhase3Knowledge';
            const multipartPayload = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample_relations.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
                samplePdfWithRelations,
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
            node_assert_1.default.strictEqual(body.document.projectId, projectAId);
            node_assert_1.default.strictEqual(body.document.status, 'ready');
            node_assert_1.default.ok(body.document.chunksCount > 0);
            documentAId = body.document.id;
            // Verify PostgreSQL Canonical persistence with Lineage
            const pool = database_1.dbManager.getPool();
            const chunksRes = await pool.query('SELECT id, document_id, identifiers FROM chunks WHERE document_id = $1', [documentAId]);
            node_assert_1.default.ok(chunksRes.rows.length > 0);
            // Verify M2 Sanity Endpoint (Qdrant dense + Tantivy lexical + NetworkX relation)
            const sanityRes = await fetch(`http://localhost:8000/sanity/search?projectId=${projectAId}&query=P-101A`);
            node_assert_1.default.strictEqual(sanityRes.status, 200);
            const sanityData = await sanityRes.json();
            // Qdrant verification
            node_assert_1.default.ok(Array.isArray(sanityData.qdrantHits));
            node_assert_1.default.ok(sanityData.qdrantHits.length > 0);
            node_assert_1.default.strictEqual(sanityData.qdrantHits[0].projectId, projectAId);
            // Tantivy verification
            node_assert_1.default.ok(Array.isArray(sanityData.tantivyHits));
            node_assert_1.default.ok(sanityData.tantivyHits.length > 0);
            node_assert_1.default.ok(sanityData.tantivyHits[0].text.includes('P-101A'));
            // NetworkX relation verification: Valve V-204 is upstream of pump P-101A
            node_assert_1.default.ok(Array.isArray(sanityData.graphRelations));
            node_assert_1.default.ok(sanityData.graphRelations.length > 0);
            const edge = sanityData.graphRelations[0];
            node_assert_1.default.strictEqual(edge.relation, 'upstream_of');
            node_assert_1.default.strictEqual(edge.provenance.documentId, documentAId);
        });
        (0, node_test_1.test)('1.2 Ingestion with co-occurring entities without predicate records 0 edges (Zero-Relation Success Invariant)', async () => {
            const boundary = '--------------------------boundaryPhase3NoRel';
            const multipartPayload = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample_no_relations.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
                samplePdfNoRelations,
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
            node_assert_1.default.strictEqual(body.document.status, 'ready');
            // Query relations for TK-500: should be 0 because entities appeared without relational predicate
            const sanityRes = await fetch(`http://localhost:8000/sanity/search?projectId=${projectAId}&query=TK-500`);
            const sanityData = await sanityRes.json();
            node_assert_1.default.strictEqual(sanityData.graphRelations.length, 0, 'Must NOT fabricate edges without directional predicate');
        });
    });
    (0, node_test_1.describe)('2. Multi-Tenant Project Isolation Inside Candidate Generation', () => {
        (0, node_test_1.test)('2.1 Ingest document in Project B and verify zero cross-project leakage', async () => {
            const boundary = '--------------------------boundaryPhase3Beta';
            const multipartPayload = Buffer.concat([
                Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample_beta.pdf"\r\nContent-Type: application/pdf\r\n\r\n`),
                samplePdfProjectB,
                Buffer.from(`\r\n--${boundary}--\r\n`),
            ]);
            const resB = await app.inject({
                method: 'POST',
                url: `/v1/projects/${projectBId}/documents`,
                headers: {
                    authorization: `Bearer ${userBToken}`,
                    'content-type': `multipart/form-data; boundary=${boundary}`,
                },
                payload: multipartPayload,
            });
            node_assert_1.default.strictEqual(resB.statusCode, 201);
            // Query Project B for Project A's secret tag P-101A
            const leakCheck = await fetch(`http://localhost:8000/sanity/search?projectId=${projectBId}&query=P-101A`);
            const leakData = await leakCheck.json();
            // Qdrant must return 0 Project A hits
            node_assert_1.default.strictEqual(leakData.qdrantHits.filter((h) => h.projectId === projectAId).length, 0);
            // Tantivy must return 0 hits for P-101A in Project B
            node_assert_1.default.strictEqual(leakData.tantivyHits.length, 0, 'Tantivy candidate generation must enforce projectId');
            // NetworkX must return 0 relations for Project B
            node_assert_1.default.strictEqual(leakData.graphRelations.length, 0);
        });
        (0, node_test_1.test)('2.2 Hybrid Retrieve endpoint enforces Project Isolation and PostgreSQL Ready validation', async () => {
            const retrieveRes = await ai_client_1.aiClient.retrieve({
                projectId: projectAId,
                query: 'P-101A',
                topK: 5,
            });
            node_assert_1.default.ok(Array.isArray(retrieveRes.results));
            node_assert_1.default.ok(retrieveRes.results.length > 0);
            node_assert_1.default.ok(retrieveRes.results.some((r) => r.text.includes('P-101A')));
            // Retrieve in Project B for Project A content returns 0 results from Project A
            const retrieveResB = await ai_client_1.aiClient.retrieve({
                projectId: projectBId,
                query: 'P-101A',
                topK: 5,
            });
            node_assert_1.default.strictEqual(retrieveResB.results.filter((r) => r.text.includes('P-101A')).length, 0, 'Project B must not leak P-101A');
            node_assert_1.default.strictEqual(retrieveResB.results.filter((r) => r.documentId === documentAId).length, 0, 'Project B must not return Document A chunks');
        });
    });
    (0, node_test_1.describe)('3. Fail-Closed Deletion Cleanliness', () => {
        (0, node_test_1.test)('3.1 DELETE /v1/documents/:documentId purges Qdrant, Tantivy, and NetworkX before PostgreSQL', async () => {
            const delRes = await app.inject({
                method: 'DELETE',
                url: `/v1/documents/${documentAId}`,
                headers: {
                    authorization: `Bearer ${userAToken}`,
                },
            });
            node_assert_1.default.strictEqual(delRes.statusCode, 200);
            // Subsequent retrieval in Project A for Document A content should be 0
            const afterSearch = await fetch(`http://localhost:8000/sanity/search?projectId=${projectAId}&query=upstream`);
            const afterData = await afterSearch.json();
            // Qdrant points purged
            node_assert_1.default.strictEqual(afterData.qdrantHits.filter((h) => h.documentId === documentAId).length, 0);
            // Tantivy documents purged
            node_assert_1.default.strictEqual(afterData.tantivyHits.filter((h) => h.documentId === documentAId).length, 0);
            // NetworkX edges purged
            node_assert_1.default.strictEqual(afterData.graphRelations.filter((r) => r.provenance?.documentId === documentAId).length, 0);
            // PostgreSQL cascade
            const pool = database_1.dbManager.getPool();
            const chunksLeft = await pool.query('SELECT id FROM chunks WHERE document_id = $1', [documentAId]);
            node_assert_1.default.strictEqual(chunksLeft.rows.length, 0);
        });
    });
});
