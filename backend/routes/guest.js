// Guest checkout: lets customers place an order without an account.
//
// Everything that matters (prices, shipping, total) is recomputed here from
// the database — the client only says WHICH products/weights/quantities it
// wants, never what they cost. Payment is verified with Razorpay's signature
// and the paid amount is compared with the recomputed total before any order
// is saved.
const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Razorpay = require('razorpay');
const Product = require('../models/Product');
const Order = require('../models/Order');
const { calculateShippingFee, calculateItemsTotal } = require('../utils/shipping');
const { sendOrderConfirmationToUser, sendOrderNotificationToAdmin } = require('../utils/emailService');

const router = express.Router();

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET
});

class ValidationError extends Error {}

// ---- tiny in-memory per-IP rate limit (these endpoints are unauthenticated) ----
const WINDOW_MS = 10 * 60 * 1000;
const MAX_REQUESTS = 30;
const hits = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [ip, times] of hits) {
    const fresh = times.filter((t) => now - t < WINDOW_MS);
    if (fresh.length === 0) hits.delete(ip);
    else hits.set(ip, fresh);
  }
}, WINDOW_MS).unref();

function rateLimit(req, res, next) {
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.ip;
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }
  recent.push(now);
  hits.set(ip, recent);
  next();
}

// ---- validation helpers ----
function cleanCustomer(raw) {
  const input = raw || {};
  const name = String(input.name || '').trim();
  const email = String(input.email || '').trim().toLowerCase();
  let phone = String(input.phone || '').replace(/[\s-]/g, '');
  if (/^(\+91|91)\d{10}$/.test(phone)) phone = phone.slice(-10);

  if (name.length < 2 || name.length > 100) {
    throw new ValidationError('Please enter your name');
  }
  if (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new ValidationError('Please enter a valid email address');
  }
  if (!/^[6-9]\d{9}$/.test(phone)) {
    throw new ValidationError('Please enter a valid 10-digit mobile number');
  }
  return { name, email, phone };
}

function cleanAddress(raw) {
  const input = raw || {};
  const street = String(input.street || '').trim();
  const city = String(input.city || '').trim();
  const state = String(input.state || '').trim();
  const pincode = String(input.pincode || '').trim();

  if (street.length < 3 || street.length > 200) {
    throw new ValidationError('Please enter your street address');
  }
  if (city.length < 2 || city.length > 100) {
    throw new ValidationError('Please enter your city');
  }
  if (state.length < 2 || state.length > 100) {
    throw new ValidationError('Please enter your state');
  }
  if (!/^\d{6}$/.test(pincode)) {
    throw new ValidationError('Please enter a valid 6-digit pincode');
  }
  return { street, city, state, pincode };
}

// Looks every line up in the database and returns trusted prices + totals.
async function priceItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ValidationError('Your cart is empty');
  }
  if (rawItems.length > 50) {
    throw new ValidationError('Too many items in the cart');
  }

  const items = [];
  for (const raw of rawItems) {
    const productId = String((raw && raw.product && raw.product._id) || (raw && raw.product) || '');
    const unit = raw && raw.unit;
    const quantity = Number(raw && raw.quantity);

    if (!mongoose.Types.ObjectId.isValid(productId)) {
      throw new ValidationError('Invalid product in cart');
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
      throw new ValidationError('Invalid quantity in cart');
    }

    const product = await Product.findById(productId);
    if (!product || product.isAvailable === false) {
      throw new ValidationError('A product in your cart is no longer available');
    }
    const variant = (product.variants || []).find((v) => v.unit === unit);
    if (!variant) {
      throw new ValidationError(`${product.name} is not available in ${unit}`);
    }

    items.push({
      product: product._id,
      name: product.name,
      unit,
      quantity,
      price: variant.price
    });
  }

  const itemsTotal = calculateItemsTotal(items);
  const shippingFee = calculateShippingFee(items);
  return { items, itemsTotal, shippingFee, total: itemsTotal + shippingFee };
}

function sendError(res, error, fallbackMessage) {
  if (error instanceof ValidationError) {
    return res.status(400).json({ error: error.message });
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({ error: fallbackMessage });
}

// Step 1: validate everything, then create a Razorpay order for the real total.
router.post('/create-order', rateLimit, async (req, res) => {
  try {
    cleanCustomer(req.body.customer);
    cleanAddress(req.body.address);
    const { itemsTotal, shippingFee, total } = await priceItems(req.body.items);

    const rzpOrder = await razorpay.orders.create({
      amount: Math.round(total * 100), // paise
      currency: 'INR',
      receipt: `guest_${Date.now()}`,
      payment_capture: 1
    });

    res.json({
      orderId: rzpOrder.id,
      amount: rzpOrder.amount,
      currency: rzpOrder.currency,
      itemsTotal,
      shippingFee,
      total
    });
  } catch (error) {
    sendError(res, error, 'Error creating order');
  }
});

// Step 2: verify the payment, then save the order.
router.post('/verify-payment', rateLimit, async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    if (
      typeof razorpay_order_id !== 'string' ||
      typeof razorpay_payment_id !== 'string' ||
      typeof razorpay_signature !== 'string'
    ) {
      return res.status(400).json({ error: 'Missing payment details' });
    }

    const expected = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');
    const expectedBuf = Buffer.from(expected);
    const receivedBuf = Buffer.from(razorpay_signature);
    if (expectedBuf.length !== receivedBuf.length || !crypto.timingSafeEqual(expectedBuf, receivedBuf)) {
      return res.status(400).json({ error: 'Invalid payment signature' });
    }

    // Idempotent: a retry of an already-saved payment returns the same order.
    const existing = await Order.findOne({
      $or: [{ paymentId: razorpay_payment_id }, { orderId: razorpay_order_id }]
    });
    if (existing) {
      return res.json({
        success: true,
        order: { _id: existing._id, totalAmount: existing.totalAmount, shippingFee: existing.shippingFee }
      });
    }

    const customer = cleanCustomer(req.body.customer);
    const address = cleanAddress(req.body.address);
    const { items, shippingFee, total } = await priceItems(req.body.items);

    // The amount actually paid must equal what these items really cost.
    const rzpOrder = await razorpay.orders.fetch(razorpay_order_id);
    if (Number(rzpOrder.amount) !== Math.round(total * 100)) {
      console.error('Guest order amount mismatch', { paid: rzpOrder.amount, expected: Math.round(total * 100) });
      return res.status(400).json({ error: 'Payment amount does not match the order total' });
    }

    const order = await new Order({
      guest: customer,
      items,
      address,
      shippingFee,
      totalAmount: total,
      paymentId: razorpay_payment_id,
      orderId: razorpay_order_id,
      paymentMethod: 'Online',
      paymentStatus: 'Paid',
      status: 'confirmed'
    }).save();

    const orderDetails = {
      orderId: order._id,
      orderDate: order.createdAt,
      items: order.items.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price })),
      totalAmount: order.totalAmount,
      userEmail: customer.email,
      userName: customer.name,
      address: `${address.street}\n${address.city}, ${address.state}\nPIN: ${address.pincode}\nPhone: ${customer.phone}`,
      paymentStatus: order.paymentStatus
    };

    // The order is already saved and paid — an email failure must not fail the request.
    try {
      await sendOrderConfirmationToUser(customer.email, orderDetails);
    } catch (emailError) {
      console.error('Guest order: customer email failed:', emailError.message);
    }
    try {
      await sendOrderNotificationToAdmin(orderDetails);
    } catch (emailError) {
      console.error('Guest order: admin email failed:', emailError.message);
    }

    res.status(201).json({
      success: true,
      order: { _id: order._id, totalAmount: order.totalAmount, shippingFee: order.shippingFee }
    });
  } catch (error) {
    sendError(res, error, 'Error verifying payment');
  }
});

module.exports = router;
