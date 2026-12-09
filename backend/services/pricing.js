const { z } = require('zod');
const Product = require('../models/Product');
const ApiError = require('../utils/ApiError');
const { calculateShippingFee } = require('../utils/shipping');

const VALID_UNITS = Product.VALID_UNITS;
const MAX_LINES = 40;
const MAX_QTY = 50;
const MAX_UNITS_PER_ORDER = 100;
const MAX_ORDER_RUPEES = 200000;

const objectIdLike = z.preprocess(
  (v) => (v && typeof v === 'object' && v._id ? String(v._id) : v),
  z.string().regex(/^[a-fA-F0-9]{24}$/, 'Invalid product')
);

const itemSchema = z.object({
  product: objectIdLike,
  unit: z.enum(VALID_UNITS),
  quantity: z.number().int().min(1).max(MAX_QTY),
});

const addressSchema = z.object({
  street: z.string().trim().min(3).max(200),
  city: z.string().trim().min(2).max(100),
  state: z.string().trim().min(2).max(100),
  pincode: z.preprocess((v) => (v == null ? v : String(v).trim()), z.string().regex(/^[0-9]{6}$/, 'Pincode must be 6 digits')),
});

const deliveryDateSchema = z
  .preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.date().optional())
  .refine((d) => {
    if (!d) return true;
    const now = Date.now();
    return d.getTime() >= now - 36 * 3600 * 1000 && d.getTime() <= now + 90 * 24 * 3600 * 1000;
  }, 'Delivery date is out of range');

const orderRequestSchema = z.object({
  items: z.array(itemSchema).min(1, 'Your cart is empty').max(MAX_LINES),
  address: addressSchema,
  deliveryDate: deliveryDateSchema,
  deliveryTime: z.preprocess((v) => (v == null ? undefined : String(v)), z.string().trim().max(60).optional()),
});

// Prices an order entirely from the database. Nothing the browser sends about money is trusted.
async function priceOrder(items, state) {
  const merged = new Map();
  for (const it of items) {
    const key = `${it.product}:${it.unit}`;
    const existing = merged.get(key);
    if (existing) existing.quantity += it.quantity;
    else merged.set(key, { product: it.product, unit: it.unit, quantity: it.quantity });
  }
  const lines = [...merged.values()];
  if (lines.reduce((n, l) => n + l.quantity, 0) > MAX_UNITS_PER_ORDER) {
    throw new ApiError(400, `An order can have at most ${MAX_UNITS_PER_ORDER} items. Please contact us for bulk orders.`);
  }
  if (lines.some((l) => l.quantity > MAX_QTY)) {
    throw new ApiError(400, `You can order at most ${MAX_QTY} of one item`);
  }

  const products = await Product.find({ _id: { $in: [...new Set(lines.map((l) => l.product))] } }).lean();
  const byId = new Map(products.map((p) => [String(p._id), p]));

  const priced = lines.map((l) => {
    const p = byId.get(String(l.product));
    if (!p || p.isAvailable === false) throw new ApiError(400, 'One or more items are no longer available');
    const variant = (p.variants || []).find((v) => v.unit === l.unit);
    if (!variant || !(variant.price > 0)) throw new ApiError(400, `${p.name} is not available in ${l.unit}`);
    if (variant.stock < l.quantity) {
      throw new ApiError(409, `Only ${variant.stock} left of ${p.name} (${l.unit})`, { code: 'OUT_OF_STOCK' });
    }
    return { product: p._id, name: p.name, unit: l.unit, quantity: l.quantity, price: variant.price };
  });

  const subtotalPaise = priced.reduce((sum, l) => sum + Math.round(l.price * 100) * l.quantity, 0);
  const subtotal = subtotalPaise / 100;
  const shippingFee = calculateShippingFee(subtotal, state);
  const totalPaise = subtotalPaise + shippingFee * 100;
  if (totalPaise / 100 > MAX_ORDER_RUPEES) {
    throw new ApiError(400, 'Order value is too high. Please contact us to place a bulk order.');
  }
  return { lines: priced, subtotal, shippingFee, totalAmount: totalPaise / 100, totalPaise };
}

// Units a customer may have tied up in orders that are not yet confirmed or fulfilled.
const MAX_OPEN_UNITS = 150;
async function assertOpenUnitsAllowed(userId, newUnits) {
  const Order = require('../models/Order');
  const open = await Order.aggregate([
    { $match: { user: userId, status: 'pending', stockReserved: true } },
    { $unwind: '$items' },
    { $group: { _id: null, units: { $sum: '$items.quantity' } } },
  ]);
  if (((open[0] && open[0].units) || 0) + newUnits > MAX_OPEN_UNITS) {
    throw new ApiError(429, 'You have too many items in orders waiting for payment or confirmation.');
  }
}

module.exports = { priceOrder, orderRequestSchema, addressSchema, MAX_QTY, assertOpenUnitsAllowed };
