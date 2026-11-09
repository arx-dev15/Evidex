"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mlClient = exports.MLClient = void 0;
const env_1 = require("../config/env");
const errors_1 = require("../utils/errors");
class MLClient {
    baseUrl;
    timeoutMs;
    constructor(baseUrl = env_1.config.mlServiceUrl, timeoutMs = 5000) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.timeoutMs = timeoutMs;
    }
    async fetchWithTimeout(url, options = {}, customTimeoutMs) {
        const controller = new AbortController();
        const timeout = customTimeoutMs || this.timeoutMs;
        const id = setTimeout(() => controller.abort(), timeout);
        try {
            const response = await fetch(url, {
                ...options,
                signal: controller.signal,
            });
            clearTimeout(id);
            return response;
        }
        catch (err) {
            clearTimeout(id);
            throw new errors_1.ServiceUnavailableError('ML Service');
        }
    }
    async checkHealth() {
        try {
            const res = await this.fetchWithTimeout(`${this.baseUrl}/health`);
            if (res.ok) {
                const data = await res.json();
                return { ok: true, status: data.status };
            }
            return { ok: false, error: `HTTP ${res.status}` };
        }
        catch (err) {
            return { ok: false, error: err.message };
        }
    }
    async health() {
        const res = await this.fetchWithTimeout(`${this.baseUrl}/health`);
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('ML Service (/health)');
        }
        return res.json();
    }
    async modelInfo() {
        const res = await this.fetchWithTimeout(`${this.baseUrl}/model/info`);
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('ML Service (/model/info)');
        }
        return res.json();
    }
    async verify(payload, requestId) {
        const reqId = payload.requestId || requestId;
        const headers = { 'Content-Type': 'application/json' };
        if (reqId)
            headers['x-request-id'] = reqId;
        const res = await this.fetchWithTimeout(`${this.baseUrl}/verify`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...payload, requestId: reqId }),
        }, 30_000);
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('ML Service (/verify)');
        }
        return res.json();
    }
    async verifyBatch(payload, requestId) {
        const reqId = payload.requestId || requestId;
        const headers = { 'Content-Type': 'application/json' };
        if (reqId)
            headers['x-request-id'] = reqId;
        const res = await this.fetchWithTimeout(`${this.baseUrl}/verify/batch`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...payload, requestId: reqId }),
        }, 60_000);
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('ML Service (/verify/batch)');
        }
        return res.json();
    }
    async evaluate() {
        const res = await this.fetchWithTimeout(`${this.baseUrl}/evaluate`, {
            method: 'POST',
        });
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('ML Service (/evaluate)');
        }
        return res.json();
    }
}
exports.MLClient = MLClient;
exports.mlClient = new MLClient();
