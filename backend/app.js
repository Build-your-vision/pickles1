const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const cors = require('cors');
const morgan = require('morgan');
const path = require('path');
const mongoose = require('mongoose');
const { isProd, isTest, allowedOrigins } = require('./config/env');
const { globalLimiter, sanitizeInputs } = require('./middleware/security');
const paymentController = require('./controllers/paymentController');

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1); // exactly one proxy (nginx) sits in front: needed for correct client IPs in rate limits

  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(compression());
  if (!isTest) app.use(morgan(isProd ? 'combined' : 'dev', { skip: (req) => req.path === '/api/health' }));

  const origins = allowedOrigins();
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || origins.includes(origin)),
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    })
  );

  // Razorpay webhook needs the exact raw bytes to check its signature, so it is registered before the JSON parser.
  app.post('/api/payment/webhook', express.raw({ type: 'application/json', limit: '100kb' }), paymentController.webhook);

  app.use(express.json({ limit: '100kb' }));
  app.use(sanitizeInputs);
  app.use('/api', globalLimiter);

  app.use(
    '/uploads',
    express.static(path.join(__dirname, 'uploads'), {
      maxAge: '7d',
      index: false,
      dotfiles: 'deny',
      setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff'),
    })
  );

  app.get('/api/health', (req, res) => {
    const ok = mongoose.connection.readyState === 1;
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'unavailable' });
  });

  app.use('/api/auth', require('./routes/auth'));
  app.use('/api/admin/auth', require('./routes/adminAuth'));
  app.use('/api/users', require('./routes/users'));
  app.use('/api/products', require('./routes/products'));
  app.use('/api/cart', require('./routes/cart'));
  app.use('/api/orders', require('./routes/orders'));
  app.use('/api/payment', require('./routes/payment'));
  app.use('/api/guest', require('./routes/guest'));
  app.use('/api/dashboard', require('./routes/dashboard'));

  app.use((req, res) => res.status(404).json({ error: 'Route not found' }));

  // Central error handler: never leaks stack traces or internal messages.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'Invalid JSON' });
    if (err.expose && err.status) {
      return res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' });
    if (err instanceof SyntaxError && 'body' in err) return res.status(400).json({ error: 'Invalid JSON' });
    if (err.name === 'MulterError' || /Only JPG, PNG/.test(err.message || '')) return res.status(400).json({ error: err.message });
    if (err.name === 'CastError') return res.status(400).json({ error: 'Invalid request' });
    if (err.name === 'ValidationError') return res.status(400).json({ error: 'Invalid data' });
    console.error('[error]', req.method, req.originalUrl, err.stack || err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}

module.exports = createApp;
