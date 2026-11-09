"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.documentRoutes = documentRoutes;
const auth_1 = require("../middleware/auth");
const project_repository_1 = require("../repositories/project.repository");
const document_repository_1 = require("../repositories/document.repository");
const document_orchestrator_1 = require("../services/document.orchestrator");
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
async function documentRoutes(fastify) {
    // All document routes require authentication
    fastify.addHook('preHandler', auth_1.authenticate);
    // POST /v1/projects/:projectId/documents
    fastify.post('/v1/projects/:projectId/documents', async (request, reply) => {
        const { projectId } = request.params;
        const userId = request.user.id;
        // 1. Verify project ownership (must return 404 if unauthorized)
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project) {
            throw new errors_1.NotFoundError('Project not found');
        }
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        // 2. Validate multipart payload
        if (!request.isMultipart()) {
            throw new errors_1.BadRequestError('Multipart request with PDF file is required');
        }
        const data = await request.file({
            limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
        });
        if (!data) {
            throw new errors_1.BadRequestError('PDF file is required');
        }
        const fileBuffer = await data.toBuffer();
        if (data.file.truncated) {
            throw new errors_1.PayloadTooLargeError('File size exceeds maximum allowed limit of 10MB');
        }
        if (fileBuffer.length === 0) {
            throw new errors_1.BadRequestError('Uploaded file is empty');
        }
        const rawFilename = data.filename || 'document.pdf';
        if (rawFilename.length > 255) {
            throw new errors_1.BadRequestError('Filename must not exceed 255 characters');
        }
        if (rawFilename.includes('..') || rawFilename.includes('/') || rawFilename.includes('\\')) {
            throw new errors_1.BadRequestError('Filename contains illegal path traversal characters');
        }
        // 3. Orchestrate ingestion workflow (supports async background ingestion when ?async=true)
        const isAsync = request.query?.async === 'true' || request.headers['x-async'] === 'true';
        const document = await document_orchestrator_1.documentOrchestrator.processDocumentUpload({
            projectId,
            filename: data.filename,
            fileSize: fileBuffer.length,
            mimeType: data.mimetype,
            fileBuffer,
            requestId: request.id,
            isAsync,
        });
        return reply.status(201).send({ document });
    });
    // GET /v1/projects/:projectId/documents
    fastify.get('/v1/projects/:projectId/documents', async (request, reply) => {
        const { projectId } = request.params;
        const userId = request.user.id;
        // Verify project ownership
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(projectId, userId);
        if (!project) {
            throw new errors_1.NotFoundError('Project not found');
        }
        (0, auth_1.assertProjectAuthorized)(request, projectId);
        const dbDocs = await document_repository_1.documentRepository.listDocumentsByProjectId(projectId);
        return reply.status(200).send({
            documents: dbDocs.map(toPublicDocument),
        });
    });
    // GET /v1/documents/:documentId
    fastify.get('/v1/documents/:documentId', async (request, reply) => {
        const { documentId } = request.params;
        const userId = request.user.id;
        const dbDoc = await document_repository_1.documentRepository.findDocumentById(documentId);
        if (!dbDoc) {
            throw new errors_1.NotFoundError('Document not found');
        }
        // Verify user owns the project that owns the document
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(dbDoc.projectId, userId);
        if (!project) {
            throw new errors_1.NotFoundError('Document not found');
        }
        (0, auth_1.assertProjectAuthorized)(request, dbDoc.projectId);
        return reply.status(200).send({
            document: toPublicDocument(dbDoc),
        });
    });
    // GET /v1/documents/:documentId/status
    fastify.get('/v1/documents/:documentId/status', async (request, reply) => {
        const { documentId } = request.params;
        const userId = request.user.id;
        const dbDoc = await document_repository_1.documentRepository.findDocumentById(documentId);
        if (!dbDoc) {
            throw new errors_1.NotFoundError('Document not found');
        }
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(dbDoc.projectId, userId);
        if (!project) {
            throw new errors_1.NotFoundError('Document not found');
        }
        (0, auth_1.assertProjectAuthorized)(request, dbDoc.projectId);
        return reply.status(200).send({
            documentId: dbDoc.id,
            status: dbDoc.status,
            chunksCount: dbDoc.chunksCount,
            errorMessage: dbDoc.errorMessage || undefined,
        });
    });
    // DELETE /v1/documents/:documentId
    fastify.delete('/v1/documents/:documentId', async (request, reply) => {
        const { documentId } = request.params;
        const userId = request.user.id;
        const dbDoc = await document_repository_1.documentRepository.findDocumentById(documentId);
        if (!dbDoc) {
            throw new errors_1.NotFoundError('Document not found');
        }
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(dbDoc.projectId, userId);
        if (!project) {
            throw new errors_1.NotFoundError('Document not found');
        }
        (0, auth_1.assertProjectAuthorized)(request, dbDoc.projectId);
        await document_orchestrator_1.documentOrchestrator.deleteDocument(documentId, dbDoc.projectId);
        return reply.status(200).send({
            message: 'Document deleted successfully',
        });
    });
    // GET /v1/documents/:documentId/content (Stream raw PDF bytes)
    fastify.get('/v1/documents/:documentId/content', async (request, reply) => {
        const { documentId } = request.params;
        const userId = request.user.id;
        const dbDoc = await document_repository_1.documentRepository.findDocumentById(documentId);
        if (!dbDoc) {
            throw new errors_1.NotFoundError('Document not found');
        }
        const project = await project_repository_1.projectRepository.findProjectByIdAndUserId(dbDoc.projectId, userId);
        if (!project) {
            throw new errors_1.NotFoundError('Document not found');
        }
        (0, auth_1.assertProjectAuthorized)(request, dbDoc.projectId);
        const path = await Promise.resolve().then(() => __importStar(require('path')));
        const fs = await Promise.resolve().then(() => __importStar(require('fs')));
        const UPLOADS_BASE_DIR = path.resolve(process.cwd(), 'uploads');
        const safeProjectDir = path.resolve(UPLOADS_BASE_DIR, dbDoc.projectId);
        const candidatePath = path.resolve(safeProjectDir, `${dbDoc.id}.pdf`);
        let finalFilePath = null;
        if (fs.existsSync(candidatePath) && candidatePath.startsWith(safeProjectDir)) {
            finalFilePath = candidatePath;
        }
        else if (dbDoc.filePath && fs.existsSync(dbDoc.filePath)) {
            const resolved = path.resolve(dbDoc.filePath);
            if (resolved.startsWith(safeProjectDir) || resolved.startsWith(UPLOADS_BASE_DIR)) {
                finalFilePath = resolved;
            }
        }
        if (!finalFilePath || !fs.existsSync(finalFilePath)) {
            throw new errors_1.NotFoundError('Document file content not found on server');
        }
        const stream = fs.createReadStream(finalFilePath);
        reply.type('application/pdf');
        reply.header('Content-Disposition', `inline; filename="${encodeURIComponent(dbDoc.filename)}"`);
        reply.header('Cache-Control', 'private, max-age=3600');
        return reply.send(stream);
    });
}
