"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PayloadTooLargeError = exports.ServiceUnavailableError = exports.BadRequestError = exports.NotFoundError = exports.AppError = void 0;
class AppError extends Error {
    code;
    statusCode;
    constructor(code, message, statusCode = 500) {
        super(message);
        this.name = 'AppError';
        this.code = code;
        this.statusCode = statusCode;
        Object.setPrototypeOf(this, new.target.prototype);
    }
}
exports.AppError = AppError;
class NotFoundError extends AppError {
    constructor(message = 'Resource not found') {
        super('NOT_FOUND', message, 404);
    }
}
exports.NotFoundError = NotFoundError;
class BadRequestError extends AppError {
    constructor(message = 'Bad request') {
        super('BAD_REQUEST', message, 400);
    }
}
exports.BadRequestError = BadRequestError;
class ServiceUnavailableError extends AppError {
    constructor(serviceName) {
        super(`${serviceName.toUpperCase()}_UNAVAILABLE`, `${serviceName} service unavailable`, 503);
    }
}
exports.ServiceUnavailableError = ServiceUnavailableError;
class PayloadTooLargeError extends AppError {
    constructor(message = 'File size exceeds maximum allowed limit of 10MB') {
        super('PAYLOAD_TOO_LARGE', message, 413);
    }
}
exports.PayloadTooLargeError = PayloadTooLargeError;
