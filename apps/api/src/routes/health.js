"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.healthRoutes = healthRoutes;
const database_1 = require("../plugins/database");
const redis_1 = require("../plugins/redis");
const ai_client_1 = require("../clients/ai.client");
const ml_client_1 = require("../clients/ml.client");
async function healthRoutes(fastify) {
    // Liveness check
    fastify.get('/health', async (request, reply) => {
        return reply.status(200).send({ service: 'api', status: 'ok' });
    });
    // Readiness check validating all dependencies
    fastify.get('/health/readiness', async (request, reply) => {
        const [pgResult, redisResult, aiResult, mlResult] = await Promise.all([
            database_1.dbManager.checkHealth(),
            redis_1.redisManager.checkHealth(),
            ai_client_1.aiClient.checkHealth(),
            ml_client_1.mlClient.checkHealth(),
        ]);
        const dependencies = {
            postgres: pgResult.ok ? { status: 'ok' } : { status: 'error', error: pgResult.error },
            redis: redisResult.ok ? { status: 'ok' } : { status: 'error', error: redisResult.error },
            aiService: !aiResult.ok
                ? { status: 'error', error: aiResult.error }
                : aiResult.status && aiResult.status !== 'ok'
                    // e.g. dense retrieval unavailable -> AI service running lexical-only
                    ? { status: aiResult.status, retrievalMode: aiResult.retrievalMode, error: aiResult.degradationReason }
                    : { status: 'ok' },
            mlService: mlResult.ok ? { status: 'ok' } : { status: 'error', error: mlResult.error },
        };
        const aiOk = aiResult.ok && (!aiResult.status || aiResult.status === 'ok');
        const isAllOk = pgResult.ok && redisResult.ok && aiOk && mlResult.ok;
        const statusCode = isAllOk ? 200 : 503;
        return reply.status(statusCode).send({
            service: 'api',
            status: isAllOk ? 'ok' : 'degraded',
            dependencies,
        });
    });
}
