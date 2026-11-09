"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.chunkRepository = exports.ChunkRepository = void 0;
const database_1 = require("../plugins/database");
class ChunkRepository {
    async saveChunks(documentId, chunks) {
        if (!chunks || chunks.length === 0)
            return;
        const pool = database_1.dbManager.getPool();
        const client = await pool.connect();
        const now = new Date();
        try {
            await client.query('BEGIN');
            // 1. Atomic Idempotency: delete existing chunks for document
            await client.query('DELETE FROM chunks WHERE document_id = $1', [documentId]);
            // 2. Insert new chunks with lineage inside the same transaction in batches
            const BATCH_SIZE = 100;
            for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
                const batch = chunks.slice(i, i + BATCH_SIZE);
                const values = [];
                const placeholders = [];
                batch.forEach((chunk, idx) => {
                    const chunkIdx = chunk.chunk_index ?? chunk.chunkIndex ?? 0;
                    const pageNum = chunk.page_number ?? chunk.pageNumber ?? 1;
                    const identifiersJson = JSON.stringify(chunk.identifiers || []);
                    const offset = idx * 9;
                    placeholders.push(`($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9})`);
                    values.push(chunk.id, documentId, chunkIdx, pageNum, chunk.text, chunk.section || null, chunk.heading || null, identifiersJson, now);
                });
                await client.query(`INSERT INTO chunks (id, document_id, chunk_index, page_number, text, section, heading, identifiers, created_at)
           VALUES ${placeholders.join(', ')}`, values);
            }
            await client.query('COMMIT');
        }
        catch (err) {
            await client.query('ROLLBACK');
            throw err;
        }
        finally {
            client.release();
        }
    }
    async getChunksByDocumentId(documentId) {
        const pool = database_1.dbManager.getPool();
        const res = await pool.query(`SELECT id, document_id, chunk_index, page_number, text, section, heading, identifiers, created_at
       FROM chunks
       WHERE document_id = $1
       ORDER BY chunk_index ASC`, [documentId]);
        return res.rows;
    }
    async deleteChunksByDocumentId(documentId) {
        const pool = database_1.dbManager.getPool();
        await pool.query('DELETE FROM chunks WHERE document_id = $1', [documentId]);
    }
}
exports.ChunkRepository = ChunkRepository;
exports.chunkRepository = new ChunkRepository();
