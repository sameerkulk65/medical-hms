// Error with an HTTP status that is safe to show to API clients.
class HttpError extends Error {
    constructor(status, message, options = {}) {
        super(message);
        this.name = 'HttpError';
        this.status = status;
        this.code = options.code;
        this.details = options.details;
    }
}

module.exports = { HttpError };
