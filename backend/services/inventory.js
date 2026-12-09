const Product = require('../models/Product');
const ApiError = require('../utils/ApiError');

// Atomically takes stock for every line, or takes nothing.
// Each decrement only succeeds while enough stock remains, so concurrent orders can never oversell.
async function reserveStock(lines) {
  const taken = [];
  try {
    for (const line of lines) {
      const result = await Product.updateOne(
        {
          _id: line.product,
          isAvailable: { $ne: false },
          variants: { $elemMatch: { unit: line.unit, stock: { $gte: line.quantity } } },
        },
        { $inc: { 'variants.$.stock': -line.quantity } }
      );
      if (result.modifiedCount !== 1) {
        throw new ApiError(409, `${line.name} (${line.unit}) just went out of stock`, { code: 'OUT_OF_STOCK' });
      }
      taken.push(line);
    }
  } catch (err) {
    await releaseStock(taken).catch((e) => console.error('[inventory] rollback failed:', e.message));
    throw err;
  }
}

// Puts stock back (cancelled, expired or refunded orders).
async function releaseStock(lines) {
  for (const line of lines) {
    if (!line.unit) continue;
    await Product.updateOne(
      { _id: line.product, 'variants.unit': line.unit },
      { $inc: { 'variants.$.stock': line.quantity } }
    );
  }
}

module.exports = { reserveStock, releaseStock };
