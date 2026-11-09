"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generationRepository = exports.GenerationRepository = void 0;
const database_1 = require("../plugins/database");
const id_1 = require("../utils/id");
const GEN_COLS = `id, request_id AS "requestId", project_id AS "projectId", conversation_id AS "conversationId",
  query, answer, status, error_code AS "errorCode", error_message AS "errorMessage",
  model_version AS "modelVersion", metadata,
  max_recovery_attempts AS "maxRecoveryAttempts", recovery_attempts AS "recoveryAttempts",
  retrieval_latency_ms AS "retrievalLatencyMs", generation_latency_ms AS "generationLatencyMs",
  verification_latency_ms AS "verificationLatencyMs", total_latency_ms AS "totalLatencyMs",
  created_at AS "createdAt", updated_at AS "updatedAt", completed_at AS "completedAt"`;
const GEN_COLS_ALIASED = `g.id, g.request_id AS "requestId", g.project_id AS "projectId", g.conversation_id AS "conversationId",
  g.query, g.answer, g.status, g.error_code AS "errorCode", g.error_message AS "errorMessage",
  g.model_version AS "modelVersion", g.metadata,
  g.max_recovery_attempts AS "maxRecoveryAttempts", g.recovery_attempts AS "recoveryAttempts",
  g.retrieval_latency_ms AS "retrievalLatencyMs", g.generation_latency_ms AS "generationLatencyMs",
  g.verification_latency_ms AS "verificationLatencyMs", g.total_latency_ms AS "totalLatencyMs",
  g.created_at AS "createdAt", g.updated_at AS "updatedAt", g.completed_at AS "completedAt"`;
const CLAIM_COLS = `id, generation_id AS "generationId", external_claim_id AS "externalClaimId", claim_index AS "claimIndex",
  text, status, label, entailment_score AS "entailmentScore", contradiction_score AS "contradictionScore",
  neutral_score AS "neutralScore", grounding_score AS "groundingScore", model_version AS "modelVersion",
  created_at AS "createdAt", updated_at AS "updatedAt"`;
const CLAIM_COLS_ALIASED = `c.id, c.generation_id AS "generationId", c.external_claim_id AS "externalClaimId", c.claim_index AS "claimIndex",
  c.text, c.status, c.label, c.entailment_score AS "entailmentScore", c.contradiction_score AS "contradictionScore",
  c.neutral_score AS "neutralScore", c.grounding_score AS "groundingScore", c.model_version AS "modelVersion",
  c.created_at AS "createdAt", c.updated_at AS "updatedAt"`;
const EVIDENCE_COLS = `id, claim_id AS "claimId", chunk_id AS "chunkId", document_id AS "documentId", text,
  retrieval_score AS "retrievalScore", metadata, created_at AS "createdAt"`;
const RECOVERY_ATTEMPT_COLS = `id, claim_id AS "claimId", attempt_number AS "attemptNumber",
  failure_reason AS "failureReason", action, original_text AS "originalText",
  candidate_text AS "candidateText", verification_label AS "verificationLabel",
  entailment_score AS "entailmentScore", contradiction_score AS "contradictionScore",
  neutral_score AS "neutralScore", grounding_score AS "groundingScore",
  model_version AS "modelVersion", recovery_model_version AS "recoveryModelVersion",
  recovery_evidence AS "recoveryEvidence",
  created_at AS "createdAt"`;
class GenerationRepository {
    // ---------- Generations ----------
    async createGeneration(data) {
        const pool = database_1.dbManager.getPool();
        const id = (0, id_1.generateId)('gen');
        const now = new Date();
        const res = await pool.query(`INSERT INTO generations
        (id, request_id, project_id, conversation_id, query, status, max_recovery_attempts, recovery_attempts, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'queued', $6, 0, $7, $7)
       RETURNING ${GEN_COLS};`, [id, data.requestId, data.projectId, data.conversationId ?? null, data.query, data.maxRecoveryAttempts, now]);
        return res.rows[0];
    }
    /** Internal lookup by id only, no ownership check. Used by the background pipeline, which trusts the id it was given at creation time. */
    async findGenerationById(id) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${GEN_COLS} FROM generations WHERE id = $1;`, [id]);
        return res.rows[0] || null;
    }
    async findGenerationByIdAndUserId(id, userId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${GEN_COLS_ALIASED}
       FROM generations g
       JOIN projects p ON p.id = g.project_id
       WHERE g.id = $1 AND p.user_id = $2;`, [id, userId]);
        return res.rows[0] || null;
    }
    async updateGeneration(id, updates) {
        const pool = database_1.dbManager.getPool();
        const colMap = {
            status: 'status',
            answer: 'answer',
            errorCode: 'error_code',
            errorMessage: 'error_message',
            modelVersion: 'model_version',
            metadata: 'metadata',
            recoveryAttempts: 'recovery_attempts',
            retrievalLatencyMs: 'retrieval_latency_ms',
            generationLatencyMs: 'generation_latency_ms',
            verificationLatencyMs: 'verification_latency_ms',
            totalLatencyMs: 'total_latency_ms',
            completedAt: 'completed_at',
        };
        const sets = [];
        const values = [];
        let i = 1;
        for (const [key, col] of Object.entries(colMap)) {
            const val = updates[key];
            if (val !== undefined) {
                sets.push(`${col} = $${i}`);
                values.push(val);
                i++;
            }
        }
        sets.push(`updated_at = $${i}`);
        values.push(new Date());
        i++;
        values.push(id);
        const isCancelling = updates.status === 'cancelled';
        const whereClause = isCancelling
            ? `WHERE id = $${i}`
            : `WHERE id = $${i} AND status != 'cancelled'`;
        const res = await pool.query(`UPDATE generations SET ${sets.join(', ')} ${whereClause} RETURNING ${GEN_COLS};`, values);
        if (!res.rows[0]) {
            return this.findGenerationById(id);
        }
        return res.rows[0];
    }
    // ---------- Claims ----------
    async createClaim(data) {
        const pool = database_1.dbManager.getPool();
        const id = (0, id_1.generateId)('claim');
        const now = new Date();
        const res = await pool.query(`INSERT INTO claims
        (id, generation_id, external_claim_id, claim_index, text, status, label,
         entailment_score, contradiction_score, neutral_score, grounding_score, model_version,
         created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)
       RETURNING ${CLAIM_COLS};`, [
            id, data.generationId, data.externalClaimId ?? null, data.claimIndex, data.text, data.status,
            data.label ?? null, data.entailmentScore ?? null, data.contradictionScore ?? null,
            data.neutralScore ?? null, data.groundingScore ?? null, data.modelVersion ?? null, now,
        ]);
        return res.rows[0];
    }
    async updateClaimVerification(claimId, data) {
        const pool = database_1.dbManager.getPool();
        const now = new Date();
        const res = await pool.query(`UPDATE claims
       SET status = $1,
           label = $2,
           entailment_score = $3,
           contradiction_score = $4,
           neutral_score = $5,
           grounding_score = $6,
           model_version = $7,
           updated_at = $8
       WHERE id = $9
       RETURNING ${CLAIM_COLS};`, [
            data.status,
            data.label,
            data.entailmentScore ?? null,
            data.contradictionScore ?? null,
            data.neutralScore ?? null,
            data.groundingScore ?? null,
            data.modelVersion ?? null,
            now,
            claimId,
        ]);
        return res.rows[0] || null;
    }
    async listClaimsByGenerationId(generationId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${CLAIM_COLS} FROM claims WHERE generation_id = $1 ORDER BY claim_index ASC;`, [generationId]);
        return res.rows;
    }
    async findClaimsByGenerationId(generationId) {
        const dbClaims = await this.listClaimsByGenerationId(generationId);
        return Promise.all(dbClaims.map(async (c) => {
            const dbEv = await this.listEvidenceByClaimId(c.id);
            return {
                claimId: c.id,
                ordinal: c.claimIndex,
                text: c.text,
                status: c.status,
                evidence: dbEv.map((e) => {
                    const meta = typeof e.metadata === 'string' ? JSON.parse(e.metadata) : (e.metadata ?? {});
                    return {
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
        }));
    }
    async findClaimByIdAndUserId(id, userId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${CLAIM_COLS_ALIASED}
       FROM claims c
       JOIN generations g ON g.id = c.generation_id
       JOIN projects p ON p.id = g.project_id
       WHERE c.id = $1 AND p.user_id = $2;`, [id, userId]);
        return res.rows[0] || null;
    }
    // ---------- Evidence ----------
    async createEvidence(data) {
        const pool = database_1.dbManager.getPool();
        const id = (0, id_1.generateId)('ev');
        const now = new Date();
        const res = await pool.query(`INSERT INTO claim_evidence (id, claim_id, chunk_id, document_id, text, retrieval_score, metadata, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       RETURNING ${EVIDENCE_COLS};`, [id, data.claimId, data.chunkId, data.documentId ?? null, data.text, data.retrievalScore ?? null, JSON.stringify(data.metadata ?? {}), now]);
        return res.rows[0];
    }
    async listEvidenceByClaimId(claimId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${EVIDENCE_COLS} FROM claim_evidence WHERE claim_id = $1 ORDER BY created_at ASC;`, [claimId]);
        return res.rows;
    }
    /** Ownership-safe: confirms the claim belongs to the requesting user before returning its evidence. */
    async findClaimOwnerCheck(claimId, userId) {
        const claim = await this.findClaimByIdAndUserId(claimId, userId);
        return claim !== null;
    }
    /**
     * Phase 6 Atomic Transactional Persistence:
     * Atomically commits generation update, optional assistant message, extracted claims,
     * and claim evidence provenance in a single database transaction.
     */
    async persistCompletedGeneration(data) {
        const pool = database_1.dbManager.getPool();
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const targetStatus = data.status ?? 'verifying';
            const completedAt = targetStatus === 'completed' ? new Date() : null;
            // 1. Update generation to target status (default 'verifying')
            // Cancellation invariant: do not overwrite cancelled status
            const genRes = await client.query(`UPDATE generations
         SET status = $1,
             answer = $2,
             model_version = $3,
             metadata = $4,
             total_latency_ms = $5,
             generation_latency_ms = $5,
             completed_at = $6,
             updated_at = $7
         WHERE id = $8 AND status != 'cancelled'
         RETURNING ${GEN_COLS};`, [
                targetStatus,
                data.answer ?? null,
                data.modelVersion ?? null,
                JSON.stringify(data.metadata ?? {}),
                data.totalLatencyMs ?? null,
                completedAt,
                new Date(),
                data.generationId,
            ]);
            if (genRes.rows.length === 0) {
                await client.query('ROLLBACK');
                const existing = await this.findGenerationById(data.generationId);
                return {
                    generation: existing,
                    claims: [],
                };
            }
            const generation = genRes.rows[0];
            // 2. Persist assistant message if conversationId and answer provided
            let assistantMessage;
            if (data.conversationId && data.answer) {
                const msgId = (0, id_1.generateId)('msg');
                const now = new Date();
                const msgRes = await client.query(`INSERT INTO messages (id, conversation_id, role, content, generation_id, created_at)
           VALUES ($1, $2, 'assistant', $3, $4, $5)
           RETURNING id, conversation_id AS "conversationId", role, content, generation_id AS "generationId", created_at AS "createdAt";`, [msgId, data.conversationId, data.answer, data.generationId, now]);
                const r = msgRes.rows[0];
                assistantMessage = {
                    id: r.id,
                    conversationId: r.conversationId,
                    role: r.role,
                    content: r.content,
                    generationId: r.generationId || undefined,
                    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
                };
            }
            // 3. Persist claims and candidate evidence provenance
            const persistedClaims = [];
            const claimsList = data.claims ?? [];
            for (let idx = 0; idx < claimsList.length; idx++) {
                const c = claimsList[idx];
                const claimId = (0, id_1.generateId)('claim');
                const now = new Date();
                const claimRes = await client.query(`INSERT INTO claims
            (id, generation_id, external_claim_id, claim_index, text, status, label,
             entailment_score, contradiction_score, neutral_score, grounding_score, model_version,
             created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, 'pending', NULL, NULL, NULL, NULL, NULL, NULL, $6, $6)
           RETURNING ${CLAIM_COLS};`, [
                    claimId,
                    data.generationId,
                    c.claimId ?? `claim_${idx}`,
                    c.ordinal ?? idx,
                    c.text,
                    now,
                ]);
                const dbClaim = claimRes.rows[0];
                const dbEvidenceList = [];
                for (const ev of c.evidence ?? []) {
                    const evId = (0, id_1.generateId)('ev');
                    const evMetadata = {
                        ...(typeof ev.metadata === 'object' && ev.metadata !== null ? ev.metadata : {}),
                        pageNumber: ev.pageNumber,
                        section: ev.section,
                        heading: ev.heading,
                    };
                    const evRes = await client.query(`INSERT INTO claim_evidence
              (id, claim_id, chunk_id, document_id, text, retrieval_score, metadata, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING ${EVIDENCE_COLS};`, [
                        evId,
                        dbClaim.id,
                        ev.chunkId,
                        ev.documentId ?? null,
                        ev.text,
                        ev.score ?? ev.rerankScore ?? null,
                        JSON.stringify(evMetadata),
                        now,
                    ]);
                    dbEvidenceList.push(evRes.rows[0]);
                }
                persistedClaims.push({ claim: dbClaim, evidence: dbEvidenceList });
            }
            await client.query('COMMIT');
            return { generation, claims: persistedClaims, assistantMessage };
        }
        catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
        finally {
            client.release();
        }
    }
    // ---------- Recovery Attempts ----------
    async createRecoveryAttempt(data) {
        const pool = database_1.dbManager.getPool();
        const id = (0, id_1.generateId)('rcv');
        const now = new Date();
        const res = await pool.query(`INSERT INTO claim_recovery_attempts
        (id, claim_id, attempt_number, failure_reason, action, original_text, candidate_text,
         verification_label, entailment_score, contradiction_score, neutral_score, grounding_score,
         model_version, recovery_model_version, recovery_evidence, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (claim_id, attempt_number) DO UPDATE
         SET action = EXCLUDED.action,
             candidate_text = EXCLUDED.candidate_text,
             verification_label = EXCLUDED.verification_label,
             entailment_score = EXCLUDED.entailment_score,
             contradiction_score = EXCLUDED.contradiction_score,
             neutral_score = EXCLUDED.neutral_score,
             grounding_score = EXCLUDED.grounding_score,
             model_version = EXCLUDED.model_version,
             recovery_model_version = EXCLUDED.recovery_model_version,
             recovery_evidence = EXCLUDED.recovery_evidence
       RETURNING ${RECOVERY_ATTEMPT_COLS};`, [
            id, data.claimId, data.attemptNumber, data.failureReason, data.action, data.originalText,
            data.candidateText ?? null, data.verificationLabel ?? null, data.entailmentScore ?? null,
            data.contradictionScore ?? null, data.neutralScore ?? null, data.groundingScore ?? null,
            data.modelVersion ?? null, data.recoveryModelVersion ?? null,
            data.recoveryEvidence ? JSON.stringify(data.recoveryEvidence) : null,
            now,
        ]);
        return res.rows[0];
    }
    async listRecoveryAttemptsByClaimId(claimId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${RECOVERY_ATTEMPT_COLS} FROM claim_recovery_attempts WHERE claim_id = $1 ORDER BY attempt_number ASC;`, [claimId]);
        return res.rows;
    }
    async updateClaimRecovered(claimId, data) {
        const pool = database_1.dbManager.getPool();
        const now = new Date();
        const res = await pool.query(`UPDATE claims
       SET status = 'recovered',
           text = $1,
           label = $2,
           entailment_score = $3,
           contradiction_score = $4,
           neutral_score = $5,
           grounding_score = $6,
           model_version = $7,
           updated_at = $8
       WHERE id = $9
       RETURNING ${CLAIM_COLS};`, [
            data.text,
            data.label,
            data.entailmentScore,
            data.contradictionScore,
            data.neutralScore,
            data.groundingScore,
            data.modelVersion,
            now,
            claimId,
        ]);
        return res.rows[0] || null;
    }
    async listClaimsByProjectId(projectId, options) {
        const pool = database_1.dbManager.getPool();
        const params = [projectId];
        let whereClause = 'WHERE g.project_id = $1';
        if (options?.status && options.status.length > 0) {
            params.push(options.status);
            whereClause += ` AND c.status = ANY($${params.length}::text[])`;
        }
        const countRes = await pool.query(`SELECT COUNT(c.id)::int AS count
       FROM claims c
       JOIN generations g ON g.id = c.generation_id
       ${whereClause};`, params);
        const total = countRes.rows[0]?.count || 0;
        let paginationClause = '';
        const queryParams = [...params];
        if (typeof options?.limit === 'number' && options.limit > 0) {
            queryParams.push(options.limit);
            paginationClause += ` LIMIT $${queryParams.length}`;
            if (typeof options?.offset === 'number' && options.offset >= 0) {
                queryParams.push(options.offset);
                paginationClause += ` OFFSET $${queryParams.length}`;
            }
        }
        const res = await pool.query(`SELECT
        c.id,
        c.generation_id AS "generationId",
        c.external_claim_id AS "externalClaimId",
        c.claim_index AS "claimIndex",
        c.text,
        c.status,
        c.label,
        c.entailment_score AS "entailmentScore",
        c.contradiction_score AS "contradictionScore",
        c.neutral_score AS "neutralScore",
        c.grounding_score AS "groundingScore",
        c.model_version AS "modelVersion",
        c.created_at AS "createdAt",
        c.updated_at AS "updatedAt",
        g.conversation_id AS "conversationId",
        COALESCE(cv.title, 'Untitled conversation') AS "conversationTitle",
        g.query AS "query"
       FROM claims c
       JOIN generations g ON g.id = c.generation_id
       LEFT JOIN conversations cv ON cv.id = g.conversation_id
       ${whereClause}
       ORDER BY c.created_at DESC
       ${paginationClause};`, queryParams);
        return { items: res.rows, total };
    }
    async listGroundedGenerationsByProjectId(projectId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT
        g.id AS "generationId",
        g.conversation_id AS "conversationId",
        COALESCE(cv.title, 'Untitled conversation') AS "conversationTitle",
        g.query,
        g.created_at AS "createdAt",
        COUNT(c.id)::int AS "totalClaims",
        COUNT(c.id) FILTER (WHERE c.status = 'verified')::int AS "verifiedClaims",
        COUNT(c.id) FILTER (WHERE c.status = 'flagged')::int AS "flaggedClaims",
        COUNT(c.id) FILTER (WHERE c.status = 'recovered')::int AS "recoveredClaims",
        COUNT(c.id) FILTER (WHERE c.status = 'needs_review')::int AS "needsReviewClaims"
       FROM generations g
       JOIN claims c ON c.generation_id = g.id
       LEFT JOIN conversations cv ON cv.id = g.conversation_id
       WHERE g.project_id = $1
       GROUP BY g.id, g.conversation_id, cv.title, g.query, g.created_at
       HAVING COUNT(c.id) > 0
       ORDER BY g.created_at DESC;`, [projectId]);
        return res.rows;
    }
}
exports.GenerationRepository = GenerationRepository;
exports.generationRepository = new GenerationRepository();
