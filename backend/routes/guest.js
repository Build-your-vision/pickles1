// Guest checkout: order without an account. Same protections as logged-in checkout:
// prices from the database, stock reserved, payment confirmed with Razorpay, one payment per order.
const express = require('express');
const { z } = require('zod');
const router = express.Router();
const Order = require('../models/Order');
const ApiError = require('../utils/ApiError');
const razorpay = require('../services/razorpay');
const { parse, asyncHandler } = require('../middleware/validate');
const { guestOrderLimiter, paymentVerifyLimiter } = require('../middleware/security');
const { priceOrder, orderRequestSchema, assertOpenUnitsAllowed } = require('../services/pricing');
const { reserveStock, releaseStock } = require('../services/inventory');
const { toLine } = require('../services/orderService');
const { verifySignature, confirmPayment, PENDING_TTL_MS } = require('../services/paymentService');
const { queueOrderEmails } = require('../services/notifications');

const MAX_UNPAID_PER_EMAIL = 3;

const customerSchema = z.object({
  name: z.string().trim().min(2, 'Please enter your name').max(100),
  email: z.string().trim().toLowerCase().email('Please enter a valid email address').max(150),
  phone: z.preprocess((v) => {
    const p = String(v ?? '').replace(/[\s-]/g, '');
    return /^(\+91|91)\d{10}$/.test(p) ? p.slice(-10) : p;
  }, z.string().regex(/^[6-9]\d{9}$/, 'Please enter a valid 10-digit mobile number')),
});

const guestOrderSchema = orderRequestSchema.extend({ customer: customerSchema });

const verifySchema = z.object({
  razorpay_order_id: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/, 'Invalid payment details'),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{6,40}$/, 'Invalid payment details'),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid payment details'),
});

const keyOf = (lines) => lines.map((l) => `${l.product}:${l.unit}:${l.quantity}`).sort().join('|');

router.post('/create-order', guestOrderLimiter, asyncHandler(async (req, res) => {
  const data = parse(guestOrderSchema, req.body);
  const priced = await priceOrder(data.items, data.address.state);
  const email = data.customer.email;

  const unpaid = await Order.find({
    'guest.email': email, user: { $exists: false }, paymentMethod: 'Online', paymentStatus: 'Pending',
    status: 'pending', expiresAt: { $gt: new Date() },
  });
  const same = unpaid.find((o) => o.totalAmount === priced.totalAmount && keyOf(o.items.map(toLine)) === keyOf(priced.lines));
  const respond = (o) => res.json({
    orderId: o.orderId, amount: Math.round(o.totalAmount * 100), currency: 'INR', keyId: process.env.RAZORPAY_KEY_ID,
    itemsTotal: priced.subtotal, shippingFee: o.shippingFee, total: o.totalAmount,
  });
  if (same) {
    same.guest = data.customer; same.address = data.address;
    await same.save();
    return respond(same);
  }
  if (unpaid.length >= MAX_UNPAID_PER_EMAIL) throw new ApiError(429, 'You have unfinished payments. Please complete them or wait a few minutes.');

  await assertOpenUnitsAllowed({ 'guest.email': email }, priced.lines.reduce((n, l) => n + l.quantity, 0));
  await reserveStock(priced.lines);

  const order = new Order({
    guest: data.customer, items: priced.lines, address: data.address, shippingFee: priced.shippingFee,
    totalAmount: priced.totalAmount, status: 'pending', paymentMethod: 'Online', paymentStatus: 'Pending',
    stockReserved: true, expiresAt: new Date(Date.now() + PENDING_TTL_MS),
  });
  try {
    const rzp = await razorpay.createOrder({
      amount: priced.totalPaise, currency: 'INR', receipt: String(order._id), payment_capture: 1, notes: { order: String(order._id) },
    });
    order.orderId = rzp.id;
    await order.save();
  } catch (err) {
    await releaseStock(priced.lines).catch(() => {});
    console.error('[guest] create order failed:', err?.error?.description || err.message);
    throw new ApiError(502, 'The payment service is unavailable. Please try again in a moment.');
  }
  respond(order);
}));

router.post('/verify-payment', paymentVerifyLimiter, asyncHandler(async (req, res) => {
  const body = parse(verifySchema, req.body);
  const order = await Order.findOne({ orderId: body.razorpay_order_id, paymentMethod: 'Online', user: { $exists: false }, 'guest.email': { $exists: true } });
  if (!order) throw new ApiError(404, 'Order not found');
  if (!verifySignature(body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
    throw new ApiError(400, 'Invalid payment signature');
  }
  const { order: paid, already } = await confirmPayment(order, body.razorpay_payment_id);
  if (!already) queueOrderEmails(paid._id);
  res.status(201).json({ success: true, order: { _id: paid._id, totalAmount: paid.totalAmount, shippingFee: paid.shippingFee } });
}));

module.exports = router;
