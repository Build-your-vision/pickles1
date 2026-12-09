const mongoose = require('mongoose');

const cartItemSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  // Together with `product`, `unit` is the uniqueness key of a cart line.
  unit: { type: String, required: true, enum: ['100g', '250g', '500g', '1kg'] },
  quantity: { type: Number, required: true, min: 1, max: 100 },
});

const cartSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    items: [cartItemSchema],
  },
  { timestamps: true }
);

module.exports = mongoose.model('Cart', cartSchema);
