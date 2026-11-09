"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = __importDefault(require("node:assert"));
const pg_mem_1 = require("pg-mem");
const database_1 = require("../plugins/database");
const migrate_1 = require("../plugins/migrate");
const document_orchestrator_1 = require("../services/document.orchestrator");
const project_repository_1 = require("../repositories/project.repository");
const user_repository_1 = require("../repositories/user.repository");
const ai_client_1 = require("../clients/ai.client");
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
async function runInvariantTests() {
    console.log('=== Starting Document Ready Invariant Test Suite ===');
    await setupTestDb();
    const user = await user_repository_1.userRepository.createUser({
        email: 'invariant-test@groundguard.io',
        passwordHash: 'hashed_pw',
        name: 'Invariant Tester',
    });
    const project = await project_repository_1.projectRepository.createProject({
        userId: user.id,
        name: 'Invariant Test Project',
    });
    const validPdfBuffer = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
    // Test Case 1: M2 ingest success (all indexes created + chunks > 0) -> status becomes READY
    console.log('[Test 1] Complete M2 Ingest Success -> status is READY');
    const originalIngest = ai_client_1.aiClient.ingest;
    const originalVerifyIndex = ai_client_1.aiClient.verifyIndex;
    ai_client_1.aiClient.ingest = async () => {
        return {
            documentId: 'doc_temp',
            status: 'completed',
            chunksCreated: 2,
            indexStatus: {
                qdrant: true,
                tantivy: true,
                networkx: true,
                graphEdgesCount: 1,
            },
            chunks: [
                { id: 'chk_1', text: 'First chunk', pageNumber: 1, identifiers: [] },
                { id: 'chk_2', text: 'Second chunk', pageNumber: 1, identifiers: [] },
            ],
        };
    };
    ai_client_1.aiClient.verifyIndex = async (docId, projId, expected) => {
        return {
            consistent: true,
            documentId: docId,
            projectId: projId,
            qdrantCount: expected ?? 0,
            tantivyCount: expected ?? 0,
            expectedCount: expected,
        };
    };
    const docReady = await document_orchestrator_1.documentOrchestrator.processDocumentUpload({
        projectId: project.id,
        filename: 'success.pdf',
        fileSize: validPdfBuffer.length,
        mimeType: 'application/pdf',
        fileBuffer: validPdfBuffer,
    });
    node_assert_1.default.strictEqual(docReady.status, 'ready', 'Document must become READY when all indexes succeed');
    node_assert_1.default.strictEqual(docReady.chunksCount, 2, 'Chunks count must match created chunks');
    // Test Case 2: M2 ingest failure -> status MUST NOT become READY
    console.log('[Test 2] M2 Ingest Failure -> status is FAILED (NOT ready)');
    ai_client_1.aiClient.ingest = async () => {
        return {
            documentId: 'doc_temp',
            status: 'failed',
            chunksCreated: 0,
            errorMessage: 'PDF text extraction failed',
        };
    };
    const docFailed = await document_orchestrator_1.documentOrchestrator.processDocumentUpload({
        projectId: project.id,
        filename: 'failed.pdf',
        fileSize: validPdfBuffer.length,
        mimeType: 'application/pdf',
        fileBuffer: validPdfBuffer,
    });
    node_assert_1.default.strictEqual(docFailed.status, 'failed', 'Document must become FAILED when M2 ingest reports failure');
    node_assert_1.default.notStrictEqual(docFailed.status, 'ready', 'Document must NOT become ready on ingest failure');
    // Test Case 3: Partial ingest failure (e.g. Qdrant ok, Tantivy fails) -> status MUST NOT become READY
    console.log('[Test 3] Partial Ingest Failure (Qdrant ok, Tantivy failed) -> status is FAILED');
    ai_client_1.aiClient.ingest = async () => {
        return {
            documentId: 'doc_temp',
            status: 'completed',
            chunksCreated: 1,
            indexStatus: {
                qdrant: true,
                tantivy: false, // Tantivy failed!
                networkx: true,
                graphEdgesCount: 0,
            },
            chunks: [
                { id: 'chk_3', text: 'Third chunk', pageNumber: 1, identifiers: [] },
            ],
        };
    };
    const docPartial = await document_orchestrator_1.documentOrchestrator.processDocumentUpload({
        projectId: project.id,
        filename: 'partial.pdf',
        fileSize: validPdfBuffer.length,
        mimeType: 'application/pdf',
        fileBuffer: validPdfBuffer,
    });
    node_assert_1.default.strictEqual(docPartial.status, 'failed', 'Document must become FAILED on partial index failure');
    node_assert_1.default.notStrictEqual(docPartial.status, 'ready', 'Document must NOT become ready when Tantivy indexing failed');
    // Test Case 4: Zero chunks created -> status MUST NOT become READY
    console.log('[Test 4] Zero Chunks Created -> status is FAILED');
    ai_client_1.aiClient.ingest = async () => {
        return {
            documentId: 'doc_temp',
            status: 'completed',
            chunksCreated: 0,
            indexStatus: {
                qdrant: true,
                tantivy: true,
                networkx: true,
                graphEdgesCount: 0,
            },
            chunks: [],
        };
    };
    const docZeroChunks = await document_orchestrator_1.documentOrchestrator.processDocumentUpload({
        projectId: project.id,
        filename: 'zero_chunks.pdf',
        fileSize: validPdfBuffer.length,
        mimeType: 'application/pdf',
        fileBuffer: validPdfBuffer,
    });
    node_assert_1.default.strictEqual(docZeroChunks.status, 'failed', 'Document must become FAILED when zero chunks were created');
    node_assert_1.default.notStrictEqual(docZeroChunks.status, 'ready', 'Document must NOT become ready with zero chunks');
    // Test Case 5: 3-way Index Parity Mismatch (Postgres=2, Qdrant=1, Tantivy=2) -> status MUST NOT become READY
    console.log('[Test 5] 3-way Index Parity Mismatch -> status is FAILED');
    ai_client_1.aiClient.ingest = async () => {
        return {
            documentId: 'doc_temp',
            status: 'completed',
            chunksCreated: 2,
            indexStatus: {
                qdrant: true,
                tantivy: true,
                networkx: true,
                graphEdgesCount: 1,
            },
            chunks: [
                { id: 'chk_5a', text: 'Chunk 5a', pageNumber: 1, identifiers: [] },
                { id: 'chk_5b', text: 'Chunk 5b', pageNumber: 1, identifiers: [] },
            ],
        };
    };
    ai_client_1.aiClient.verifyIndex = async (docId, projId, expected) => {
        return {
            consistent: false,
            documentId: docId,
            projectId: projId,
            qdrantCount: 1, // Mismatched!
            tantivyCount: expected ?? 0,
            expectedCount: expected,
        };
    };
    const docMismatch = await document_orchestrator_1.documentOrchestrator.processDocumentUpload({
        projectId: project.id,
        filename: 'mismatch.pdf',
        fileSize: validPdfBuffer.length,
        mimeType: 'application/pdf',
        fileBuffer: validPdfBuffer,
    });
    node_assert_1.default.strictEqual(docMismatch.status, 'failed', 'Document must become FAILED on index parity mismatch');
    node_assert_1.default.notStrictEqual(docMismatch.status, 'ready', 'Document must NOT become ready on index parity mismatch');
    // Restore
    ai_client_1.aiClient.ingest = originalIngest;
    ai_client_1.aiClient.verifyIndex = originalVerifyIndex;
    console.log('✅ ALL DOCUMENT READY INVARIANT REGRESSION TESTS PASSED!');
}
runInvariantTests().catch((err) => {
    console.error('Test failed:', err);
    process.exit(1);
});
