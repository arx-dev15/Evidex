"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.assertProjectAuthorized = assertProjectAuthorized;
exports.authenticate = authenticate;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const env_1 = require("../config/env");
const user_repository_1 = require("../repositories/user.repository");
const errors_1 = require("../utils/errors");
const node_crypto_1 = __importDefault(require("node:crypto"));
const api_key_repository_1 = require("../repositories/api-key.repository");
function assertProjectAuthorized(request, projectId) {
    if (request.apiKey && request.apiKey.projectId && request.apiKey.projectId !== projectId) {
        throw new errors_1.AppError('FORBIDDEN', 'API key is not authorized to access this project', 403);
    }
}
async function authenticate(request, reply) {
    const authHeader = request.headers.authorization;
    const isBearerKey = authHeader?.startsWith('Bearer gg_');
    const rawApiKey = request.headers['x-api-key'] ||
        (authHeader?.startsWith('ApiKey ') ? authHeader.substring(7).trim() : undefined) ||
        (isBearerKey ? authHeader?.substring(7).trim() : undefined);
    if (rawApiKey) {
        const keyHash = node_crypto_1.default.createHash('sha256').update(rawApiKey.trim()).digest('hex');
        const apiKey = await api_key_repository_1.apiKeyRepository.findActiveApiKeyByHash(keyHash);
        if (!apiKey) {
            throw new errors_1.AppError('UNAUTHORIZED', 'Invalid or revoked API key', 401);
        }
        const dbUser = await user_repository_1.userRepository.findById(apiKey.userId);
        if (!dbUser) {
            throw new errors_1.AppError('UNAUTHORIZED', 'User associated with API key not found', 401);
        }
        api_key_repository_1.apiKeyRepository.updateLastUsed(apiKey.id);
        request.user = {
            id: dbUser.id,
            email: dbUser.email,
            name: dbUser.name,
        };
        request.apiKey = {
            id: apiKey.id,
            projectId: apiKey.projectId,
        };
        return;
    }
    let token;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        token = authHeader.substring(7).trim();
    }
    if (!token) {
        throw new errors_1.AppError('UNAUTHORIZED', 'Authentication required', 401);
    }
    let decoded;
    try {
        decoded = jsonwebtoken_1.default.verify(token, env_1.config.jwtSecret);
    }
    catch (err) {
        if (err.name === 'TokenExpiredError') {
            throw new errors_1.AppError('UNAUTHORIZED', 'Token has expired', 401);
        }
        throw new errors_1.AppError('UNAUTHORIZED', 'Invalid authentication token', 401);
    }
    const userId = decoded.sub;
    if (!userId || typeof userId !== 'string') {
        throw new errors_1.AppError('UNAUTHORIZED', 'Invalid token payload', 401);
    }
    const dbUser = await user_repository_1.userRepository.findById(userId);
    if (!dbUser) {
        throw new errors_1.AppError('UNAUTHORIZED', 'Authenticated user no longer exists', 401);
    }
    request.user = {
        id: dbUser.id,
        email: dbUser.email,
        name: dbUser.name,
    };
}
