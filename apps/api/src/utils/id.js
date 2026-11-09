"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateId = generateId;
const uuid_1 = require("uuid");
/**
 * Generates a standardized prefixed UUID string.
 * Example: generateId('usr') -> 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890'
 */
function generateId(prefix) {
    return `${prefix}_${(0, uuid_1.v4)()}`;
}
