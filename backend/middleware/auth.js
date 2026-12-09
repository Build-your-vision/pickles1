const jwt = require('jsonwebtoken');
const User = require('../models/User');

const USER_TOKEN_TTL = '24h';
const ADMIN_TOKEN_TTL = '8h';

// Signs a login token. `tv` lets us invalidate all older tokens by bumping user.tokenVersion.
function signToken(user, { admin = false } = {}) {
  return jwt.sign(
    { userId: String(user._id), tv: user.tokenVersion || 0 },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: admin || user.role === 'admin' ? ADMIN_TOKEN_TTL : USER_TOKEN_TTL }
  );
}

const SAFE_USER_FIELDS = '-password -resetPasswordToken -resetPasswordExpires -otp -otpExpires -otpType -otpAttempts';

const authenticateToken = async (req, res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header || !/^Bearer\s+\S+$/i.test(header)) {
      return res.status(401).json({ error: 'Access denied. No token provided.' });
    }
    const token = header.split(/\s+/)[1];

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    } catch (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({ error: 'Token expired. Please login again.' });
      }
      return res.status(401).json({ error: 'Invalid token.' });
    }

    if (!decoded || typeof decoded.userId !== 'string' || !/^[a-f0-9]{24}$/i.test(decoded.userId)) {
      return res.status(401).json({ error: 'Invalid token.' });
    }

    const user = await User.findById(decoded.userId).select(SAFE_USER_FIELDS);
    if (!user) return res.status(401).json({ error: 'Invalid token.' });
    if (user.isActive === false) return res.status(403).json({ error: 'This account has been disabled.' });
    if ((decoded.tv || 0) !== (user.tokenVersion || 0)) {
      return res.status(401).json({ error: 'Session expired. Please login again.' });
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

const isAdmin = (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Access denied. Admin privileges required.' });
  }
  next();
};

const authorizeRoles = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ error: 'You do not have permission to perform this action' });
  }
  next();
};

// New accounts must confirm their e-mail before they can place orders.
const requireVerifiedEmail = (req, res, next) => {
  if (req.user && req.user.emailVerified === false) {
    return res.status(403).json({ error: 'Please verify your email address to place an order. We have sent you a link.', code: 'EMAIL_NOT_VERIFIED' });
  }
  next();
};

module.exports = { requireVerifiedEmail, signToken, authenticateToken, isAdmin, authorizeRoles, USER_TOKEN_TTL, ADMIN_TOKEN_TTL };
