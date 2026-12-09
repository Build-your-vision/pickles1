const express = require('express');
const router = express.Router();
const userController = require('../controllers/userController');
const { authenticateToken, isAdmin } = require('../middleware/auth');
const { validateObjectIdParam } = require('../middleware/validate');

router.use(authenticateToken);

// Customer routes
router.get('/profile', userController.getProfile);
router.put('/profile', userController.updateProfile);
router.post('/change-password', userController.changePassword);

// Admin routes
router.get('/stats', isAdmin, userController.getUserStats);
router.get('/', isAdmin, userController.getAllUsers);
router.put('/:id/status', isAdmin, validateObjectIdParam(), userController.updateStatus);

module.exports = router;
