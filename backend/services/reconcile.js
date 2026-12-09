const Order = require('../models/Order');
const razorpay = require('./razorpay');
const { confirmPayment, expireOrder } = require('./paymentService');

const MIN_AGE_MS = 2 * 60 * 1000;
const BATCH = 50;

// Safety net for payments the browser never reported (tab closed, network drop):
// asks Razorpay what happened to every unpaid online order, confirms the paid ones and expires the abandoned ones.
async function reconcilePendingPayments(now = new Date()) {
  const orders = await Order.find({
    paymentMethod: 'Online',
    paymentStatus: 'Pending',
    status: 'pending',
    orderId: { $type: 'string' },
    createdAt: { $lt: new Date(now.getTime() - MIN_AGE_MS) },
  })
    .sort({ createdAt: 1 })
    .limit(BATCH);

  let confirmed = 0;
  let expired = 0;
  for (const order of orders) {
    try {
      const list = await razorpay.fetchOrderPayments(order.orderId);
      const paid = (list.items || []).find((p) => p.status === 'captured' || p.status === 'authorized');
      if (paid) {
        await confirmPayment(order, paid.id, paid);
        confirmed += 1;
      } else if (order.expiresAt && order.expiresAt < now) {
        await expireOrder(order);
        expired += 1;
      }
    } catch (err) {
      console.error('[reconcile] order', String(order._id), err?.error?.description || err.message);
    }
  }
  return { checked: orders.length, confirmed, expired };
}

function startReconciler(intervalMs = 5 * 60 * 1000) {
  const timer = setInterval(() => {
    reconcilePendingPayments().catch((err) => console.error('[reconcile] run failed:', err.message));
  }, intervalMs);
  timer.unref();
  return timer;
}

module.exports = { reconcilePendingPayments, startReconciler };
