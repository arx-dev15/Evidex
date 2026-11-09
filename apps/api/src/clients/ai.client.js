"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.aiClient = exports.AIClient = void 0;
const env_1 = require("../config/env");
const errors_1 = require("../utils/errors");
class AIClient {
    baseUrl;
    timeoutMs;
    constructor(baseUrl = env_1.config.aiServiceUrl, timeoutMs = 5000) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.timeoutMs = timeoutMs;
    }
    async fetchWithTimeout(url, options = {}, customTimeoutMs, externalSignal) {
        const controller = new AbortController();
        const timeout = customTimeoutMs || this.timeoutMs;
        const id = setTimeout(() => controller.abort(), timeout);
        const onAbort = () => {
            controller.abort();
        };
        if (externalSignal) {
            if (externalSignal.aborted) {
                controller.abort();
            }
            else {
                externalSignal.addEventListener('abort', onAbort, { once: true });
            }
        }
        try {
            const response = await fetch(url, {
                ...options,
                signal: controller.signal,
            });
            clearTimeout(id);
            if (externalSignal) {
                externalSignal.removeEventListener('abort', onAbort);
            }
            return response;
        }
        catch (err) {
            clearTimeout(id);
            if (externalSignal) {
                externalSignal.removeEventListener('abort', onAbort);
            }
            if (externalSignal?.aborted || err?.name === 'AbortError') {
                const cancelErr = new Error('Request was aborted by user');
                cancelErr.name = 'AbortError';
                throw cancelErr;
            }
            throw new errors_1.ServiceUnavailableError('AI Service');
        }
    }
    async checkHealth() {
        try {
            const res = await this.fetchWithTimeout(`${this.baseUrl}/health`);
            if (res.ok) {
                const data = await res.json();
                return {
                    ok: true,
                    status: data.status,
                    retrievalMode: data.retrievalMode,
                    degradationReason: data.degradationReason ?? undefined,
                };
            }
            return { ok: false, error: `HTTP ${res.status}` };
        }
        catch (err) {
            return { ok: false, error: err.message };
        }
    }
    async ingest(documentId, projectId, fileBuffer, filename, requestId) {
        const formData = new FormData();
        const blob = new Blob([new Uint8Array(fileBuffer)], { type: 'application/pdf' });
        formData.append('file', blob, filename);
        formData.append('documentId', documentId);
        formData.append('projectId', projectId);
        const headers = {};
        if (requestId)
            headers['x-request-id'] = requestId;
        const res = await this.fetchWithTimeout(`${this.baseUrl}/ingest`, {
            method: 'POST',
            headers,
            body: formData,
        }, 180000 // 180s (3m) timeout for large PDF parsing, embedding, and indexing
        );
        if (res.status === 400 || res.status === 422) {
            // Invalid/unreadable upload: the AI service returns a sanitized validation message.
            let detail = 'Uploaded PDF could not be processed';
            try {
                const body = await res.json();
                if (typeof body?.detail === 'string')
                    detail = body.detail;
            }
            catch {
                /* keep default */
            }
            throw new errors_1.BadRequestError(detail);
        }
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('AI Service (/ingest)');
        }
        return res.json();
    }
    async verifyIndex(documentId, projectId, expectedCount, requestId) {
        const headers = {};
        if (requestId)
            headers['x-request-id'] = requestId;
        const url = new URL(`${this.baseUrl}/documents/${documentId}/verify-index`);
        url.searchParams.append('projectId', projectId);
        if (expectedCount !== undefined) {
            url.searchParams.append('expectedCount', String(expectedCount));
        }
        const res = await this.fetchWithTimeout(url.toString(), {
            method: 'GET',
            headers,
        });
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('AI Service (/verify-index)');
        }
        return res.json();
    }
    async retrieve(payload, requestId) {
        const headers = { 'Content-Type': 'application/json' };
        if (requestId)
            headers['x-request-id'] = requestId;
        const res = await this.fetchWithTimeout(`${this.baseUrl}/retrieve`, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
        });
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('AI Service (/retrieve)');
        }
        return res.json();
    }
    async generate(payload, requestId, signal) {
        const reqId = payload.requestId || requestId;
        const headers = { 'Content-Type': 'application/json' };
        if (reqId)
            headers['x-request-id'] = reqId;
        const GENERATE_TIMEOUT_MS = 90_000; // real LLM calls run far longer than ingest
        const res = await this.fetchWithTimeout(`${this.baseUrl}/generate`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...payload, requestId: reqId }),
        }, GENERATE_TIMEOUT_MS, signal);
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('AI Service (/generate)');
        }
        return res.json();
    }
    async generateStream(payload, onEvent, requestId, signal) {
        const reqId = payload.requestId || requestId;
        const headers = {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
        };
        if (reqId)
            headers['x-request-id'] = reqId;
        const STREAM_TIMEOUT_MS = 120_000;
        const res = await this.fetchWithTimeout(`${this.baseUrl}/generate/stream`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...payload, requestId: reqId }),
        }, STREAM_TIMEOUT_MS, signal);
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('AI Service (/generate/stream)');
        }
        if (!res.body) {
            throw new errors_1.ServiceUnavailableError('AI Service (/generate/stream): empty stream body');
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalResult = null;
        while (true) {
            if (signal?.aborted) {
                reader.cancel().catch(() => { });
                const err = new Error('Request was aborted by user');
                err.name = 'AbortError';
                throw err;
            }
            const { done, value } = await reader.read();
            if (done)
                break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() || '';
            for (const block of blocks) {
                if (!block.trim())
                    continue;
                let eventType = 'message';
                let dataStr = '';
                for (const rawLine of block.split('\n')) {
                    const line = rawLine.trim();
                    if (line.startsWith('event:')) {
                        eventType = line.slice(6).trim();
                    }
                    else if (line.startsWith('data:')) {
                        dataStr = line.slice(5).trim();
                    }
                }
                if (dataStr) {
                    try {
                        const data = JSON.parse(dataStr);
                        onEvent(eventType, data);
                        if (eventType === 'generation.completed') {
                            finalResult = data;
                        }
                        else if (eventType === 'generation.failed') {
                            finalResult = {
                                requestId: reqId || '',
                                generationId: payload.generationId || '',
                                status: 'failed',
                                answer: '',
                                evidence: [],
                                error: data,
                                claims: [],
                            };
                        }
                    }
                    catch (_) {
                        // Ignore malformed chunks
                    }
                }
            }
        }
        if (!finalResult) {
            throw new errors_1.ServiceUnavailableError('AI Service (/generate/stream): stream ended without terminal event');
        }
        return finalResult;
    }
    async recover(payload, requestId, signal) {
        const reqId = payload.requestId || requestId;
        const headers = { 'Content-Type': 'application/json' };
        if (reqId)
            headers['x-request-id'] = reqId;
        const res = await this.fetchWithTimeout(`${this.baseUrl}/recover`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ ...payload, requestId: reqId }),
        }, 60000, // 60s timeout for recovery retrieval and LLM call
        signal);
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('AI Service (/recover)');
        }
        return res.json();
    }
    async deleteDocument(documentId, projectId, requestId) {
        const headers = {};
        if (requestId)
            headers['x-request-id'] = requestId;
        const query = new URLSearchParams({ projectId }).toString();
        const res = await this.fetchWithTimeout(`${this.baseUrl}/documents/${documentId}?${query}`, {
            method: 'DELETE',
            headers,
        });
        if (!res.ok) {
            throw new errors_1.ServiceUnavailableError('AI Service (/documents/delete)');
        }
        return res.json();
    }
}
exports.AIClient = AIClient;
exports.aiClient = new AIClient();
