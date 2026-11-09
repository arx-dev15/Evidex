"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Regression: recovery must stop issuing provider-backed /recover calls once a generation is cancelled.
 * Repository and M2 client are stubbed (no DB, no LLM).
 */
const node_assert_1 = __importDefault(require("node:assert"));
const recovery_orchestrator_1 = require("../services/recovery.orchestrator");
const generation_repository_1 = require("../repositories/generation.repository");
const generation_events_1 = require("../services/generation-events");
const ai_client_1 = require("../clients/ai.client");
async function run() {
    console.log('=== Recovery cancellation regression ===');
    const genId = 'gen_cancel_during_recovery';
    const claim = (id) => ({
        id, generationId: genId, text: `Pump P-101A flows at 900 gpm (${id}).`, status: 'flagged', label: 'contradiction',
        modelVersion: 'm1', claimIndex: 0,
    });
    const repo = generation_repository_1.generationRepository;
    repo.findGenerationById = async () => ({ id: genId, projectId: 'p1', maxRecoveryAttempts: 2 });
    repo.listClaimsByGenerationId = async () => [claim('c1'), claim('c2')];
    repo.listEvidenceByClaimId = async () => [{ id: 'e1', chunkId: 'k1', documentId: 'd1', text: 'Rated flow is 450 gpm.', metadata: {} }];
    repo.createRecoveryAttempt = async () => ({});
    repo.updateGeneration = async () => ({});
    repo.updateClaim = async () => ({});
    let recoverCalls = 0;
    ai_client_1.aiClient.recover = async (req) => {
        recoverCalls++;
        generation_events_1.generationEvents.markCancelled(genId); // user cancels while the first recovery call is in flight
        return { requestId: 'r', claimId: req.claimId, action: 'abstain', candidateClaim: null, recoveryEvidence: [], modelVersion: 'x', reason: 'silent' };
    };
    await recovery_orchestrator_1.recoveryOrchestrator.recoverGenerationClaims(genId, 'req');
    node_assert_1.default.strictEqual(recoverCalls, 1, `no further /recover calls after cancellation (got ${recoverCalls})`);
    console.log('[OK] recovery stops after cancellation (1 call instead of up to 4)');
    process.exit(0);
}
run().catch((e) => { console.error('FAILED:', e); process.exit(1); });
