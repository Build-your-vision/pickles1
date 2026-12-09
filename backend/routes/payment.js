const express = require('express');
const router = express.Router();
const { authenticateToken, requireVerifiedEmail } = require('../middleware/auth');
const { orderLimiter, paymentVerifyLimiter } = require('../middleware/security');
const paymentController = require('../controllers/paymentController');

router.post('/create-order', authenticateToken, requireVerifiedEmail, orderLimiter, paymentController.createOrder);
router.post('/verify-payment', authenticateToken, paymentVerifyLimiter, paymentController.verifyPayment);

module.exports = router;
