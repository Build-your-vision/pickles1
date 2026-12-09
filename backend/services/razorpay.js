const Razorpay = require('razorpay');

// Thin wrapper so the rest of the app (and the tests) talk to one small interface.
let client;
function getClient() {
  if (!client) {
    client = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });
  }
  return client;
}

module.exports = {
  createOrder: (params) => getClient().orders.create(params),
  fetchOrderPayments: (orderId) => getClient().orders.fetchPayments(orderId),
  fetchPayment: (paymentId) => getClient().payments.fetch(paymentId),
  capturePayment: (paymentId, amountPaise, currency) => getClient().payments.capture(paymentId, amountPaise, currency),
  refundPayment: (paymentId, params) => getClient().payments.refund(paymentId, params),
};
