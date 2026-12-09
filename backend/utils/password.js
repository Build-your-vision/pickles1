const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { z } = require('zod');

const BCRYPT_COST = 12;

// bcrypt only uses the first 72 bytes, so longer passwords are rejected rather than silently truncated.
const passwordSchema = z
  .string('Password is required')
  .min(8, 'Password must be at least 8 characters')
  .max(72, 'Password must be at most 72 characters')
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a number');

const hashPassword = (plain) => bcrypt.hash(plain, BCRYPT_COST);

// Compared against when the account does not exist, so response time does not reveal whether an email is registered.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST);

const sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

// Constant-time comparison of two strings.
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

module.exports = { passwordSchema, hashPassword, DUMMY_HASH, sha256, safeEqual, BCRYPT_COST };
