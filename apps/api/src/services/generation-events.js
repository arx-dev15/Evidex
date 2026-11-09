"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generationEvents = exports.TERMINAL_EVENTS = void 0;
const events_1 = require("events");
const redis_1 = require("../plugins/redis");
exports.TERMINAL_EVENTS = new Set(['generation.completed', 'generation.failed']);
const BUFFER_TTL_MS = 5 * 60 * 1000;
const MAX_BUFFER_EVENTS = 1000;
const REDIS_KEY_PREFIX = 'gg:events:';
const REDIS_CANCEL_PREFIX = 'gg:cancel:';
const REDIS_TTL_SEC = 300;
class GenerationEventBus {
    emitter = new events_1.EventEmitter();
    buffers = new Map();
    cancelledSet = new Set();
    constructor() {
        this.emitter.setMaxListeners(0);
    }
    publish(generationId, event, data = {}) {
        const buffer = this.buffers.get(generationId) ?? [];
        const evt = { id: buffer.length + 1, event, data };
        buffer.push(evt);
        if (buffer.length > MAX_BUFFER_EVENTS) {
            buffer.shift();
        }
        this.buffers.set(generationId, buffer);
        this.emitter.emit(generationId, evt);
        // Ephemeral Redis publish & replay buffer (transient, best-effort)
        try {
            const client = redis_1.redisManager.getClient();
            if (client && client.status === 'ready') {
                const payload = JSON.stringify(evt);
                client.rpush(`${REDIS_KEY_PREFIX}${generationId}`, payload).catch(() => { });
                client.expire(`${REDIS_KEY_PREFIX}${generationId}`, REDIS_TTL_SEC).catch(() => { });
                client.publish(`${REDIS_KEY_PREFIX}${generationId}`, payload).catch(() => { });
            }
        }
        catch {
            // Redis is optional runtime state; memory fallback continues
        }
        if (exports.TERMINAL_EVENTS.has(event)) {
            const timer = setTimeout(() => {
                this.buffers.delete(generationId);
                this.cancelledSet.delete(generationId);
            }, BUFFER_TTL_MS);
            timer.unref();
        }
    }
    history(generationId) {
        return this.buffers.get(generationId) ?? [];
    }
    isTerminal(generationId) {
        return this.history(generationId).some((e) => exports.TERMINAL_EVENTS.has(e.event));
    }
    markCancelled(generationId) {
        this.cancelledSet.add(generationId);
        try {
            const client = redis_1.redisManager.getClient();
            if (client && client.status === 'ready') {
                client.set(`${REDIS_CANCEL_PREFIX}${generationId}`, '1', 'EX', REDIS_TTL_SEC).catch(() => { });
            }
        }
        catch {
            // Redis is optional runtime state
        }
    }
    async isCancelled(generationId) {
        if (this.cancelledSet.has(generationId))
            return true;
        try {
            const client = redis_1.redisManager.getClient();
            if (client && client.status === 'ready') {
                const val = await client.get(`${REDIS_CANCEL_PREFIX}${generationId}`);
                if (val === '1') {
                    this.cancelledSet.add(generationId);
                    return true;
                }
            }
        }
        catch {
            // Fallback to local memory check
        }
        return false;
    }
    subscribe(generationId, listener) {
        this.emitter.on(generationId, listener);
        return () => this.emitter.off(generationId, listener);
    }
}
exports.generationEvents = new GenerationEventBus();
