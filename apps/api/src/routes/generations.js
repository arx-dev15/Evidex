"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generationRoutes = generationRoutes;
const auth_1 = require("../middleware/auth");
const rate_limit_1 = require("../middleware/rate-limit");
const project_repository_1 = require("../repositories/project.repository");
const conversation_repository_1 = require("../repositories/conversation.repository");
const generation_repository_1 = require("../repositories/generation.repository");
const generation_orchestrator_1 = require("../services/generation.orchestrator");
const recovery_orchestrator_1 = require("../services/recovery.orchestrator");
const generation_events_1 = require("../services/generation-events");
const errors_1 = require("../utils/errors");
const MAX_QUERY_LENGTH = 2000;
const MAX_RECOVERY_ATTEMPTS_LIMIT = 5;
function toGenerationResult(g) {
    return {
        requestId: g.requestId,
        generationId: g.id,
        status: g.status,
        answer: g.answer ?? undefined,
        error: g.errorCode ? { code: g.errorCode, message: g.errorMessage ?? '' } : undefined,
    };
}
function toPublicClaim(c, evidence = []) {
    const claim = {
        claimId: c.id,
        externalClaimId: c.externalClaimId ?? undefined,
        text: c.text,
        status: c.status,
        ordinal: c.claimIndex,
        evidence: evidence.map(toPublicEvidence),
    };
    if (c.label) {
        claim.verification = {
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
    return claim;
}
function toPublicEvidence(e) {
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
}
function toPublicRecoveryAttempt(r) {
    let ev = undefined;
    if (r.recoveryEvidence) {
        ev = typeof r.recoveryEvidence === 'string' ? JSON.parse(r.recoveryEvidence) : r.recoveryEvidence;
    }
    return {
        id: r.id,
        claimId: r.claimId,
        attemptNumber: r.attemptNumber,
        failureReason: r.failureReason,
        action: r.action || 'revise',
        originalText: r.originalText,
        candidateText: r.candidateText,
        verificationLabel: r.verificationLabel,
        entailmentScore: r.entailmentScore,
        contradictionScore: r.contradictionScore,
        neutralScore: r.neutralScore,
        groundingScore: r.groundingScore,
        modelVersion: r.modelVersion,
        recoveryModelVersion: r.recoveryModelVersion,
        recoveryEvidence: ev,
        createdAt: r.createdAt.toISOString(),
    };
}
async function generationRoutes(fastify) {
    fastify.addHook('preHandler', auth_1.authenticate);
    // POST /v1/projects/:projectId/generations
    fastify.post('/v1/projects/:projectId/generations', { preHandler: [rate_limit_1.generationRateLimiter] }, async (request, reply) => {
        const { projectId } = request.params;
        const userId = request.user.id;
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project)
            throw new errors_1.NotFoundError('Project not found');
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        const body = request.body;
        if (!body || typeof body !== 'object')
            throw new errors_1.BadRequestError('Request body must be a JSON object');
        if (typeof body.query !== 'string' || body.query.trim().length === 0) {
            throw new errors_1.BadRequestError('query is required and must be a non-empty string');
        }
        if (body.query.length > MAX_QUERY_LENGTH) {
            throw new errors_1.BadRequestError(`query must be at most ${MAX_QUERY_LENGTH} characters`);
        }
        let conversationId;
        if (body.conversationId !== undefined) {
            if (typeof body.conversationId !== 'string')
                throw new errors_1.BadRequestError('conversationId must be a string');
            const conv = await conversation_repository_1.conversationRepository.findConversationByIdAndUserId(body.conversationId, userId);
            if (!conv || conv.projectId !== projectId)
                throw new errors_1.NotFoundError('Conversation not found');
            conversationId = conv.id;
        }
        let maxRecoveryAttempts = 2;
        if (body.options?.maxRecoveryAttempts !== undefined) {
            const v = body.options.maxRecoveryAttempts;
            if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_RECOVERY_ATTEMPTS_LIMIT) {
                throw new errors_1.BadRequestError(`options.maxRecoveryAttempts must be an integer between 0 and ${MAX_RECOVERY_ATTEMPTS_LIMIT}`);
            }
            maxRecoveryAttempts = v;
        }
        const generation = await generation_orchestrator_1.generationOrchestrator.createGeneration({
            projectId,
            conversationId,
            query: body.query.trim(),
            maxRecoveryAttempts,
            requestId: request.requestId,
        });
        return reply.status(202).send(toGenerationResult(generation));
    });
    // GET /v1/generations/:generationId
    fastify.get('/v1/generations/:generationId', async (request, reply) => {
        const { generationId } = request.params;
        const userId = request.user.id;
        const generation = await generation_repository_1.generationRepository.findGenerationByIdAndUserId(generationId, userId);
        if (!generation)
            throw new errors_1.NotFoundError('Generation not found');
        (0, auth_1.assertProjectAuthorized)(request, generation.projectId);
        return reply.status(200).send(toGenerationResult(generation));
    });
    // GET /v1/generations/:generationId/claims
    fastify.get('/v1/generations/:generationId/claims', async (request, reply) => {
        const { generationId } = request.params;
        const userId = request.user.id;
        const generation = await generation_repository_1.generationRepository.findGenerationByIdAndUserId(generationId, userId);
        if (!generation)
            throw new errors_1.NotFoundError('Generation not found');
        (0, auth_1.assertProjectAuthorized)(request, generation.projectId);
        const claims = await generation_repository_1.generationRepository.listClaimsByGenerationId(generationId);
        const withEvidence = await Promise.all(claims.map(async (c) => toPublicClaim(c, await generation_repository_1.generationRepository.listEvidenceByClaimId(c.id))));
        // Additive: the generation's final trust disposition so clients never infer it from claims alone
        // (e.g. UNVERIFIED = claim extraction/verification unavailable, INSUFFICIENT = abstention).
        const meta = (typeof generation.metadata === 'string'
            ? (() => { try {
                return JSON.parse(generation.metadata);
            }
            catch {
                return {};
            } })()
            : generation.metadata);
        return reply.status(200).send({
            claims: withEvidence,
            disposition: meta?.disposition ?? undefined,
            verificationStatus: meta?.verificationStatus ?? undefined,
        });
    });
    // GET /v1/claims/:claimId
    fastify.get('/v1/claims/:claimId', async (request, reply) => {
        const { claimId } = request.params;
        const userId = request.user.id;
        const claim = await generation_repository_1.generationRepository.findClaimByIdAndUserId(claimId, userId);
        if (!claim)
            throw new errors_1.NotFoundError('Claim not found');
        const gen = await generation_repository_1.generationRepository.findGenerationById(claim.generationId);
        if (gen)
            (0, auth_1.assertProjectAuthorized)(request, gen.projectId);
        const evidence = await generation_repository_1.generationRepository.listEvidenceByClaimId(claim.id);
        return reply.status(200).send({ claim: toPublicClaim(claim, evidence) });
    });
    // GET /v1/claims/:claimId/evidence
    fastify.get('/v1/claims/:claimId/evidence', async (request, reply) => {
        const { claimId } = request.params;
        const userId = request.user.id;
        const claim = await generation_repository_1.generationRepository.findClaimByIdAndUserId(claimId, userId);
        if (!claim)
            throw new errors_1.NotFoundError('Claim not found');
        const gen = await generation_repository_1.generationRepository.findGenerationById(claim.generationId);
        if (gen)
            (0, auth_1.assertProjectAuthorized)(request, gen.projectId);
        const evidence = await generation_repository_1.generationRepository.listEvidenceByClaimId(claim.id);
        return reply.status(200).send({ evidence: evidence.map(toPublicEvidence) });
    });
    // GET /v1/claims/:claimId/recovery-attempts
    fastify.get('/v1/claims/:claimId/recovery-attempts', async (request, reply) => {
        const { claimId } = request.params;
        const userId = request.user.id;
        const claim = await generation_repository_1.generationRepository.findClaimByIdAndUserId(claimId, userId);
        if (!claim)
            throw new errors_1.NotFoundError('Claim not found');
        const gen = await generation_repository_1.generationRepository.findGenerationById(claim.generationId);
        if (gen)
            (0, auth_1.assertProjectAuthorized)(request, gen.projectId);
        const attempts = await generation_repository_1.generationRepository.listRecoveryAttemptsByClaimId(claim.id);
        return reply.status(200).send({ recoveryAttempts: attempts.map(toPublicRecoveryAttempt) });
    });
    // POST /v1/claims/:claimId/retry
    fastify.post('/v1/claims/:claimId/retry', async (request, reply) => {
        const { claimId } = request.params;
        const userId = request.user.id;
        const claim = await generation_repository_1.generationRepository.findClaimByIdAndUserId(claimId, userId);
        if (!claim)
            throw new errors_1.NotFoundError('Claim not found');
        if (claim.status !== 'flagged' && claim.status !== 'needs_review') {
            throw new errors_1.BadRequestError(`Claim '${claimId}' is in '${claim.status}' state and is not eligible for recovery`);
        }
        const generation = await generation_repository_1.generationRepository.findGenerationById(claim.generationId);
        if (!generation)
            throw new errors_1.NotFoundError('Generation not found');
        (0, auth_1.assertProjectAuthorized)(request, generation.projectId);
        const existingEvidence = await generation_repository_1.generationRepository.listEvidenceByClaimId(claim.id);
        const existingAttempts = await generation_repository_1.generationRepository.listRecoveryAttemptsByClaimId(claim.id);
        const maxRecoveryAttempts = generation.maxRecoveryAttempts || 2;
        if (existingAttempts.length >= maxRecoveryAttempts) {
            throw new errors_1.BadRequestError(`Recovery attempt limit reached (${maxRecoveryAttempts} attempts maximum).`);
        }
        const result = await recovery_orchestrator_1.recoveryOrchestrator.recoverClaim({
            projectId: generation.projectId,
            generationId: generation.id,
            claim,
            existingEvidence,
            requestId: generation.requestId,
            startAttempt: existingAttempts.length + 1,
            maxAttempts: 1,
        });
        if (result.attempts > 0) {
            await generation_repository_1.generationRepository.updateGeneration(generation.id, {
                recoveryAttempts: (generation.recoveryAttempts ?? 0) + result.attempts,
            }).catch(() => { });
        }
        const updatedClaim = await generation_repository_1.generationRepository.findClaimByIdAndUserId(claimId, userId);
        const updatedEvidence = await generation_repository_1.generationRepository.listEvidenceByClaimId(claim.id);
        const updatedAttempts = await generation_repository_1.generationRepository.listRecoveryAttemptsByClaimId(claim.id);
        return reply.status(200).send({
            claim: toPublicClaim(updatedClaim || result.finalClaim, updatedEvidence),
            recoveryAttempts: updatedAttempts.map(toPublicRecoveryAttempt),
        });
    });
    // GET /v1/generations/:generationId/events
    fastify.get('/v1/generations/:generationId/events', async (request, reply) => {
        const { generationId } = request.params;
        const userId = request.user.id;
        const generation = await generation_repository_1.generationRepository.findGenerationByIdAndUserId(generationId, userId);
        if (!generation)
            throw new errors_1.NotFoundError('Generation not found');
        (0, auth_1.assertProjectAuthorized)(request, generation.projectId);
        reply.raw.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
            'Access-Control-Allow-Origin': request.headers.origin || '*',
            'Access-Control-Allow-Credentials': 'true',
        });
        const lastEventIdStr = request.headers['last-event-id'];
        const lastEventId = typeof lastEventIdStr === 'string' ? parseInt(lastEventIdStr, 10) : 0;
        const history = generation_events_1.generationEvents.history(generationId);
        for (const evt of history) {
            if (!Number.isNaN(lastEventId) && evt.id <= lastEventId)
                continue;
            reply.raw.write(`id: ${evt.id}\nevent: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`);
        }
        if (generation_events_1.generationEvents.isTerminal(generationId) || generation.status === 'completed' || generation.status === 'failed' || generation.status === 'cancelled') {
            if (history.length === 0) {
                const terminalEvent = generation.status === 'completed' ? 'generation.completed' : 'generation.failed';
                const terminalData = { generationId, answer: generation.answer };
                if (generation.status === 'cancelled') {
                    terminalData.code = 'GENERATION_CANCELLED';
                    terminalData.message = 'Generation was cancelled by user';
                }
                reply.raw.write(`id: 1\nevent: ${terminalEvent}\ndata: ${JSON.stringify(terminalData)}\n\n`);
            }
            reply.raw.end();
            return;
        }
        const unsubscribe = generation_events_1.generationEvents.subscribe(generationId, (evt) => {
            reply.raw.write(`id: ${evt.id}\nevent: ${evt.event}\ndata: ${JSON.stringify(evt.data)}\n\n`);
            if (evt.event === 'generation.completed' || evt.event === 'generation.failed') {
                reply.raw.end();
            }
        });
        request.raw.on('close', () => {
            unsubscribe();
        });
    });
    // POST /v1/generations/:generationId/cancel
    fastify.post('/v1/generations/:generationId/cancel', async (request, reply) => {
        const { generationId } = request.params;
        const userId = request.user.id;
        const generation = await generation_repository_1.generationRepository.findGenerationByIdAndUserId(generationId, userId);
        if (!generation)
            throw new errors_1.NotFoundError('Generation not found');
        (0, auth_1.assertProjectAuthorized)(request, generation.projectId);
        const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
        if (TERMINAL_STATUSES.has(generation.status)) {
            throw new errors_1.BadRequestError(`Cannot cancel generation in '${generation.status}' state`);
        }
        const cancelled = await generation_orchestrator_1.generationOrchestrator.cancelGeneration(generationId);
        return reply.status(200).send(toGenerationResult(cancelled));
    });
}
