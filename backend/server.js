const mongoose = require('mongoose');
const { validateEnv } = require('./config/env');

validateEnv();

const createApp = require('./app');
const { startReconciler, reconcilePendingPayments } = require('./services/reconcile');

const app = createApp();
const PORT = process.env.PORT || 5012;

async function main() {
  mongoose.set('strictQuery', true);
  await mongoose.connect(process.env.MONGODB_URI, { maxPoolSize: 20, serverSelectionTimeoutMS: 10000 });
  console.log('Connected to MongoDB');

  // Build indexes up front so a problem (for example duplicate data under a unique index) is visible immediately.
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

  const server = app.listen(PORT, '127.0.0.1', () => console.log(`Server is running on port ${PORT}`));
  server.keepAliveTimeout = 65 * 1000;
  server.headersTimeout = 66 * 1000;

  startReconciler();
  reconcilePendingPayments().catch((err) => console.error('[reconcile] startup run failed:', err.message));

  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down`);
    server.close(async () => {
      await mongoose.connection.close().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));

main().catch((err) => {
  console.error('Fatal startup error:', err.message);
  process.exit(1);
});
