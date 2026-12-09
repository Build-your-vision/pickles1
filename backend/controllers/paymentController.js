const crypto = require('crypto');
const { z } = require('zod');
const Order = require('../models/Order');
const ApiError = require('../utils/ApiError');
const razorpay = require('../services/razorpay');
const { parse, asyncHandler } = require('../middleware/validate');
const { safeEqual } = require('../utils/password');
const { priceOrder, orderRequestSchema, assertOpenUnitsAllowed } = require('../services/pricing');
const { reserveStock, releaseStock } = require('../services/inventory');
const { toLine } = require('../services/orderService');
const { verifySignature, confirmPayment, PENDING_TTL_MS } = require('../services/paymentService');
const { queueOrderEmails } = require('../services/notifications');

const MAX_UNPAID_ONLINE_ORDERS = 5;

const verifySchema = z.object({
  razorpay_order_id: z.string().regex(/^order_[A-Za-z0-9]{6,40}$/, 'Invalid payment details'),
  razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{6,40}$/, 'Invalid payment details'),
  razorpay_signature: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid payment details'),
});

const itemsKey = (lines) =>
  lines
    .map((l) => `${l.product}:${l.unit}:${l.quantity}`)
    .sort()
    .join('|');

// Step 1 of checkout. The amount is calculated here from database prices; the browser only says WHAT it wants to buy.
exports.createOrder = asyncHandler(async (req, res) => {
  const data = parse(orderRequestSchema, req.body);
  const priced = await priceOrder(data.items, data.address.state);

  const unpaid = await Order.find({
    user: req.user._id,
    paymentMethod: 'Online',
    paymentStatus: 'Pending',
    status: 'pending',
    expiresAt: { $gt: new Date() },
  });

  // Same cart, same total: reuse the open payment instead of locking stock twice.
  const key = itemsKey(priced.lines);
  const same = unpaid.find((o) => o.totalAmount === priced.totalAmount && itemsKey(o.items.map(toLine)) === key);
  if (same) {
    same.address = data.address;
    same.deliveryDate = data.deliveryDate;
    same.deliveryTime = data.deliveryTime;
    await same.save();
    return res.json({
      orderId: same.orderId,
      amount: Math.round(same.totalAmount * 100),
      currency: 'INR',
      keyId: process.env.RAZORPAY_KEY_ID,
      order: { _id: same._id },
    });
  }

  if (unpaid.length >= MAX_UNPAID_ONLINE_ORDERS) {
    throw new ApiError(429, 'You have several unfinished payments. Please complete them or wait a few minutes.');
  }

  await assertOpenUnitsAllowed({ user: req.user._id }, priced.lines.reduce((n, l) => n + l.quantity, 0));
  await reserveStock(priced.lines);

  const order = new Order({
    user: req.user._id,
    items: priced.lines,
    address: data.address,
    deliveryDate: data.deliveryDate,
    deliveryTime: data.deliveryTime,
    shippingFee: priced.shippingFee,
    totalAmount: priced.totalAmount,
    status: 'pending',
    paymentMethod: 'Online',
    paymentStatus: 'Pending',
    stockReserved: true,
    expiresAt: new Date(Date.now() + PENDING_TTL_MS),
  });

  try {
    const rzp = await razorpay.createOrder({
      amount: priced.totalPaise,
      currency: 'INR',
      receipt: String(order._id),
      payment_capture: 1,
      notes: { order: String(order._id) },
    });
    order.orderId = rzp.id;
    await order.save();
  } catch (err) {
    await releaseStock(priced.lines).catch(() => {});
    console.error('[payment] create order failed:', err?.error?.description || err.message);
    throw new ApiError(502, 'The payment service is unavailable. Please try again in a moment.');
  }

  res.json({
    orderId: order.orderId,
    amount: priced.totalPaise,
    currency: 'INR',
    keyId: process.env.RAZORPAY_KEY_ID,
    order: { _id: order._id },
  });
});

// Step 2: after the customer pays. Checks the signature, then asks Razorpay to confirm amount and status.
exports.verifyPayment = asyncHandler(async (req, res) => {
  const body = parse(verifySchema, req.body);
  const order = await Order.findOne({ orderId: body.razorpay_order_id, user: req.user._id, paymentMethod: 'Online' });
  if (!order) throw new ApiError(404, 'Order not found');
  if (!verifySignature(body.razorpay_order_id, body.razorpay_payment_id, body.razorpay_signature)) {
    throw new ApiError(400, 'Invalid payment signature');
  }
  const { order: paid, already } = await confirmPayment(order, body.razorpay_payment_id);
  if (!already) queueOrderEmails(paid._id);
  res.json({ success: true, order: paid });
});

// Razorpay -> server notification (signed). Confirms orders even if the customer closed the browser.
exports.webhook = async (req, res) => {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: 'Webhook is not configured' });

  const signature = req.headers['x-razorpay-signature'];
  const raw = req.body;
  if (!Buffer.isBuffer(raw) || typeof signature !== 'string') return res.status(400).json({ error: 'Invalid request' });

  const expected = crypto.createHmac('sha256', secret).update(raw).digest('hex');
  if (!safeEqual(expected, signature)) return res.status(400).json({ error: 'Invalid signature' });

  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch (err) {
    return res.status(400).json({ error: 'Invalid payload' });
  }

  try {
    const entity = event && event.payload && event.payload.payment && event.payload.payment.entity;
    if (['payment.captured', 'order.paid'].includes(event.event) && entity && entity.id && entity.order_id) {
      const order = await Order.findOne({ orderId: entity.order_id, paymentMethod: 'Online' });
      if (order) {
        const { order: paid, already } = await confirmPayment(order, entity.id, entity);
        if (!already) queueOrderEmails(paid._id);
      }
    }
    res.json({ received: true });
  } catch (err) {
    if (err instanceof ApiError) {
      console.error('[webhook] ignored:', err.message);
      return res.json({ received: true });
    }
    console.error('[webhook] error:', err.message);
    res.status(500).json({ error: 'Try again' });
  }
};
