const rateLimit = require('express-rate-limit');

const limiter = (windowMs, limit, message, extra = {}) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message },
    ...extra,
  });

const MIN = 60 * 1000;

// Removes MongoDB operator keys ("$ne", "$gt", "a.b") from user input to stop NoSQL injection.
function stripOperators(value, depth = 0) {
  if (depth > 10) return undefined;
  if (Array.isArray(value)) return value.map((v) => stripOperators(v, depth + 1));
  if (value && typeof value === 'object' && !(value instanceof Date) && !Buffer.isBuffer(value)) {
    const clean = {};
    for (const [key, val] of Object.entries(value)) {
      if (key.startsWith('$') || key.includes('.')) continue;
      clean[key] = stripOperators(val, depth + 1);
    }
    return clean;
  }
  return value;
}

const sanitizeInputs = (req, res, next) => {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) req.body = stripOperators(req.body);
  if (req.query) {
    const cleanQuery = stripOperators(req.query);
    for (const k of Object.keys(req.query)) delete req.query[k];
    Object.assign(req.query, cleanQuery);
  }
  next();
};

module.exports = {
  // Applied to every /api request, per client IP.
  globalLimiter: limiter(15 * MIN, 1500, 'Too many requests. Please slow down.'),
  // Login: only failed attempts count, so normal use is never blocked.
  authLimiter: limiter(15 * MIN, 20, 'Too many attempts. Please try again later.', { skipSuccessfulRequests: true }),
  adminLoginLimiter: limiter(15 * MIN, 10, 'Too many attempts. Please try again later.', { skipSuccessfulRequests: true }),
  registerLimiter: limiter(60 * MIN, 10, 'Too many sign-ups from this address. Please try again later.'),
  // Anything that sends an e-mail or OTP.
  passwordResetLimiter: limiter(60 * MIN, 8, 'Too many requests. Please try again later.'),
  otpLimiter: limiter(15 * MIN, 15, 'Too many attempts. Please try again later.'),
  // Creating orders / payments.
  orderLimiter: limiter(60 * MIN, 40, 'Too many order attempts. Please try again later.'),
  guestOrderLimiter: limiter(60 * MIN, 20, 'Too many orders from this address. Please try again later.'),
  paymentVerifyLimiter: limiter(15 * MIN, 60, 'Too many requests. Please try again later.'),
  sanitizeInputs,
  stripOperators,
};
