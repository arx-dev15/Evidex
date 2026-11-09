"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildApp = buildApp;
const fastify_1 = __importDefault(require("fastify"));
const cors_1 = __importDefault(require("@fastify/cors"));
const multipart_1 = __importDefault(require("@fastify/multipart"));
const request_id_1 = require("./middleware/request-id");
const error_handler_1 = require("./middleware/error-handler");
const health_1 = require("./routes/health");
const auth_1 = require("./routes/auth");
const projects_1 = require("./routes/projects");
const documents_1 = require("./routes/documents");
const conversations_1 = require("./routes/conversations");
const generations_1 = require("./routes/generations");
const api_keys_1 = require("./routes/api-keys");
const evaluations_1 = require("./routes/evaluations");
function buildApp() {
    const app = (0, fastify_1.default)({
        logger: {
            level: process.env.NODE_ENV === 'test' ? 'silent' : 'info',
        },
    });
    // Middleware / Plugins
    app.register(cors_1.default, { origin: true });
    app.register(multipart_1.default, {
        limits: {
            fileSize: 10 * 1024 * 1024, // 10MB limit
        },
    });
    (0, request_id_1.registerRequestId)(app);
    (0, error_handler_1.registerErrorHandler)(app);
    // Allow bodyless JSON POST/PUT requests to parse as empty object rather than throw FST_ERR_CTP_EMPTY_JSON_BODY
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
        if (!body || (typeof body === 'string' && body.trim() === '')) {
            return done(null, {});
        }
        try {
            done(null, JSON.parse(body));
        }
        catch (err) {
            done(err, undefined);
        }
    });
    // Routes
    app.register(health_1.healthRoutes);
    app.register(auth_1.authRoutes);
    app.register(projects_1.projectRoutes);
    app.register(documents_1.documentRoutes);
    app.register(conversations_1.conversationRoutes);
    app.register(generations_1.generationRoutes);
    app.register(api_keys_1.apiKeyRoutes);
    app.register(evaluations_1.evaluationRoutes);
    return app;
}
