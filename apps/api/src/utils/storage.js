"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.saveUploadedFile = saveUploadedFile;
exports.deleteStoredFile = deleteStoredFile;
const promises_1 = __importDefault(require("fs/promises"));
const path_1 = __importDefault(require("path"));
const UPLOADS_BASE_DIR = path_1.default.resolve(process.cwd(), 'uploads');
async function saveUploadedFile(projectId, documentId, buffer) {
    const projectDir = path_1.default.join(UPLOADS_BASE_DIR, projectId);
    await promises_1.default.mkdir(projectDir, { recursive: true });
    const filePath = path_1.default.join(projectDir, `${documentId}.pdf`);
    await promises_1.default.writeFile(filePath, buffer);
    return filePath;
}
async function deleteStoredFile(filePath) {
    try {
        if (filePath) {
            await promises_1.default.unlink(filePath);
        }
    }
    catch (err) {
        if (err.code !== 'ENOENT') {
            console.warn(`[Storage] Failed to delete file at ${filePath}:`, err.message);
        }
    }
}
