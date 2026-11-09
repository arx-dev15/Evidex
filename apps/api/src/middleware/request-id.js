"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerRequestId = registerRequestId;
const uuid_1 = require("uuid");
async function registerRequestId(fastify) {
    fastify.addHook('onRequest', async (request, reply) => {
        const incomingRequestId = request.headers['x-request-id'];
        const requestId = incomingRequestId && incomingRequestId.trim() !== ''
            ? incomingRequestId
            : `req_${(0, uuid_1.v4)().replace(/-/g, '').substring(0, 12)}`;
        request.requestId = requestId;
        reply.header('x-request-id', requestId);
    });
}
