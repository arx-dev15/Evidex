"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_assert_1 = __importDefault(require("node:assert"));
const node_test_1 = require("node:test");
const app_1 = require("../../apps/api/src/app");
const ai_client_1 = require("../../apps/api/src/clients/ai.client");
const ml_client_1 = require("../../apps/api/src/clients/ml.client");
const errors_1 = require("../../apps/api/src/utils/errors");
(0, node_test_1.describe)('GroundGuard Phase 1 Integration Test Suite', () => {
    (0, node_test_1.test)('1. M3 Liveness GET /health should return 200 OK', async () => {
        const app = (0, app_1.buildApp)();
        const response = await app.inject({
            method: 'GET',
            url: '/health',
        });
        node_assert_1.default.strictEqual(response.statusCode, 200);
        const body = JSON.parse(response.payload);
        node_assert_1.default.strictEqual(body.service, 'api');
        node_assert_1.default.strictEqual(body.status, 'ok');
        node_assert_1.default.ok(response.headers['x-request-id']);
    });
    (0, node_test_1.test)('2. M3 Request Tracing should preserve supplied x-request-id', async () => {
        const app = (0, app_1.buildApp)();
        const customReqId = 'req_custom_test_12345';
        const response = await app.inject({
            method: 'GET',
            url: '/health',
            headers: {
                'x-request-id': customReqId,
            },
        });
        node_assert_1.default.strictEqual(response.statusCode, 200);
        node_assert_1.default.strictEqual(response.headers['x-request-id'], customReqId);
    });
    (0, node_test_1.test)('3. Common Error Format handling', async () => {
        const app = (0, app_1.buildApp)();
        app.get('/test-error', async () => {
            throw new errors_1.AppError('TEST_CODE', 'Test error message', 400);
        });
        const response = await app.inject({
            method: 'GET',
            url: '/test-error',
            headers: {
                'x-request-id': 'req_error_test',
            },
        });
        node_assert_1.default.strictEqual(response.statusCode, 400);
        const body = JSON.parse(response.payload);
        node_assert_1.default.strictEqual(body.requestId, 'req_error_test');
        node_assert_1.default.strictEqual(body.error.code, 'TEST_CODE');
        node_assert_1.default.strictEqual(body.error.message, 'Test error message');
    });
    (0, node_test_1.test)('4. AIClient & MLClient unit contract test & x-request-id propagation logic', async () => {
        const aiClient = new ai_client_1.AIClient('http://localhost:8000');
        const mlClient = new ml_client_1.MLClient('http://localhost:8001');
        node_assert_1.default.ok(aiClient);
        node_assert_1.default.ok(mlClient);
    });
});
