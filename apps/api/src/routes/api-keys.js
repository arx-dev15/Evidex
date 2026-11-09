"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.apiKeyRoutes = apiKeyRoutes;
const node_crypto_1 = __importDefault(require("node:crypto"));
const auth_1 = require("../middleware/auth");
const api_key_repository_1 = require("../repositories/api-key.repository");
const project_repository_1 = require("../repositories/project.repository");
const errors_1 = require("../utils/errors");
function toPublicApiKey(k) {
    return {
        id: k.id,
        name: k.name,
        projectId: k.projectId,
        keyPrefix: k.keyPrefix,
        lastUsedAt: k.lastUsedAt ? k.lastUsedAt.toISOString() : null,
        expiresAt: k.expiresAt ? k.expiresAt.toISOString() : null,
        createdAt: k.createdAt.toISOString(),
    };
}
async function apiKeyRoutes(fastify) {
    fastify.addHook('preHandler', auth_1.authenticate);
    // POST/v1/api-keys
    fastify.post('/v1/api-keys', async (request, reply) => {
        const userId = request.user.id;
        const body = request.body;
        if (!body || typeof body !== 'object') {
            throw new errors_1.BadRequestError('Request body must be a JSON object');
        }
        if (typeof body.name !== 'string' || body.name.trim().length === 0) {
            throw new errors_1.BadRequestError('name is required and must be a non-empty string');
        }
        if (body.name.length > 255) {
            throw new errors_1.BadRequestError('name must not exceed 255 characters');
        }
        let projectId;
        if (body.projectId !== undefined) {
            if (typeof body.projectId !== 'string') {
                throw new errors_1.BadRequestError('projectId must be a string');
            }
            (0, auth_1.assertProjectAuthorized)(request, body.projectId);
            const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(body.projectId, userId);
            if (!project) {
                throw new errors_1.NotFoundError('Project not found');
            }
            projectId = project.id;
        }
        let expiresAt;
        if (body.expiresAt !== undefined) {
            if (typeof body.expiresAt !== 'string') {
                throw new errors_1.BadRequestError('expiresAt must be an ISO date string');
            }
            const parsed = new Date(body.expiresAt);
            if (Number.isNaN(parsed.getTime())) {
                throw new errors_1.BadRequestError('expiresAt must be a valid date');
            }
            expiresAt = parsed;
        }
        const randomSecret = 'gg_' + node_crypto_1.default.randomBytes(32).toString('hex');
        const keyPrefix = randomSecret.substring(0, 10) + '...';
        const keyHash = node_crypto_1.default.createHash('sha256').update(randomSecret).digest('hex');
        const created = await api_key_repository_1.apiKeyRepository.createApiKey({
            userId,
            name: body.name.trim(),
            projectId,
            keyPrefix,
            keyHash,
            expiresAt,
        });
        const res = {
            apiKey: toPublicApiKey(created),
            secretKey: randomSecret,
        };
        return reply.status(201).send(res);
    });
    // GET/v1/api-keys
    fastify.get('/v1/api-keys', async (request, reply) => {
        const userId = request.user.id;
        const keys = await api_key_repository_1.apiKeyRepository.listApiKeysByUserId(userId);
        const res = {
            apiKeys: keys.map(toPublicApiKey),
        };
        return reply.status(200).send(res);
    });
    // DELETE /v1/api-keys/:keyId
    fastify.delete('/v1/api-keys/:keyId', async (request, reply) => {
        const userId = request.user.id;
        const { keyId } = request.params;
        const success = await api_key_repository_1.apiKeyRepository.revokeApiKey(keyId, userId);
        if (!success) {
            throw new errors_1.NotFoundError('API key not found');
        }
        return reply.status(200).send({ success: true });
    });
}
