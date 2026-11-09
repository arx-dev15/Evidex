"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.projectRepository = exports.ProjectRepository = void 0;
const database_1 = require("../plugins/database");
const id_1 = require("../utils/id");
class ProjectRepository {
    async createProject(data) {
        const pool = database_1.dbManager.getPool();
        const id = (0, id_1.generateId)('proj');
        const now = new Date();
        const query = `
      INSERT INTO projects (id, user_id, name, description, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id, user_id AS "userId", name, description, created_at AS "createdAt", updated_at AS "updatedAt";
    `;
        const res = await pool.query(query, [id, data.userId, data.name.trim(), data.description ? data.description.trim() : null, now, now]);
        return res.rows[0];
    }
    async listProjectsByUserId(userId) {
        const pool = database_1.dbManager.getPool();
        const query = `
      SELECT id, user_id AS "userId", name, description, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM projects
      WHERE user_id = $1
      ORDER BY created_at DESC NULLS LAST;
    `;
        const res = await pool.query(query, [userId]);
        return res.rows;
    }
    async findProjectById(id) {
        const pool = database_1.dbManager.getPool();
        const query = `
      SELECT id, user_id AS "userId", name, description, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM projects
      WHERE id = $1;
    `;
        const res = await pool.query(query, [id]);
        return res.rows[0] || null;
    }
    async findProjectByIdAndUserId(id, userId) {
        const pool = database_1.dbManager.getPool();
        const query = `
      SELECT id, user_id AS "userId", name, description, created_at AS "createdAt", updated_at AS "updatedAt"
      FROM projects
      WHERE id = $1 AND user_id = $2;
    `;
        const res = await pool.query(query, [id, userId]);
        return res.rows[0] || null;
    }
    async updateProject(id, userId, updates) {
        const pool = database_1.dbManager.getPool();
        // Check ownership first
        const existing = await this.findProjectByIdAndUserId(id, userId);
        if (!existing) {
            return null;
        }
        const newName = updates.name !== undefined ? updates.name.trim() : existing.name;
        const newDesc = updates.description !== undefined ? updates.description.trim() : existing.description;
        const now = new Date();
        const query = `
      UPDATE projects
      SET name = $1, description = $2, updated_at = $3
      WHERE id = $4 AND user_id = $5
      RETURNING id, user_id AS "userId", name, description, created_at AS "createdAt", updated_at AS "updatedAt";
    `;
        const res = await pool.query(query, [newName, newDesc, now, id, userId]);
        return res.rows[0] || null;
    }
    async deleteProject(id, userId) {
        const pool = database_1.dbManager.getPool();
        const query = `
      DELETE FROM projects
      WHERE id = $1 AND user_id = $2;
    `;
        const res = await pool.query(query, [id, userId]);
        return (res.rowCount ?? 0) > 0;
    }
}
exports.ProjectRepository = ProjectRepository;
exports.projectRepository = new ProjectRepository();
