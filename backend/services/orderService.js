const Order = require('../models/Order');
const razorpay = require('./razorpay');
const { releaseStock } = require('./inventory');

const toLine = (item) => ({ product: item.product, name: item.name, unit: item.unit, quantity: item.quantity });

// Full refund of a paid online order. If Razorpay refuses, the order is flagged "Refund Pending" for the admin.
async function refundOrder(order, reason) {
  if (order.paymentMethod !== 'Online' || order.paymentStatus !== 'Paid' || !order.paymentId) return order;
  try {
    const refund = await razorpay.refundPayment(order.paymentId, { notes: { reason, order: String(order._id) } });
    return Order.findByIdAndUpdate(order._id, { paymentStatus: 'Refunded', refundId: refund.id }, { returnDocument: 'after' });
  } catch (err) {
    console.error('[orders] refund failed for order', String(order._id), err?.error?.description || err.message);
    return Order.findByIdAndUpdate(order._id, { paymentStatus: 'Refund Pending' }, { returnDocument: 'after' });
  }
}

// Cancels an order exactly once: marks it cancelled, puts reserved stock back and refunds a paid online order.
// `filter` must pin the order and the statuses it may be cancelled from.
async function cancelAndRestore(filter, reason) {
  const before = await Order.findOneAndUpdate(filter, { status: 'cancelled', cancelledAt: new Date() }, { returnDocument: 'before' });
  if (!before) return null;
  if (before.stockReserved) {
    await releaseStock(before.items.map(toLine));
    await Order.updateOne({ _id: before._id }, { stockReserved: false });
  }
  let order = await Order.findById(before._id);
  if (before.paymentMethod === 'Online' && before.paymentStatus === 'Paid') {
    order = await refundOrder(order, reason);
  }
  return order;
}

const STATUS_TRANSITIONS = {
  pending: ['confirmed', 'out_for_delivery', 'delivered', 'cancelled'],
  confirmed: ['out_for_delivery', 'delivered', 'cancelled'],
  out_for_delivery: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

module.exports = { toLine, refundOrder, cancelAndRestore, STATUS_TRANSITIONS };
