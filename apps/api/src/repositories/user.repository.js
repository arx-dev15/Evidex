"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.userRepository = exports.UserRepository = void 0;
const database_1 = require("../plugins/database");
const id_1 = require("../utils/id");
class UserRepository {
    async createUser(data) {
        const pool = database_1.dbManager.getPool();
        const id = (0, id_1.generateId)('usr');
        const now = new Date();
        const query = `
      INSERT INTO users (id, email, password_hash, name, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, email, password_hash AS "passwordHash", name, created_at AS "createdAt", updated_at AS "updatedAt";
    `;
        try {
            const res = await pool.query(query, [id, data.email.toLowerCase().trim(), data.passwordHash, data.name.trim(), now, now]);
            return res.rows[0];
        }
        catch (err) {
            if (err && (err.code === '23505' || (err.message && err.message.includes('unique')))) {
                const { AppError } = require('../utils/errors');
                throw new AppError('EMAIL_EXISTS', 'Email is already registered', 409);
            }
            throw err;
        }
    }
    async findByEmail(email) {
        const pool = database_1.dbManager.getPool();
        const query = `
      SELECT id, email, password_hash AS "passwordHash", name, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM users
      WHERE email = $1;
    `;
        const res = await pool.query(query, [email.toLowerCase().trim()]);
        return res.rows[0] || null;
    }
    async findById(id) {
        const pool = database_1.dbManager.getPool();
        const query = `
      SELECT id, email, password_hash AS "passwordHash", name, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM users
      WHERE id = $1;
    `;
        const res = await pool.query(query, [id]);
        return res.rows[0] || null;
    }
}
exports.UserRepository = UserRepository;
exports.userRepository = new UserRepository();
