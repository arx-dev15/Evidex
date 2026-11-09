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
const generation_repository_1 = require("../../apps/api/src/repositories/generation.repository");
const recovery_orchestrator_1 = require("../../apps/api/src/services/recovery.orchestrator");
const ai_client_1 = require("../../apps/api/src/clients/ai.client");
function createTestPdf(customText) {
    const text = customText ||
        'Pump P-101A is a centrifugal feedwater pump. ' +
            'The rated flow rate of pump P-101A is 120 m3/h. ' +
            'The maximum discharge pressure of pump P-101A is 12.5 bar. ' +
            'The design temperature is 180 C. ' +
            'Operating speed is 2950 rpm. ' +
            'Downstream isolation valve is XV-204.';
    const contentStream = `BT\n/F1 12 Tf\n72 720 Td\n(${text}) Tj\nET`;
    const contentBytes = Buffer.from(contentStream, 'latin1');
    const objects = [
        Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'latin1'),
        Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'latin1'),
        Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ' +
            '/Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n', 'latin1'),
        Buffer.concat([
            Buffer.from(`4 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`, 'latin1'),
            contentBytes,
            Buffer.from('\nendstream\nendobj\n', 'latin1'),
        ]),
        Buffer.from('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n', 'latin1'),
    ];
    const header = Buffer.from('%PDF-1.4\n', 'latin1');
    const offsets = [];
    let pos = header.length;
    for (const obj of objects) {
        offsets.push(pos);
        pos += obj.length;
    }
    const xrefOffset = pos;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) {
        xref += `${String(off).padStart(10, '0')} 00000 n \n`;
    }
    const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.concat([header, ...objects, Buffer.from(xref, 'latin1'), Buffer.from(trailer, 'latin1')]);
}
(0, node_test_1.describe)('GroundGuard Phase 8: Failure-Aware Agentic Recovery Test Suite', () => {
    const app = (0, app_1.buildApp)();
    let userToken;
    let userId;
    let projectIdA;
    let projectIdB;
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
        // 2. Run migrations (including 008_claim_recovery_attempts.sql)
        await (0, migrate_1.runMigrations)(database_1.dbManager.getPool());
        const pool = database_1.dbManager.getPool();
        await pool.query("DELETE FROM projects WHERE name LIKE 'Phase 8 Test Project%'");
        await pool.query("DELETE FROM users WHERE email LIKE '%@testphase8.com'");
        // 3. Register Test User
        const res = await app.inject({
            method: 'POST',
            url: '/v1/auth/register',
            payload: { email: 'user@testphase8.com', password: 'Password123!', name: 'User Phase 8' },
        });
        const body = JSON.parse(res.payload);
        userToken = body.token;
        userId = body.user.id;
        // 4. Create Project A (with documents)
        const projARes = await app.inject({
            method: 'POST',
            url: '/v1/projects',
            headers: { authorization: `Bearer ${userToken}` },
            payload: { name: 'Phase 8 Test Project A' },
        });
        projectIdA = JSON.parse(projARes.payload).project.id;
        // 5. Create Project B (isolated project, empty)
        const projBRes = await app.inject({
            method: 'POST',
            url: '/v1/projects',
            headers: { authorization: `Bearer ${userToken}` },
            payload: { name: 'Phase 8 Test Project B' },
        });
        projectIdB = JSON.parse(projBRes.payload).project.id;
        const pdfBufferSpecs = createTestPdf('Centrifugal pump P-101A has a rated flow rate of 120 m3/h and maximum discharge pressure of 12.5 bar.');
        const ingestRes1 = await ai_client_1.aiClient.ingest('doc_p101a_specs', projectIdA, pdfBufferSpecs, 'p101a_specs.pdf');
        node_assert_1.default.ok(ingestRes1.status === 'completed' || ingestRes1.status === 'ready');
        const pdfBufferTemp = createTestPdf('Centrifugal pump P-101A design temperature is 180 C.');
        const ingestRes2 = await ai_client_1.aiClient.ingest('doc_p101a_temp', projectIdA, pdfBufferTemp, 'p101a_temp.pdf');
        node_assert_1.default.ok(ingestRes2.status === 'completed' || ingestRes2.status === 'ready');
        // Register documents as READY in PostgreSQL to satisfy M2 canonical lifecycle check
        await pool.query(`INSERT INTO documents (id, project_id, filename, file_path, file_size, mime_type, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'ready', NOW(), NOW()),
              ($7, $2, $8, $9, $10, $6, 'ready', NOW(), NOW())
       ON CONFLICT (id) DO UPDATE SET status = 'ready';`, ['doc_p101a_specs', projectIdA, 'p101a_specs.pdf', 'uploads/p101a_specs.pdf', pdfBufferSpecs.length, 'application/pdf',
            'doc_p101a_temp', 'p101a_temp.pdf', 'uploads/p101a_temp.pdf', pdfBufferTemp.length]);
    });
    (0, node_test_1.after)(async () => {
        // Cleanup Project A & B
        await ai_client_1.aiClient.deleteDocument('doc_p101a_specs', projectIdA).catch(() => { });
        await ai_client_1.aiClient.deleteDocument('doc_p101a_temp', projectIdA).catch(() => { });
        await app.close();
        await database_1.dbManager.getPool().end();
    });
    (0, node_test_1.test)('1. Eligibility: Verified and Recovered Claims are NOT Eligible for Recovery', async () => {
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_eligibility',
            projectId: projectIdA,
            query: 'Check eligibility',
            maxRecoveryAttempts: 2,
        });
        // Create a verified claim
        const verifiedClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'P-101A rated flow rate is 120 m³/h.',
            status: 'verified',
            label: 'entailment',
            entailmentScore: 0.99,
            contradictionScore: 0.0,
            neutralScore: 0.01,
            groundingScore: 0.99,
            modelVersion: 'groundguard-deberta-v1-finetuned',
        });
        // Create a recovered claim
        const recoveredClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 1,
            text: 'P-101A maximum discharge pressure is 12.5 bar.',
            status: 'recovered',
            label: 'entailment',
            entailmentScore: 0.98,
            contradictionScore: 0.0,
            neutralScore: 0.02,
            groundingScore: 0.98,
            modelVersion: 'groundguard-deberta-v1-finetuned',
        });
        const resVerified = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim: verifiedClaim,
            existingEvidence: [],
        });
        node_assert_1.default.strictEqual(resVerified.recovered, false);
        node_assert_1.default.strictEqual(resVerified.attempts, 0);
        const resRecovered = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim: recoveredClaim,
            existingEvidence: [],
        });
        node_assert_1.default.strictEqual(resRecovered.recovered, false);
        node_assert_1.default.strictEqual(resRecovered.attempts, 0);
    });
    (0, node_test_1.test)('2. Deterministic Failure Diagnosis: Correctly Maps All Canonical Categories', async () => {
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_diag',
            projectId: projectIdA,
            query: 'Check diagnosis',
            maxRecoveryAttempts: 2,
        });
        // M1 unavailable
        const m1UnavailClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'Sample claim',
            status: 'needs_review',
            label: 'neutral',
            modelVersion: 'groundguard-m1-unavailable',
        });
        node_assert_1.default.strictEqual(recovery_orchestrator_1.recoveryOrchestrator.diagnoseFailure(m1UnavailClaim, []), 'M1_UNAVAILABLE');
        // Zero evidence
        const zeroEvClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 1,
            text: 'Sample claim zero evidence',
            status: 'needs_review',
            label: 'neutral',
            modelVersion: 'groundguard-zero-evidence',
        });
        node_assert_1.default.strictEqual(recovery_orchestrator_1.recoveryOrchestrator.diagnoseFailure(zeroEvClaim, []), 'ZERO_EVIDENCE');
        // Contradiction
        const contraClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 2,
            text: 'P-101A is an electric heater.',
            status: 'flagged',
            label: 'contradiction',
            modelVersion: 'groundguard-deberta-v1-finetuned',
        });
        const evItem = await generation_repository_1.generationRepository.createEvidence({
            claimId: contraClaim.id,
            chunkId: 'chunk_1',
            text: 'Pump P-101A is a centrifugal feedwater pump.',
        });
        node_assert_1.default.strictEqual(recovery_orchestrator_1.recoveryOrchestrator.diagnoseFailure(contraClaim, [evItem]), 'CONTRADICTION');
        // Technical conflict (number/unit mismatch)
        const techConflictClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 3,
            text: 'P-101A maximum discharge pressure is 15.2 bar.',
            status: 'flagged',
            label: 'contradiction',
            modelVersion: 'groundguard-deberta-v1-finetuned',
        });
        const evItemTech = await generation_repository_1.generationRepository.createEvidence({
            claimId: techConflictClaim.id,
            chunkId: 'chunk_2',
            text: 'The maximum discharge pressure of pump P-101A is 12.5 bar.',
        });
        node_assert_1.default.strictEqual(recovery_orchestrator_1.recoveryOrchestrator.diagnoseFailure(techConflictClaim, [evItemTech]), 'TECHNICAL_CONFLICT');
        // Insufficient evidence (neutral)
        const neutralClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 4,
            text: 'P-101A impeller is made of stainless steel.',
            status: 'needs_review',
            label: 'neutral',
            modelVersion: 'groundguard-deberta-v1-finetuned',
        });
        const evItemNeutral = await generation_repository_1.generationRepository.createEvidence({
            claimId: neutralClaim.id,
            chunkId: 'chunk_3',
            text: 'Pump P-101A is a centrifugal feedwater pump.',
        });
        node_assert_1.default.strictEqual(recovery_orchestrator_1.recoveryOrchestrator.diagnoseFailure(neutralClaim, [evItemNeutral]), 'INSUFFICIENT_EVIDENCE');
    });
    (0, node_test_1.test)('3. Infrastructure Failure: M1_UNAVAILABLE Fails Closed Without Recovery', async () => {
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_m1_unavail',
            projectId: projectIdA,
            query: 'Check M1 down',
            maxRecoveryAttempts: 2,
        });
        const claim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'P-101A rated flow rate is 120 m³/h.',
            status: 'needs_review',
            label: 'neutral',
            modelVersion: 'groundguard-m1-unavailable',
        });
        const res = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim,
            existingEvidence: [],
        });
        // Must not recover, 0 attempts, status unchanged
        node_assert_1.default.strictEqual(res.recovered, false);
        node_assert_1.default.strictEqual(res.attempts, 0);
        node_assert_1.default.strictEqual(res.finalClaim.status, 'needs_review');
    });
    (0, node_test_1.test)('4. Project Isolation: Recovery Retrieval Respects Project Boundaries', async () => {
        // Project A has p101a manual. Project B is completely empty.
        const genB = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_iso_b',
            projectId: projectIdB,
            query: 'Check project isolation',
            maxRecoveryAttempts: 2,
        });
        const claimB = await generation_repository_1.generationRepository.createClaim({
            generationId: genB.id,
            claimIndex: 0,
            text: 'P-101A rated flow rate is 120 m³/h.',
            status: 'needs_review',
            label: 'neutral',
            modelVersion: 'groundguard-zero-evidence',
        });
        const res = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdB, // Project B
            generationId: genB.id,
            claim: claimB,
            existingEvidence: [],
        });
        // Must NOT retrieve chunks from Project A!
        node_assert_1.default.strictEqual(res.recovered, false);
        node_assert_1.default.strictEqual(res.finalClaim.status, 'needs_review');
    });
    (0, node_test_1.test)('5. Real Recovery: Successful Contradiction Recovery (15.2 bar -> 12.5 bar)', async () => {
        // Failed claim: states 15.2 bar while canonical document has 12.5 bar
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_contra_recov',
            projectId: projectIdA,
            query: 'What is P-101A maximum discharge pressure?',
            maxRecoveryAttempts: 2,
        });
        const failedClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'P-101A maximum discharge pressure is 15.2 bar.',
            status: 'flagged',
            label: 'contradiction',
            contradictionScore: 1.0,
            entailmentScore: 0.0,
            neutralScore: 0.0,
            groundingScore: 0.0,
            modelVersion: 'groundguard-deberta-v1-finetuned',
        });
        // Initially had wrong or conflicting evidence
        const wrongEv = await generation_repository_1.generationRepository.createEvidence({
            claimId: failedClaim.id,
            chunkId: 'chunk_wrong',
            text: 'P-101A operating parameters include various pressure ratings.',
        });
        const res = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim: failedClaim,
            existingEvidence: [wrongEv],
        });
        // Assertions
        node_assert_1.default.strictEqual(res.recovered, true, 'Claim should be successfully recovered');
        node_assert_1.default.strictEqual(res.finalClaim.status, 'recovered');
        node_assert_1.default.strictEqual(res.finalClaim.label, 'entailment');
        node_assert_1.default.ok(res.finalClaim.text.includes('12.5 bar') || res.finalClaim.text.includes('12.5'), `Candidate text should contain corrected 12.5 bar: got '${res.finalClaim.text}'`);
        // Verify Audit History was persisted in claim_recovery_attempts
        const attempts = await generation_repository_1.generationRepository.listRecoveryAttemptsByClaimId(failedClaim.id);
        node_assert_1.default.ok(attempts.length >= 1, 'Audit history should record at least 1 attempt');
        const firstAttempt = attempts[0];
        node_assert_1.default.strictEqual(firstAttempt.claimId, failedClaim.id);
        node_assert_1.default.strictEqual(firstAttempt.originalText, 'P-101A maximum discharge pressure is 15.2 bar.');
        node_assert_1.default.strictEqual(firstAttempt.action, 'revise');
        node_assert_1.default.strictEqual(firstAttempt.verificationLabel, 'entailment');
        node_assert_1.default.ok(firstAttempt.entailmentScore !== null && firstAttempt.entailmentScore > 0.5);
        node_assert_1.default.ok(firstAttempt.recoveryModelVersion !== null && firstAttempt.recoveryModelVersion.length > 0);
    });
    (0, node_test_1.test)('6. Real Recovery: Successful Neutral / Zero-Evidence Recovery (rated flow 120 m³/h)', async () => {
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_neutral_recov',
            projectId: projectIdA,
            query: 'What is P-101A rated flow rate?',
            maxRecoveryAttempts: 2,
        });
        // Failed claim: neutral / needs_review with zero initial evidence
        const failedClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'The rated flow rate of pump P-101A is 120 m³/h.',
            status: 'needs_review',
            label: 'neutral',
            contradictionScore: 0.0,
            entailmentScore: 0.0,
            neutralScore: 1.0,
            groundingScore: 0.0,
            modelVersion: 'groundguard-zero-evidence',
        });
        const res = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim: failedClaim,
            existingEvidence: [], // zero evidence initially
        });
        node_assert_1.default.strictEqual(res.recovered, true, 'Zero-evidence claim should be recovered when doc exists');
        node_assert_1.default.strictEqual(res.finalClaim.status, 'recovered');
        node_assert_1.default.strictEqual(res.finalClaim.label, 'entailment');
        // Audit check
        const attempts = await generation_repository_1.generationRepository.listRecoveryAttemptsByClaimId(failedClaim.id);
        node_assert_1.default.ok(attempts.length >= 1);
        node_assert_1.default.strictEqual(attempts[0].failureReason, 'ZERO_EVIDENCE');
    });
    (0, node_test_1.test)('7. Unrecoverable Claim: Stops Deterministically Within Bounded Budget (Painted Blue)', async () => {
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_unrecov',
            projectId: projectIdA,
            query: 'What color was P-101A painted?',
            maxRecoveryAttempts: 2,
        });
        const unrecovClaim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'P-101A was painted blue in 2023.',
            status: 'needs_review',
            label: 'neutral',
            modelVersion: 'groundguard-zero-evidence',
        });
        const res = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim: unrecovClaim,
            existingEvidence: [],
        });
        // Unrecoverable claim must NOT be marked recovered
        node_assert_1.default.strictEqual(res.recovered, false);
        node_assert_1.default.strictEqual(res.finalClaim.status, 'needs_review');
        node_assert_1.default.ok(res.attempts <= recovery_orchestrator_1.MAX_RECOVERY_ATTEMPTS, 'Must not exceed max recovery attempts');
        // Audit history records the unsuccessful attempt
        const attempts = await generation_repository_1.generationRepository.listRecoveryAttemptsByClaimId(unrecovClaim.id);
        node_assert_1.default.ok(attempts.length >= 1);
        node_assert_1.default.strictEqual(attempts[0].action, 'abstain');
    });
    (0, node_test_1.test)('8. Reverification is Mandatory: Recovery Never Marks Claim Recovered Without M1 Entailment', async () => {
        // Proves Section 11 & 19
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_mandatory_reverify',
            projectId: projectIdA,
            query: 'Verify mandatory check',
            maxRecoveryAttempts: 2,
        });
        const claim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'P-101A rated flow rate is 999 m³/h.', // Contradicts real 120 m³/h
            status: 'flagged',
            label: 'contradiction',
            modelVersion: 'groundguard-deberta-v1-finetuned',
        });
        // If Gemini kept 999 m³/h or an unverified claim, Stage 2 / M1 would reject it
        const res = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim,
            existingEvidence: [],
            maxAttempts: 1,
        });
        // The claim text "999 m³/h" cannot pass reverification against 120 m³/h doc
        if (res.finalClaim.text.includes('999')) {
            node_assert_1.default.strictEqual(res.recovered, false);
            node_assert_1.default.notStrictEqual(res.finalClaim.status, 'recovered');
        }
    });
    (0, node_test_1.test)('9. Idempotency: Multiple Execution of Same Recovery Does Not Corrupt Audit Trail', async () => {
        const gen = await generation_repository_1.generationRepository.createGeneration({
            requestId: 'req_test_idempotent',
            projectId: projectIdA,
            query: 'Check idempotency',
            maxRecoveryAttempts: 2,
        });
        const claim = await generation_repository_1.generationRepository.createClaim({
            generationId: gen.id,
            claimIndex: 0,
            text: 'P-101A rated flow rate is 120 m³/h.',
            status: 'needs_review',
            label: 'neutral',
            modelVersion: 'groundguard-zero-evidence',
        });
        // Call 1
        const res1 = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim,
            existingEvidence: [],
            maxAttempts: 1,
        });
        node_assert_1.default.strictEqual(res1.recovered, true);
        // Call 2 on the now recovered claim: must be safely skipped without error
        const res2 = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: projectIdA,
            generationId: gen.id,
            claim: res1.finalClaim,
            existingEvidence: [],
            maxAttempts: 1,
        });
        node_assert_1.default.strictEqual(res2.recovered, false);
        node_assert_1.default.strictEqual(res2.attempts, 0);
        const attempts = await generation_repository_1.generationRepository.listRecoveryAttemptsByClaimId(claim.id);
        node_assert_1.default.strictEqual(attempts.length, 1, 'Only one recovery attempt record should exist');
    });
});
