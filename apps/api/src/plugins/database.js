"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dbManager = exports.DatabaseManager = void 0;
const pg_1 = require("pg");
const env_1 = require("../config/env");
class DatabaseManager {
    static instance;
    pool = null;
    isMemDb = false;
    constructor() { }
    static getInstance() {
        if (!DatabaseManager.instance) {
            DatabaseManager.instance = new DatabaseManager();
        }
        return DatabaseManager.instance;
    }
    setTestPool(testPool) {
        this.pool = testPool;
        this.isMemDb = true;
        this.pool.__isPgMem = true;
    }
    getPool() {
        if (!this.pool) {
            this.pool = new pg_1.Pool({
                connectionString: env_1.config.databaseUrl,
                max: 10,
                idleTimeoutMillis: 30000,
                connectionTimeoutMillis: 2000,
            });
            this.isMemDb = false;
        }
        return this.pool;
    }
    async checkHealth() {
        try {
            const pool = this.getPool();
            const res = await pool.query('SELECT 1 as alive');
            if (res.rows[0]?.alive === 1) {
                return { ok: true };
            }
            return { ok: false, error: 'Query returned unexpected result' };
        }
        catch (err) {
            return { ok: false, error: err.message || 'PostgreSQL connection failed' };
        }
    }
    async close() {
        if (this.pool) {
            try {
                await this.pool.end();
            }
            catch (_) { }
            this.pool = null;
        }
    }
}
exports.DatabaseManager = DatabaseManager;
exports.dbManager = DatabaseManager.getInstance();
