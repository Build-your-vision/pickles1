const Order = require('../models/Order');
const { sendOrderConfirmationToUser, sendOrderNotificationToAdmin } = require('../utils/emailService');

// Sends the order e-mails in the background so a slow mail server never slows down checkout.
function queueOrderEmails(orderId) {
  setImmediate(async () => {
    try {
      const order = await Order.findById(orderId).populate('user', 'email name');
      if (!order || !order.user) return;
      const a = order.address || {};
      const details = {
        orderId: order._id,
        orderDate: order.createdAt,
        items: order.items.map((i) => ({ name: i.name, quantity: i.quantity, price: i.price })),
        totalAmount: order.totalAmount,
        userEmail: order.user.email,
        userName: order.user.name,
        address: [a.street, [a.city, a.state].filter(Boolean).join(', '), a.pincode ? `PIN: ${a.pincode}` : ''].filter(Boolean).join('\n'),
        deliveryDate: order.deliveryDate,
        deliveryTime: order.deliveryTime,
        paymentStatus: order.paymentStatus,
      };
      await sendOrderConfirmationToUser(order.user.email, details);
      await sendOrderNotificationToAdmin(details);
    } catch (err) {
      console.error('[notifications] order e-mail failed:', err.message);
    }
  });
}

module.exports = { queueOrderEmails };
