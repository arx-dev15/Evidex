"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.config = void 0;
exports.loadConfig = loadConfig;
const dotenv_1 = __importDefault(require("dotenv"));
const path_1 = __importDefault(require("path"));
// Load .env from root or local
dotenv_1.default.config({ path: path_1.default.resolve(process.cwd(), '.env') });
dotenv_1.default.config({ path: path_1.default.resolve(process.cwd(), '../../.env') });
function loadConfig() {
    const env = process.env.NODE_ENV || 'development';
    const port = parseInt(process.env.PORT || process.env.API_PORT || '4000', 10);
    const databaseUrl = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/groundguard';
    const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    const aiServiceUrl = process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000';
    const mlServiceUrl = process.env.ML_SERVICE_URL || 'http://127.0.0.1:8001';
    const jwtSecret = process.env.JWT_SECRET || 'dev_jwt_secret_groundguard_phase2_change_me_in_prod';
    const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '24h';
    if (env === 'production' && (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'dev_jwt_secret_groundguard_phase2_change_me_in_prod')) {
        throw new Error('FATAL: JWT_SECRET environment variable is required in production.');
    }
    return {
        env,
        port,
        databaseUrl,
        redisUrl,
        aiServiceUrl,
        mlServiceUrl,
        jwtSecret,
        jwtExpiresIn,
    };
}
exports.config = loadConfig();
