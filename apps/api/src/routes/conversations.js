"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.conversationRoutes = conversationRoutes;
const auth_1 = require("../middleware/auth");
const project_repository_1 = require("../repositories/project.repository");
const conversation_repository_1 = require("../repositories/conversation.repository");
const errors_1 = require("../utils/errors");
const generation_orchestrator_1 = require("../services/generation.orchestrator");
const DEFAULT_TITLE = 'New conversation';
const MAX_TITLE_LENGTH = 255;
function toPublicConversation(c) {
    return {
        id: c.id,
        projectId: c.projectId,
        title: c.title,
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
    };
}
function toPublicMessage(m) {
    return {
        id: m.id,
        conversationId: m.conversationId,
        role: m.role,
        content: m.content,
        generationId: m.generationId || undefined,
        createdAt: m.createdAt.toISOString(),
    };
}
function parseTitle(body) {
    if (body === undefined || body === null)
        return DEFAULT_TITLE;
    if (typeof body !== 'object' || Array.isArray(body)) {
        throw new errors_1.BadRequestError('Request body must be a JSON object');
    }
    const { title } = body;
    if (title === undefined || title === null)
        return DEFAULT_TITLE;
    if (typeof title !== 'string')
        throw new errors_1.BadRequestError('title must be a string');
    const trimmed = title.trim();
    if (trimmed.length === 0)
        return DEFAULT_TITLE;
    if (trimmed.length > MAX_TITLE_LENGTH) {
        throw new errors_1.BadRequestError(`title must be at most ${MAX_TITLE_LENGTH} characters`);
    }
    return trimmed;
}
async function conversationRoutes(fastify) {
    fastify.addHook('preHandler', auth_1.authenticate);
    // POST /v1/projects/:projectId/conversations
    fastify.post('/v1/projects/:projectId/conversations', async (request, reply) => {
        const { projectId } = request.params;
        const userId = request.user.id;
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project)
            throw new errors_1.NotFoundError('Project not found');
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        const title = parseTitle(request.body);
        const conversation = await conversation_repository_1.conversationRepository.createConversation({ projectId, title });
        return reply.status(201).send({ conversation: toPublicConversation(conversation) });
    });
    // GET /v1/projects/:projectId/conversations
    fastify.get('/v1/projects/:projectId/conversations', async (request, reply) => {
        const { projectId } = request.params;
        const userId = request.user.id;
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project)
            throw new errors_1.NotFoundError('Project not found');
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        const rows = await conversation_repository_1.conversationRepository.listConversationsByProjectId(projectId);
        return reply.status(200).send({ conversations: rows.map(toPublicConversation) });
    });
    // GET /v1/projects/:projectId/conversations/:conversationId
    fastify.get('/v1/projects/:projectId/conversations/:conversationId', async (request, reply) => {
        const { projectId, conversationId } = request.params;
        const userId = request.user.id;
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project)
            throw new errors_1.NotFoundError('Project not found');
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        const conversation = await conversation_repository_1.conversationRepository.findConversationByIdAndUserId(conversationId, userId);
        if (!conversation || conversation.projectId !== projectId)
            throw new errors_1.NotFoundError('Conversation not found');
        return reply.status(200).send({ conversation: toPublicConversation(conversation) });
    });
    // GET /v1/conversations/:conversationId (alias)
    fastify.get('/v1/conversations/:conversationId', async (request, reply) => {
        const { conversationId } = request.params;
        const userId = request.user.id;
        const conversation = await conversation_repository_1.conversationRepository.findConversationByIdAndUserId(conversationId, userId);
        if (!conversation)
            throw new errors_1.NotFoundError('Conversation not found');
        (0, auth_1.assertProjectAuthorized)(request, conversation.projectId);
        return reply.status(200).send({ conversation: toPublicConversation(conversation) });
    });
    // GET /v1/projects/:projectId/conversations/:conversationId/messages
    fastify.get('/v1/projects/:projectId/conversations/:conversationId/messages', async (request, reply) => {
        const { projectId, conversationId } = request.params;
        const userId = request.user.id;
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project)
            throw new errors_1.NotFoundError('Project not found');
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        const conversation = await conversation_repository_1.conversationRepository.findConversationByIdAndUserId(conversationId, userId);
        if (!conversation || conversation.projectId !== projectId)
            throw new errors_1.NotFoundError('Conversation not found');
        const rows = await conversation_repository_1.conversationRepository.listMessagesByConversationId(conversationId);
        return reply.status(200).send({ messages: rows.map(toPublicMessage) });
    });
    // GET /v1/conversations/:conversationId/messages (alias)
    fastify.get('/v1/conversations/:conversationId/messages', async (request, reply) => {
        const { conversationId } = request.params;
        const userId = request.user.id;
        const conversation = await conversation_repository_1.conversationRepository.findConversationByIdAndUserId(conversationId, userId);
        if (!conversation)
            throw new errors_1.NotFoundError('Conversation not found');
        (0, auth_1.assertProjectAuthorized)(request, conversation.projectId);
        const rows = await conversation_repository_1.conversationRepository.listMessagesByConversationId(conversationId);
        return reply.status(200).send({ messages: rows.map(toPublicMessage) });
    });
    // POST /v1/projects/:projectId/conversations/:conversationId/messages
    fastify.post('/v1/projects/:projectId/conversations/:conversationId/messages', async (request, reply) => {
        const { projectId, conversationId } = request.params;
        const userId = request.user.id;
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project)
            throw new errors_1.NotFoundError('Project not found');
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        const conversation = await conversation_repository_1.conversationRepository.findConversationByIdAndUserId(conversationId, userId);
        if (!conversation || conversation.projectId !== projectId)
            throw new errors_1.NotFoundError('Conversation not found');
        const body = request.body;
        if (!body || typeof body !== 'object') {
            throw new errors_1.BadRequestError('Request body must be a JSON object');
        }
        const rawContent = body.content ?? body.query;
        if (typeof rawContent !== 'string' || rawContent.trim().length === 0) {
            throw new errors_1.BadRequestError('content is required and must be a non-empty string');
        }
        if (rawContent.length > 2000) {
            throw new errors_1.BadRequestError('content must be at most 2000 characters');
        }
        if (body.stream === true || request.query?.stream === 'true') {
            const generation = await generation_orchestrator_1.generationOrchestrator.createGeneration({
                projectId,
                conversationId,
                query: rawContent.trim(),
                maxRecoveryAttempts: 2,
                requestId: request.requestId,
            });
            return reply.status(202).send({
                requestId: request.requestId,
                generationId: generation.id,
                status: generation.status,
            });
        }
        const result = await generation_orchestrator_1.generationOrchestrator.sendMessage({
            projectId,
            conversationId,
            query: rawContent.trim(),
            requestId: request.requestId,
        });
        return reply.status(200).send(result);
    });
}
