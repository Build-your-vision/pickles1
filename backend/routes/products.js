const express = require('express');
const router = express.Router();
const {
  getAllProducts,
  getProduct,
  createProduct,
  updateProduct,
  deleteProduct,
  getProductsByCategory,
} = require('../controllers/productController');
const { authenticateToken, isAdmin } = require('../middleware/auth');
const { upload, convertToRelativePath } = require('../middleware/upload');
const { validateObjectIdParam } = require('../middleware/validate');

// Public
router.get('/', getAllProducts);
router.get('/category/:category', getProductsByCategory);
router.get('/:id', validateObjectIdParam(), getProduct);

// Admin only
router.post('/', authenticateToken, isAdmin, upload.array('images', 5), convertToRelativePath, createProduct);
router.put('/:id', authenticateToken, isAdmin, validateObjectIdParam(), upload.array('images', 5), convertToRelativePath, updateProduct);
router.delete('/:id', authenticateToken, isAdmin, validateObjectIdParam(), deleteProduct);

module.exports = router;
