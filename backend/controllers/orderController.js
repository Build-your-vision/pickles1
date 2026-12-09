const Order = require('../models/Order');
const ApiError = require('../utils/ApiError');
const { z } = require('zod');
const { parse, asyncHandler } = require('../middleware/validate');
const { priceOrder, orderRequestSchema, assertOpenUnitsAllowed } = require('../services/pricing');
const { reserveStock, releaseStock } = require('../services/inventory');
const { cancelAndRestore, STATUS_TRANSITIONS } = require('../services/orderService');
const { queueOrderEmails } = require('../services/notifications');

const MAX_PAGE_SIZE = 1000;
const MAX_OPEN_COD_ORDERS = 5;

const clientOrder = (o) => ({
  _id: o._id,
  items: o.items,
  shippingFee: o.shippingFee,
  totalAmount: o.totalAmount,
  deliveryDate: o.deliveryDate,
  deliveryTime: o.deliveryTime,
  status: o.status,
  paymentMethod: o.paymentMethod,
  paymentStatus: o.paymentStatus,
});

// Cash-on-delivery order. Prices, shipping and payment status are all decided here, never by the browser.
exports.createOrder = asyncHandler(async (req, res) => {
  if (process.env.ALLOW_COD !== 'true') throw new ApiError(403, 'Cash on delivery is not available. Please pay online.');
  const data = parse(orderRequestSchema, req.body);

  const open = await Order.countDocuments({ user: req.user._id, paymentMethod: 'COD', status: 'pending' });
  if (open >= MAX_OPEN_COD_ORDERS) {
    throw new ApiError(429, 'You have several orders waiting for confirmation. Please wait for them to be processed.');
  }

  const priced = await priceOrder(data.items, data.address.state);
  await assertOpenUnitsAllowed({ user: req.user._id }, priced.lines.reduce((n, l) => n + l.quantity, 0));
  await reserveStock(priced.lines);

  let order;
  try {
    order = await Order.create({
      user: req.user._id,
      items: priced.lines,
      address: data.address,
      deliveryDate: data.deliveryDate,
      deliveryTime: data.deliveryTime,
      shippingFee: priced.shippingFee,
      totalAmount: priced.totalAmount,
      status: 'pending',
      paymentMethod: 'COD',
      paymentStatus: 'Pending',
      stockReserved: true,
    });
  } catch (err) {
    await releaseStock(priced.lines).catch(() => {});
    throw err;
  }

  queueOrderEmails(order._id);
  res.status(201).json({ success: true, message: 'Order created successfully', order: clientOrder(order) });
});

exports.getUserOrders = asyncHandler(async (req, res) => {
  const orders = await Order.find({ user: req.user._id })
    .populate('items.product')
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  res.json(orders);
});

// Customers can only read their own orders; admins can read any.
exports.getOrder = asyncHandler(async (req, res) => {
  const filter = req.user.role === 'admin' ? { _id: req.params.id } : { _id: req.params.id, user: req.user._id };
  const order = await Order.findOne(filter).populate('items.product').populate('user', 'name email phone').lean();
  if (!order) throw new ApiError(404, 'Order not found');
  res.json({ order });
});

exports.getAllOrders = asyncHandler(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 500, MAX_PAGE_SIZE);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const [orders, total] = await Promise.all([
    Order.find()
      .populate('items.product')
      .populate('user', 'name email phone')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Order.estimatedDocumentCount(),
  ]);
  res.set('X-Total-Count', String(total));
  res.json(orders);
});

// Admin only (see routes). Only sensible forward moves are allowed; an unpaid online order cannot be fulfilled.
exports.updateOrderStatus = asyncHandler(async (req, res) => {
  const { status } = parse(
    z.object({ status: z.enum(['pending', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled']) }),
    req.body
  );
  const order = await Order.findById(req.params.id);
  if (!order) throw new ApiError(404, 'Order not found');
  if (!(STATUS_TRANSITIONS[order.status] || []).includes(status)) {
    throw new ApiError(409, `An order that is "${order.status}" cannot be changed to "${status}"`);
  }

  let result;
  if (status === 'cancelled') {
    result = await cancelAndRestore({ _id: order._id, status: order.status }, 'Cancelled by admin');
  } else {
    const awaitingPayment = order.orderId && order.paymentMethod === 'Online' && order.paymentStatus !== 'Paid';
    if (awaitingPayment) throw new ApiError(409, 'This online order has not been paid yet');
    const set = { status };
    if (status === 'delivered' && !order.paymentId) {
      set.paymentStatus = 'Paid'; // cash collected on delivery
      set.paidAt = new Date();
    }
    result = await Order.findOneAndUpdate({ _id: order._id, status: order.status }, set, { returnDocument: 'after' });
  }
  if (!result) throw new ApiError(409, 'The order was changed by someone else. Please refresh.');

  const full = await Order.findById(order._id).populate('items.product').populate('user', 'name email phone').lean();
  res.json({ order: full });
});

// Customers can cancel their own order until it is out for delivery; a paid online order is refunded automatically.
exports.cancelOrder = asyncHandler(async (req, res) => {
  const result = await cancelAndRestore(
    { _id: req.params.id, user: req.user._id, status: { $in: ['pending', 'confirmed'] } },
    'Cancelled by customer'
  );
  if (!result) {
    const exists = await Order.exists({ _id: req.params.id, user: req.user._id });
    if (!exists) throw new ApiError(404, 'Order not found');
    throw new ApiError(400, 'Order cannot be cancelled');
  }
  res.json({ message: 'Order cancelled successfully', paymentStatus: result.paymentStatus });
});
