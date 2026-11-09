"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.verificationOrchestrator = exports.VerificationOrchestrator = void 0;
const generation_repository_1 = require("../repositories/generation.repository");
const ml_client_1 = require("../clients/ml.client");
const technical_checks_1 = require("./technical-checks");
const evidence_context_1 = require("./evidence-context");
class VerificationOrchestrator {
    /**
     * Evaluates the Dual-Stage Decision Policy composing Stage 1 M1 inference with Stage 2 technical checks:
     * - Deterministic Technical Conflict always overrides M1 entailment to contradiction / flagged
     * - M1 entailment + Technical PASS -> entailment / verified
     * - M1 contradiction -> contradiction / flagged
     * - M1 neutral -> neutral / needs_review
     * - FORBIDDEN: recovered is never used in Phase 7
     */
    composeDecision(m1Label, m1Scores, groundingScore, techCheck) {
        const rawEnt = Number(m1Scores?.entailment ?? 0);
        const rawContra = Number(m1Scores?.contradiction ?? 0);
        const rawNeut = Number(m1Scores?.neutral ?? 0);
        const sum = rawEnt + rawContra + rawNeut;
        let entailmentScore = 0.0;
        let contradictionScore = 0.0;
        let neutralScore = 1.0;
        if (Number.isFinite(sum) && sum > 0) {
            entailmentScore = Math.max(0, Math.min(1, rawEnt / sum));
            contradictionScore = Math.max(0, Math.min(1, rawContra / sum));
            neutralScore = Math.max(0, Math.min(1, rawNeut / sum));
        }
        let finalLabel = 'neutral';
        let finalStatus = 'needs_review';
        let finalGrounding = Number(groundingScore ?? 0);
        if (!techCheck.passed) {
            // Stage 2 Deterministic Conflict detected:
            // Hard failure: objective engineering discrepancies (units, numbers, signs, tags)
            // strictly override semantic similarity to contradiction
            finalLabel = 'contradiction';
            finalStatus = 'flagged';
            contradictionScore = 1.0;
            entailmentScore = 0.0;
            neutralScore = 0.0;
            finalGrounding = 0.0;
        }
        else {
            if (m1Label === 'entailment') {
                finalLabel = 'entailment';
                finalStatus = 'verified';
            }
            else if (m1Label === 'contradiction') {
                finalLabel = 'contradiction';
                finalStatus = 'flagged';
            }
            else {
                finalLabel = 'neutral';
                finalStatus = 'needs_review';
            }
        }
        return {
            finalStatus,
            finalLabel,
            scores: {
                entailment: Math.round(entailmentScore * 10000) / 10000,
                contradiction: Math.round(contradictionScore * 10000) / 10000,
                neutral: Math.round(neutralScore * 10000) / 10000,
            },
            groundingScore: Math.round(finalGrounding * 10000) / 10000,
        };
    }
    /**
     * Truthful resolution for claims that have zero candidate evidence:
     * Does NOT call M1 and does NOT fabricate synthetic grounding scores.
     * Maps to neutral / needs_review with zeroed scores.
     */
    resolveZeroEvidence() {
        return {
            finalStatus: 'needs_review',
            finalLabel: 'neutral',
            scores: { entailment: 0.0, contradiction: 0.0, neutral: 1.0 },
            groundingScore: 0.0,
            modelVersion: 'groundguard-zero-evidence',
        };
    }
    /**
     * Dual-Stage Grounding Verification Orchestration:
     * Stage 1: Neural NLI Cross-Encoder verification against M1
     * Stage 2: Deterministic Technical Consistency checks
     * Decision Policy: Transparent composition -> Claim Status Transition -> Atomic Persistence
     */
    async verifyGenerationClaims(generationId, requestId) {
        const startedAt = Date.now();
        const dbClaims = await generation_repository_1.generationRepository.listClaimsByGenerationId(generationId);
        if (dbClaims.length === 0) {
            return [];
        }
        // Load candidate evidence provenance for each claim
        const claimsWithEv = await Promise.all(dbClaims.map(async (c) => ({
            claim: c,
            evidence: await generation_repository_1.generationRepository.listEvidenceByClaimId(c.id),
        })));
        // Split between zero-evidence claims and claims with candidate evidence
        const zeroEvidenceClaims = claimsWithEv.filter((c) => c.evidence.length === 0);
        const activeClaims = claimsWithEv.filter((c) => c.evidence.length > 0);
        // 1. Truthful Zero-Evidence Resolution
        const zeroRes = this.resolveZeroEvidence();
        for (const item of zeroEvidenceClaims) {
            await generation_repository_1.generationRepository.updateClaimVerification(item.claim.id, {
                status: zeroRes.finalStatus,
                label: zeroRes.finalLabel,
                entailmentScore: zeroRes.scores.entailment,
                contradictionScore: zeroRes.scores.contradiction,
                neutralScore: zeroRes.scores.neutral,
                groundingScore: zeroRes.groundingScore,
                modelVersion: zeroRes.modelVersion,
            });
        }
        // 2. Active Verification for claims with evidence
        if (activeClaims.length > 0) {
            try {
                const batchPayload = {
                    requestId: requestId || `req_verify_${generationId}`,
                    items: activeClaims.map((item) => ({
                        claimId: item.claim.id,
                        claim: item.claim.text,
                        evidence: item.evidence.map((ev) => ({
                            chunkId: ev.chunkId,
                            text: ev.text,
                            context: (0, evidence_context_1.buildEvidenceContext)(ev.metadata),
                        })),
                    })),
                };
                const m1Batch = await ml_client_1.mlClient.verifyBatch(batchPayload, requestId);
                const modelVersion = m1Batch.modelVersion || 'groundguard-deberta-v1-finetuned';
                const resultMap = new Map(m1Batch.results.map((r) => [r.claimId, r]));
                for (const item of activeClaims) {
                    const m1Res = resultMap.get(item.claim.id);
                    const fullEvText = item.evidence.map((ev) => ev.text).join(' ');
                    // Stage 2: Deterministic Technical Consistency Checks
                    const techCheck = technical_checks_1.technicalChecker.evaluate(item.claim.text, fullEvText);
                    let decision = {
                        finalStatus: 'needs_review',
                        finalLabel: 'neutral',
                        scores: { entailment: 0.0, contradiction: 0.0, neutral: 1.0 },
                        groundingScore: 0.0,
                    };
                    if (m1Res) {
                        decision = this.composeDecision(m1Res.label, m1Res.scores, m1Res.groundingScore, techCheck);
                    }
                    // Atomically persist verification result for claim
                    await generation_repository_1.generationRepository.updateClaimVerification(item.claim.id, {
                        status: decision.finalStatus,
                        label: decision.finalLabel,
                        entailmentScore: decision.scores.entailment,
                        contradictionScore: decision.scores.contradiction,
                        neutralScore: decision.scores.neutral,
                        groundingScore: decision.groundingScore,
                        modelVersion,
                    });
                }
            }
            catch (err) {
                console.error(`[verification ${generationId}] M1 verification failed:`, err?.message || err);
                // Fail-closed: M1 unavailable path preserves truthfulness without mock/fake scores
                for (const item of activeClaims) {
                    await generation_repository_1.generationRepository.updateClaimVerification(item.claim.id, {
                        status: 'needs_review',
                        label: 'neutral',
                        entailmentScore: 0.0,
                        contradictionScore: 0.0,
                        neutralScore: 0.0,
                        groundingScore: 0.0,
                        modelVersion: 'groundguard-m1-unavailable',
                    });
                }
            }
        }
        const verificationLatencyMs = Date.now() - startedAt;
        await generation_repository_1.generationRepository
            .updateGeneration(generationId, { verificationLatencyMs })
            .catch(() => { });
        return this.getHydratedClaims(generationId);
    }
    /**
     * Reads back fully hydrated claims including evidence and verification results.
     */
    async getHydratedClaims(generationId) {
        const updatedClaims = await generation_repository_1.generationRepository.listClaimsByGenerationId(generationId);
        return Promise.all(updatedClaims.map(async (c) => {
            const evList = await generation_repository_1.generationRepository.listEvidenceByClaimId(c.id);
            const claimObj = {
                claimId: c.id,
                externalClaimId: c.externalClaimId ?? undefined,
                text: c.text,
                status: c.status,
                ordinal: c.claimIndex,
                evidence: evList.map((e) => {
                    const meta = typeof e.metadata === 'string' ? JSON.parse(e.metadata) : (e.metadata ?? {});
                    return {
                        evidenceId: e.id,
                        chunkId: e.chunkId,
                        documentId: e.documentId ?? undefined,
                        text: e.text,
                        metadata: meta,
                        pageNumber: meta?.pageNumber ?? undefined,
                        section: meta?.section ?? undefined,
                        heading: meta?.heading ?? undefined,
                    };
                }),
            };
            if (c.label) {
                claimObj.verification = {
                    label: c.label,
                    scores: {
                        entailment: c.entailmentScore ?? 0,
                        contradiction: c.contradictionScore ?? 0,
                        neutral: c.neutralScore ?? 0,
                    },
                    groundingScore: c.groundingScore ?? 0,
                    modelVersion: c.modelVersion ?? '',
                };
            }
            return claimObj;
        }));
    }
}
exports.VerificationOrchestrator = VerificationOrchestrator;
exports.verificationOrchestrator = new VerificationOrchestrator();
