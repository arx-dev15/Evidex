"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.authRoutes = authRoutes;
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const env_1 = require("../config/env");
const user_repository_1 = require("../repositories/user.repository");
const auth_1 = require("../middleware/auth");
const rate_limit_1 = require("../middleware/rate-limit");
const errors_1 = require("../utils/errors");
async function authRoutes(fastify) {
    // POST /v1/auth/register
    fastify.post('/v1/auth/register', { preHandler: [rate_limit_1.authRateLimiter] }, async (request, reply) => {
        const { email, password, name } = (request.body || {});
        if (!email || typeof email !== 'string' || !email.includes('@')) {
            throw new errors_1.BadRequestError('Valid email is required');
        }
        if (!password || typeof password !== 'string' || password.length < 6) {
            throw new errors_1.BadRequestError('Password must be at least 6 characters long');
        }
        if (!name || typeof name !== 'string' || name.trim().length === 0) {
            throw new errors_1.BadRequestError('Name is required');
        }
        const existing = await user_repository_1.userRepository.findByEmail(email);
        if (existing) {
            throw new errors_1.AppError('EMAIL_EXISTS', 'Email is already registered', 409);
        }
        const passwordHash = await bcryptjs_1.default.hash(password, 10);
        const user = await user_repository_1.userRepository.createUser({
            email,
            passwordHash,
            name,
        });
        const token = jsonwebtoken_1.default.sign({ sub: user.id }, env_1.config.jwtSecret, {
            expiresIn: env_1.config.jwtExpiresIn,
        });
        return reply.status(201).send({
            user: {
                id: user.id,
                email: user.email,
                name: user.name,
                createdAt: user.createdAt.toISOString(),
                updatedAt: user.updatedAt.toISOString(),
            },
            token,
        });
    });
    // POST /v1/auth/login
    fastify.post('/v1/auth/login', { preHandler: [rate_limit_1.authRateLimiter] }, async (request, reply) => {
        const { email, password } = (request.body || {});
        if (!email || !password) {
            throw new errors_1.BadRequestError('Email and password are required');
        }
        const user = await user_repository_1.userRepository.findByEmail(email);
        if (!user) {
            throw new errors_1.AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
        }
        const isMatch = await bcryptjs_1.default.compare(password, user.passwordHash);
        if (!isMatch) {
            throw new errors_1.AppError('INVALID_CREDENTIALS', 'Invalid email or password', 401);
        }
        const token = jsonwebtoken_1.default.sign({ sub: user.id }, env_1.config.jwtSecret, {
            expiresIn: env_1.config.jwtExpiresIn,
        });
        const parseDate = (d) => {
            if (!d)
                return new Date(0).toISOString();
            const parsed = new Date(d);
            return isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
        };
        return reply.status(200).send({
            user: {
                id: user.id,
                email: user.email,
                name: user.name,
                createdAt: parseDate(user.createdAt),
                updatedAt: parseDate(user.updatedAt),
            },
            token,
        });
    });
    // POST /v1/auth/logout
    fastify.post('/v1/auth/logout', async (request, reply) => {
        return reply.status(200).send({
            message: 'Logged out successfully',
        });
    });
    // GET /v1/auth/me
    fastify.get('/v1/auth/me', { preHandler: [auth_1.authenticate] }, async (request, reply) => {
        const user = request.user;
        const dbUser = await user_repository_1.userRepository.findById(user.id);
        if (!dbUser) {
            throw new errors_1.AppError('UNAUTHORIZED', 'Authenticated user no longer exists', 401);
        }
        const parseDate = (d) => {
            if (!d)
                return new Date(0).toISOString();
            const parsed = new Date(d);
            return isNaN(parsed.getTime()) ? new Date(0).toISOString() : parsed.toISOString();
        };
        return reply.status(200).send({
            user: {
                id: dbUser.id,
                email: dbUser.email,
                name: dbUser.name,
                createdAt: parseDate(dbUser.createdAt),
                updatedAt: parseDate(dbUser.updatedAt),
            },
        });
    });
}
