require('dotenv').config();

const isProd = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';

const REQUIRED = [
  'MONGODB_URI',
  'JWT_SECRET',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'FRONTEND_URL',
];

// Fails fast at startup so the app never runs half-configured.
function validateEnv() {
  const missing = REQUIRED.filter((k) => !process.env[k]);
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  if (process.env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters');
  }
  if (process.env.JWT_REFRESH_SECRET && process.env.JWT_REFRESH_SECRET === process.env.JWT_SECRET) {
    throw new Error('JWT_REFRESH_SECRET must differ from JWT_SECRET');
  }
  if (isProd && process.env.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
    console.warn('[config] WARNING: Razorpay is running with TEST keys in production. Real payments are NOT possible.');
  }
  if (isProd && !process.env.RAZORPAY_WEBHOOK_SECRET) {
    console.warn('[config] WARNING: RAZORPAY_WEBHOOK_SECRET is not set. Payment webhook is disabled; reconciliation job still protects orders.');
  }
}

function allowedOrigins() {
  if (process.env.ALLOWED_ORIGINS) {
    return process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  }
  const list = [];
  if (process.env.FRONTEND_URL) list.push(process.env.FRONTEND_URL);
  if (!isProd) list.push('http://localhost:3000', 'http://localhost:5173', 'http://localhost:5174');
  return list;
}

module.exports = { isProd, isTest, validateEnv, allowedOrigins };
