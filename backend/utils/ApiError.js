// An error whose message is safe to show to the client.
class ApiError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.expose = true;
    if (extra) Object.assign(this, extra);
  }
}

module.exports = ApiError;
