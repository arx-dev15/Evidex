"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.documentOrchestrator = exports.DocumentOrchestrator = void 0;
const document_repository_1 = require("../repositories/document.repository");
const chunk_repository_1 = require("../repositories/chunk.repository");
const ai_client_1 = require("../clients/ai.client");
const storage_1 = require("../utils/storage");
const id_1 = require("../utils/id");
const errors_1 = require("../utils/errors");
function toPublicDocument(dbDoc) {
    return {
        id: dbDoc.id,
        projectId: dbDoc.projectId,
        filename: dbDoc.filename,
        fileSize: dbDoc.fileSize,
        mimeType: dbDoc.mimeType,
        status: dbDoc.status,
        errorMessage: dbDoc.errorMessage || undefined,
        chunksCount: dbDoc.chunksCount,
        createdAt: dbDoc.createdAt.toISOString(),
        updatedAt: dbDoc.updatedAt.toISOString(),
    };
}
class DocumentOrchestrator {
    async executeIngestionPipeline(docId, projectId, fileBuffer, filename, requestId) {
        // 3. Invoke M2 AI Service HTTP Ingestion
        let m2IndexingSucceeded = false;
        try {
            const ingestRes = await ai_client_1.aiClient.ingest(docId, projectId, fileBuffer, filename, requestId);
            const isIngestSuccessful = (ingestRes.status === 'completed' || ingestRes.status === 'ready') &&
                Boolean(ingestRes.indexStatus?.qdrant) &&
                Boolean(ingestRes.indexStatus?.tantivy) &&
                (ingestRes.chunksCreated > 0 || (ingestRes.chunks && ingestRes.chunks.length > 0));
            if (!isIngestSuccessful) {
                const sanitizedMsg = ingestRes.errorMessage || 'Document processing failed or retrieval artifacts were incomplete';
                // Compensating cleanup if partial indexing occurred in derived stores
                try {
                    await ai_client_1.aiClient.deleteDocument(docId, projectId);
                }
                catch (_) {
                    // Compensating cleanup attempt completed
                }
                const failedDoc = await document_repository_1.documentRepository.updateStatus(docId, 'failed', 0, sanitizedMsg);
                return toPublicDocument(failedDoc);
            }
            m2IndexingSucceeded = true;
            // Persist canonical chunks and lineage metadata in PostgreSQL
            if (ingestRes.chunks && ingestRes.chunks.length > 0) {
                await chunk_repository_1.chunkRepository.saveChunks(docId, ingestRes.chunks);
            }
            // Verify 3-way parity across PostgreSQL, Qdrant, and Tantivy before marking READY (Section 2)
            const pgChunks = await chunk_repository_1.chunkRepository.getChunksByDocumentId(docId);
            const pgCount = pgChunks.length;
            const expectedCount = ingestRes.chunksCreated || (ingestRes.chunks ? ingestRes.chunks.length : 0);
            if (pgCount !== expectedCount || pgCount === 0) {
                throw new Error(`Canonical chunk count mismatch: expected ${expectedCount}, got ${pgCount} in PostgreSQL`);
            }
            const verifyRes = await ai_client_1.aiClient.verifyIndex(docId, projectId, pgCount, requestId);
            if (!verifyRes.consistent || verifyRes.qdrantCount !== pgCount || verifyRes.tantivyCount !== pgCount) {
                throw new Error(`Index parity mismatch: PG=${pgCount}, Qdrant=${verifyRes.qdrantCount}, Tantivy=${verifyRes.tantivyCount}`);
            }
            // 4. M3 performs the final status transition to 'ready' only after all 3 stores match exactly
            const readyDoc = await document_repository_1.documentRepository.updateStatus(docId, 'ready', pgCount, undefined);
            return toPublicDocument(readyDoc);
        }
        catch (err) {
            // Compensating cleanup: If M2 indexing succeeded but M3 canonical persistence failed, purge M2 derived stores
            if (m2IndexingSucceeded) {
                try {
                    await ai_client_1.aiClient.deleteDocument(docId, projectId);
                }
                catch (_) {
                    // Compensating cleanup attempt completed
                }
            }
            // Invalid/unreadable PDF: record the sanitized validation reason and return 400 to the client.
            if (err instanceof errors_1.BadRequestError) {
                await document_repository_1.documentRepository.updateStatus(docId, 'failed', 0, err.message);
                throw err;
            }
            // On exception/timeout, M3 marks the document status 'failed' with informative message
            const sanitizedMsg = err?.message?.includes('AI Service')
                ? 'Document processing service unavailable or timed out'
                : err?.message || 'Document processing service unavailable or persistence failed';
            const failedDoc = await document_repository_1.documentRepository.updateStatus(docId, 'failed', 0, sanitizedMsg);
            return toPublicDocument(failedDoc);
        }
    }
    async processDocumentUpload(data) {
        // 1. PDF Content Validation (MIME & PDF Header Magic Bytes)
        if (data.fileBuffer.length === 0) {
            throw new errors_1.BadRequestError('Uploaded file is empty');
        }
        const magicBytes = data.fileBuffer.subarray(0, 4).toString('utf-8');
        if (!magicBytes.startsWith('%PDF')) {
            throw new errors_1.BadRequestError('Uploaded file is not a valid PDF document');
        }
        // 2. Generate document ID and persist file to disk
        const docId = (0, id_1.generateId)('doc');
        const filePath = await (0, storage_1.saveUploadedFile)(data.projectId, docId, data.fileBuffer);
        // Insert initial document record in PostgreSQL ('uploaded') with real filePath
        const tempDoc = await document_repository_1.documentRepository.createDocument({
            id: docId,
            projectId: data.projectId,
            filename: data.filename,
            fileSize: data.fileSize,
            mimeType: data.mimeType,
            filePath: filePath,
        });
        // Update with status 'processing'
        await document_repository_1.documentRepository.updateStatus(tempDoc.id, 'processing');
        if (data.isAsync) {
            // Asynchronous background ingestion
            this.executeIngestionPipeline(tempDoc.id, data.projectId, data.fileBuffer, data.filename, data.requestId).catch(() => { });
            return toPublicDocument({ ...tempDoc, status: 'processing' });
        }
        // Synchronous execution path (for tests and synchronous callers)
        return this.executeIngestionPipeline(tempDoc.id, data.projectId, data.fileBuffer, data.filename, data.requestId);
    }
    async deleteDocument(documentId, projectId) {
        const existing = await document_repository_1.documentRepository.findDocumentByIdAndProjectId(documentId, projectId);
        if (!existing) {
            throw new errors_1.NotFoundError('Document not found');
        }
        // Step 1: If document was ready or processing, purge derived stores (Qdrant, Tantivy, NetworkX) via M2
        if (existing.status === 'ready' || existing.status === 'processing') {
            try {
                await ai_client_1.aiClient.deleteDocument(documentId, projectId);
            }
            catch (err) {
                throw new errors_1.ServiceUnavailableError('AI Service derived index purge failed');
            }
        }
        else {
            // If failed or uploaded, attempt cleanup in M2 if reachable
            try {
                await ai_client_1.aiClient.deleteDocument(documentId, projectId);
            }
            catch (_) {
                // Safe to proceed since unready documents never indexed derived data
            }
        }
        // Step 2: Atomic SQL ON DELETE CASCADE removes document row & all associated vector chunks from PostgreSQL
        const deleted = await document_repository_1.documentRepository.deleteDocument(documentId, projectId);
        if (!deleted) {
            throw new errors_1.NotFoundError('Document not found');
        }
        // Step 3: Unlink physical file from disk
        if (deleted.filePath) {
            await (0, storage_1.deleteStoredFile)(deleted.filePath);
        }
    }
}
exports.DocumentOrchestrator = DocumentOrchestrator;
exports.documentOrchestrator = new DocumentOrchestrator();
