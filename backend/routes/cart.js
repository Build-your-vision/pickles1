const express = require('express');
const { z } = require('zod');
const router = express.Router();
const Cart = require('../models/Cart');
const Product = require('../models/Product');
const ApiError = require('../utils/ApiError');
const { authenticateToken } = require('../middleware/auth');
const { parse, asyncHandler, validateObjectIdParam } = require('../middleware/validate');

const MAX_QTY = 50;
const MAX_LINES = 40;
const unitSchema = z.enum(Product.VALID_UNITS, 'A weight/unit must be selected');
const addSchema = z.object({
  productId: z.string().regex(/^[a-fA-F0-9]{24}$/, 'Invalid product'),
  unit: unitSchema,
  quantity: z.number().int().min(1).max(MAX_QTY).default(1),
});
const updateSchema = z.object({ quantity: z.number().int().min(1).max(MAX_QTY), unit: unitSchema });

const loadCart = (userId) =>
  Cart.findOneAndUpdate({ user: userId }, { $setOnInsert: { user: userId } }, { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true });

router.use(authenticateToken);

router.get('/', asyncHandler(async (req, res) => {
  const cart = await loadCart(req.user._id);
  res.json(await cart.populate('items.product'));
}));

router.post('/items', asyncHandler(async (req, res) => {
  const { productId, unit, quantity } = parse(addSchema, req.body);
  const product = await Product.findById(productId).lean();
  if (!product) throw new ApiError(404, 'Product not found');
  if (!(product.variants || []).some((v) => v.unit === unit)) throw new ApiError(400, `This product is not available in ${unit}`);

  const cart = await loadCart(req.user._id);
  const existing = cart.items.find((i) => i.product.toString() === productId && i.unit === unit);
  if (existing) existing.quantity = Math.min(existing.quantity + quantity, MAX_QTY);
  else {
    if (cart.items.length >= MAX_LINES) throw new ApiError(400, 'Your cart is full');
    cart.items.push({ product: productId, unit, quantity });
  }
  await cart.save();
  res.json(await cart.populate('items.product'));
}));

router.patch('/items/:productId', validateObjectIdParam('productId'), asyncHandler(async (req, res) => {
  const { quantity, unit } = parse(updateSchema, req.body);
  const cart = await Cart.findOne({ user: req.user._id });
  if (!cart) throw new ApiError(404, 'Cart not found');
  const item = cart.items.find((i) => i.product.toString() === req.params.productId && i.unit === unit);
  if (!item) throw new ApiError(404, 'Item not found in cart');
  item.quantity = quantity;
  await cart.save();
  res.json(await cart.populate('items.product'));
}));

router.delete('/items/:productId', validateObjectIdParam('productId'), asyncHandler(async (req, res) => {
  const unit = String(req.query.unit || '');
  const cart = await Cart.findOne({ user: req.user._id });
  if (!cart) throw new ApiError(404, 'Cart not found');
  cart.items = cart.items.filter((i) => !(i.product.toString() === req.params.productId && i.unit === unit));
  await cart.save();
  res.json(await cart.populate('items.product'));
}));

router.delete('/', asyncHandler(async (req, res) => {
  const cart = await Cart.findOneAndUpdate({ user: req.user._id }, { $set: { items: [] } }, { returnDocument: 'after' });
  if (!cart) throw new ApiError(404, 'Cart not found');
  res.json(cart);
}));

module.exports = router;
