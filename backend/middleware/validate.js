const ApiError = require('../utils/ApiError');

const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

// Parses `data` with a zod schema; throws a 400 ApiError describing the first problems.
function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues
      .slice(0, 3)
      .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
      .join('; ');
    throw new ApiError(400, message || 'Invalid request');
  }
  return result.data;
}

// Express middleware: rejects malformed ObjectIds in route params before they reach MongoDB.
const validateObjectIdParam = (name = 'id') => (req, res, next) => {
  if (!OBJECT_ID_RE.test(String(req.params[name]))) {
    return res.status(400).json({ error: 'Invalid id' });
  }
  next();
};

// Wraps an async route handler so rejected promises reach the error middleware.
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { parse, validateObjectIdParam, asyncHandler, OBJECT_ID_RE };
