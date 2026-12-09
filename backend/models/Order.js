const mongoose = require('mongoose');

const addressSchema = new mongoose.Schema(
  {
    street: { type: String, maxlength: 200 },
    city: { type: String, maxlength: 100 },
    state: { type: String, maxlength: 100 },
    pincode: { type: String, maxlength: 10 },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Orders placed without an account carry the contact details typed at checkout instead.
    guest: {
      name: { type: String, maxlength: 100 },
      email: { type: String, maxlength: 150, lowercase: true },
      phone: { type: String, maxlength: 20 },
    },
    items: [
      {
        product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
        name: { type: String, maxlength: 200 },
        unit: { type: String, enum: ['100g', '250g', '500g', '1kg'] },
        quantity: { type: Number, required: true, min: 1, max: 100 },
        price: { type: Number, required: true, min: 0 },
      },
    ],
    totalAmount: { type: Number, required: true, min: 0 },
    shippingFee: { type: Number, default: 0, min: 0 },
    address: addressSchema,
    deliveryDate: { type: Date },
    deliveryTime: { type: String, maxlength: 60 },
    status: {
      type: String,
      enum: ['pending', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled'],
      default: 'pending',
    },
    paymentMethod: { type: String, enum: ['Online', 'COD'], required: true },
    // A new order is never "Paid" until the server has confirmed the money.
    paymentStatus: {
      type: String,
      enum: ['Pending', 'Paid', 'failed', 'Refund Pending', 'Refunded'],
      default: 'Pending',
    },
    // Razorpay order id (kept under the original field name used by older orders) and payment id.
    orderId: { type: String },
    paymentId: { type: String },
    paidAt: { type: Date },
    refundId: { type: String },
    // True while this order holds units taken out of product stock.
    stockReserved: { type: Boolean, default: false },
    // Unpaid online orders release their stock after this time.
    expiresAt: { type: Date },
    cancelledAt: { type: Date },
    // Legacy field kept so old documents still load.
    deliveryAddress: addressSchema,
  },
  { timestamps: true }
);

orderSchema.pre('validate', function (next) {
  if (!this.user && !(this.guest && this.guest.email)) return next(new Error('An order needs an account or guest contact details'));
  next();
});

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ 'guest.email': 1, createdAt: -1 }, { sparse: true });
orderSchema.index({ createdAt: -1 });
// One payment can only ever belong to one order (stops payment replay).
orderSchema.index({ paymentId: 1 }, { unique: true, partialFilterExpression: { paymentId: { $type: 'string' } } });
orderSchema.index({ orderId: 1 }, { unique: true, partialFilterExpression: { orderId: { $type: 'string' } } });
// Used by the reconciliation job.
orderSchema.index({ paymentMethod: 1, paymentStatus: 1, status: 1, createdAt: 1 });

module.exports = mongoose.model('Order', orderSchema);
