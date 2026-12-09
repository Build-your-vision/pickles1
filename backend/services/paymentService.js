const crypto = require('crypto');
const Order = require('../models/Order');
const razorpay = require('./razorpay');
const { reserveStock, releaseStock } = require('./inventory');
const { refundOrder, toLine } = require('./orderService');
const ApiError = require('../utils/ApiError');
const { safeEqual } = require('../utils/password');

const PENDING_TTL_MS = 30 * 60 * 1000;

// Checks the signature Razorpay hands the browser after a payment.
function verifySignature(razorpayOrderId, paymentId, signature) {
  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${razorpayOrderId}|${paymentId}`)
    .digest('hex');
  return safeEqual(expected, String(signature || ''));
}

// Proves that `paymentId` really paid `order` (right order, right amount, captured), then marks it paid.
// Safe to call twice and from several places at once (browser, webhook, reconciliation job).
async function confirmPayment(order, paymentId, knownPayment) {
  if (order.paymentStatus === 'Paid') {
    if (order.paymentId === paymentId) return { order, already: true };
    // A different payment for an order that is already paid: give that money straight back.
    await razorpay.refundPayment(paymentId, { notes: { reason: 'Duplicate payment', order: String(order._id) } }).catch(() => {});
    throw new ApiError(409, 'This order is already paid. The extra payment will be refunded.');
  }

  let payment = knownPayment;
  if (!payment) {
    try {
      payment = await razorpay.fetchPayment(paymentId);
    } catch (err) {
      console.error('[payment] could not fetch payment', paymentId, err?.error?.description || err.message);
      throw new ApiError(502, 'Could not verify the payment right now. If money was deducted it will be confirmed automatically.');
    }
  }
  const expectedPaise = Math.round(order.totalAmount * 100);
  if (!payment || payment.id !== paymentId || payment.order_id !== order.orderId) {
    throw new ApiError(400, 'Payment does not belong to this order');
  }
  if (Number(payment.amount) !== expectedPaise || payment.currency !== 'INR') {
    throw new ApiError(400, 'Payment amount does not match the order total');
  }

  let status = payment.status;
  if (status === 'authorized') {
    try {
      await razorpay.capturePayment(paymentId, expectedPaise, 'INR');
      status = 'captured';
    } catch (err) {
      throw new ApiError(402, 'Payment has not been completed yet');
    }
  }
  if (status !== 'captured') throw new ApiError(402, 'Payment has not been completed yet');

  // The order may have expired (and given its stock back) before the money arrived: take the stock again.
  const wasCancelled = order.status === 'cancelled';
  let reservedAgain = false;
  if (wasCancelled && !order.stockReserved) {
    try {
      await reserveStock(order.items.map(toLine));
      reservedAgain = true;
    } catch (err) {
      await Order.updateOne({ _id: order._id }, { paymentId, paymentStatus: 'Paid' }).catch(() => {});
      const paidOrder = await Order.findById(order._id);
      await refundOrder(paidOrder, 'Out of stock after payment window expired');
      throw new ApiError(409, 'Sorry, an item went out of stock. Your payment has been refunded.');
    }
  }

  let updated;
  try {
    updated = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: { $in: ['Pending', 'failed'] }, status: order.status },
      {
        $set: { paymentStatus: 'Paid', status: 'confirmed', paymentId, paidAt: new Date(), stockReserved: true },
        $unset: { expiresAt: 1, cancelledAt: 1 },
      },
      { returnDocument: 'after' }
    );
  } catch (err) {
    if (reservedAgain) await releaseStock(order.items.map(toLine)).catch(() => {});
    if (err && err.code === 11000) throw new ApiError(409, 'This payment has already been used');
    throw err;
  }

  if (!updated) {
    if (reservedAgain) await releaseStock(order.items.map(toLine)).catch(() => {});
    const current = await Order.findById(order._id);
    if (current && current.paymentStatus === 'Paid' && current.paymentId === paymentId) {
      return { order: current, already: true };
    }
    // Money was captured but the order was cancelled in the meantime: refund it.
    await razorpay.refundPayment(paymentId, { notes: { reason: 'Order no longer payable', order: String(order._id) } })
      .catch((e) => console.error('[payment] refund of unpayable order failed', String(order._id), e?.error?.description || e.message));
    throw new ApiError(409, 'This order can no longer be paid. Your payment will be refunded.');
  }
  return { order: updated, already: false };
}

// Gives an unpaid, abandoned online order's stock back and cancels it.
async function expireOrder(order) {
  const before = await Order.findOneAndUpdate(
    { _id: order._id, paymentStatus: 'Pending', status: 'pending' },
    { status: 'cancelled', paymentStatus: 'failed', cancelledAt: new Date(), stockReserved: false },
    { returnDocument: 'before' }
  );
  if (before && before.stockReserved) await releaseStock(before.items.map(toLine));
}

module.exports = { PENDING_TTL_MS, verifySignature, confirmPayment, expireOrder };
