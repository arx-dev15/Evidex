"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.apiKeyRepository = exports.ApiKeyRepository = void 0;
const database_1 = require("../plugins/database");
const id_1 = require("../utils/id");
const API_KEY_COLS = `
  id,
  user_id AS "userId",
  project_id AS "projectId",
  name,
  key_prefix AS "keyPrefix",
  key_hash AS "keyHash",
  last_used_at AS "lastUsedAt",
  expires_at AS "expiresAt",
  revoked_at AS "revokedAt",
  created_at AS "createdAt",
  updated_at AS "updatedAt"
`;
class ApiKeyRepository {
    async createApiKey(data) {
        const pool = database_1.dbManager.getPool();
        const id = (0, id_1.generateId)('key');
        const now = new Date();
        const res = await pool.query(`INSERT INTO api_keys
        (id, user_id, project_id, name, key_prefix, key_hash, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)
       RETURNING ${API_KEY_COLS};`, [
            id,
            data.userId,
            data.projectId ?? null,
            data.name.trim(),
            data.keyPrefix,
            data.keyHash,
            data.expiresAt ?? null,
            now,
        ]);
        return res.rows[0];
    }
    async listApiKeysByUserId(userId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${API_KEY_COLS}
       FROM api_keys
       WHERE user_id = $1 AND revoked_at IS NULL
       ORDER BY created_at DESC;`, [userId]);
        return res.rows;
    }
    async findApiKeyByIdAndUserId(id, userId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${API_KEY_COLS}
       FROM api_keys
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL;`, [id, userId]);
        return res.rows[0] || null;
    }
    async findActiveApiKeyByHash(keyHash) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT ${API_KEY_COLS}
       FROM api_keys
       WHERE key_hash = $1
         AND revoked_at IS NULL

         AND (expires_at IS NULL OR expires_at > NOW());`, [keyHash]);
        return res.rows[0] || null;
    }
    async updateLastUsed(id) {
        const pool = database_1.dbManager.getPool();
        await pool.query(`UPDATE api_keys
       SET last_used_at = NOW(), updated_at = NOW()
       WHERE id = $1;`, [id]).catch(() => { });
    }
    async revokeApiKey(id, userId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`UPDATE api_keys
       SET revoked_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
       RETURNING id;`, [id, userId]);
        return (res.rowCount ?? 0) > 0;
    }
}
exports.ApiKeyRepository = ApiKeyRepository;
exports.apiKeyRepository = new ApiKeyRepository();
