const express = require('express');
const router = express.Router();
const adminAuthController = require('../controllers/adminAuthController');
const { authenticateToken, isAdmin } = require('../middleware/auth');
const { adminLoginLimiter, passwordResetLimiter, otpLimiter } = require('../middleware/security');

router.post('/login', adminLoginLimiter, adminAuthController.adminLogin);
router.post('/logout', authenticateToken, isAdmin, adminAuthController.adminLogout);
router.post('/forgot-password', passwordResetLimiter, adminAuthController.adminForgotPassword);
router.post('/reset-password', passwordResetLimiter, adminAuthController.adminResetPassword);

// Code-based reset
router.post('/send-otp', passwordResetLimiter, adminAuthController.adminSendOTP);
router.post('/verify-otp', otpLimiter, adminAuthController.adminVerifyOTP);
router.post('/reset-password-with-token', passwordResetLimiter, adminAuthController.adminResetPasswordWithToken);

module.exports = router;
