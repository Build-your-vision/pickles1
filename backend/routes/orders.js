const express = require('express');
const router = express.Router();
const { authenticateToken, isAdmin, requireVerifiedEmail } = require('../middleware/auth');
const { validateObjectIdParam } = require('../middleware/validate');
const { orderLimiter } = require('../middleware/security');
const orderController = require('../controllers/orderController');

// Admin routes
router.get('/admin/all', authenticateToken, isAdmin, orderController.getAllOrders);
router.get('/admin/:id', authenticateToken, isAdmin, validateObjectIdParam(), orderController.getOrder);
router.put('/admin/status/:id', authenticateToken, isAdmin, validateObjectIdParam(), orderController.updateOrderStatus);

// Customer routes (each customer only ever sees and changes their own orders)
router.get('/', authenticateToken, orderController.getUserOrders);
router.post('/', authenticateToken, requireVerifiedEmail, orderLimiter, orderController.createOrder);
router.get('/:id', authenticateToken, validateObjectIdParam(), orderController.getOrder);
router.post('/:id/cancel', authenticateToken, validateObjectIdParam(), orderController.cancelOrder);

module.exports = router;
