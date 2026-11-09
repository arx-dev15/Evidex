"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const app_1 = require("./app");
const env_1 = require("./config/env");
const database_1 = require("./plugins/database");
const redis_1 = require("./plugins/redis");
const migrate_1 = require("./plugins/migrate");
const app = (0, app_1.buildApp)();
async function start() {
    try {
        // Verify/initialize DB connection and run migrations
        const dbHealth = await database_1.dbManager.checkHealth();
        if (!dbHealth.ok) {
            throw new Error(`FATAL: Database connection check failed: ${dbHealth.error}`);
        }
        // Run pending canonical schema migrations
        app.log.info('Running database migrations...');
        await (0, migrate_1.runMigrations)(database_1.dbManager.getPool());
        app.log.info('Database migrations verified and up to date');
        const address = await app.listen({ port: env_1.config.port, host: '0.0.0.0' });
        app.log.info(`M3 API server listening at ${address}`);
    }
    catch (err) {
        app.log.error(err);
        process.exit(1);
    }
}
// Graceful shutdown handling
const shutdown = async () => {
    app.log.info('Shutting down server...');
    await app.close();
    await database_1.dbManager.close();
    await redis_1.redisManager.close();
    process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
if (require.main === module) {
    start();
}
