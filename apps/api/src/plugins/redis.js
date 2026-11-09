"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.redisManager = exports.RedisManager = void 0;
const ioredis_1 = __importDefault(require("ioredis"));
const env_1 = require("../config/env");
class RedisManager {
    static instance;
    client = null;
    constructor() { }
    static getInstance() {
        if (!RedisManager.instance) {
            RedisManager.instance = new RedisManager();
        }
        return RedisManager.instance;
    }
    getClient() {
        if (!this.client) {
            this.client = new ioredis_1.default(env_1.config.redisUrl, {
                maxRetriesPerRequest: 1,
                connectTimeout: 2000,
                retryStrategy(times) {
                    if (times > 2)
                        return null; // stop retrying quickly if unreachable
                    return Math.min(times * 200, 1000);
                },
                lazyConnect: true,
            });
            // Suppress unhandled error log spam when redis server is offline
            this.client.on('error', () => {
                // Handled silently by health check
            });
        }
        return this.client;
    }
    async checkHealth() {
        try {
            if (this.client && this.client.status !== 'ready' && this.client.status !== 'connect') {
                try {
                    this.client.disconnect();
                }
                catch (_) { }
                this.client = null;
            }
            const client = this.getClient();
            if (client.status === 'wait') {
                await client.connect();
            }
            const pong = await client.ping();
            if (pong === 'PONG') {
                return { ok: true };
            }
            return { ok: false, error: `Redis ping returned ${pong}` };
        }
        catch (err) {
            if (this.client) {
                try {
                    this.client.disconnect();
                }
                catch (_) { }
                this.client = null;
            }
            return { ok: false, error: err.message || 'Redis connection failed' };
        }
    }
    async close() {
        if (this.client) {
            try {
                await this.client.quit();
            }
            catch (_) {
                this.client.disconnect();
            }
            this.client = null;
        }
    }
}
exports.RedisManager = RedisManager;
exports.redisManager = RedisManager.getInstance();
