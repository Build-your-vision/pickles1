const path = require('path');
const fs = require('fs').promises;
const cloudinary = require('cloudinary').v2;
const Product = require('../models/Product');
const ApiError = require('../utils/ApiError');
const { asyncHandler } = require('../middleware/validate');
const { UPLOAD_DIR } = require('../middleware/upload');

const { VALID_UNITS } = Product;
const BACKEND_ROOT = path.join(__dirname, '..');
const MAX_LIST = 1000;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const CLOUDINARY_PRODUCTS_FOLDER = process.env.CLOUDINARY_PRODUCTS_FOLDER || 'pickles/products';

// Only these fields can ever be set from a request body.
const EDITABLE_FIELDS = [
  'name', 'description', 'category', 'isAvailable', 'discount', 'isDiscountActive', 'discountStartDate', 'discountEndDate',
  'offerPrice', 'offerStartDate', 'offerEndDate', 'isOfferActive', 'expiryDays',
];

const pickFields = (body) => {
  const out = {};
  for (const key of EDITABLE_FIELDS) if (body[key] !== undefined) out[key] = body[key];
  return out;
};

// Turns Mongoose validation failures into a clean 400.
const asClientError = (err) => {
  if (err.expose) return err;
  if (err.name === 'ValidationError' || err.name === 'CastError') {
    const first = err.errors ? Object.values(err.errors)[0] : null;
    return new ApiError(400, first ? first.message : 'Invalid product data');
  }
  return err;
};

async function uploadLocalFileToCloudinary(relativeFilePath) {
  const absolutePath = path.resolve(BACKEND_ROOT, relativeFilePath);
  if (!absolutePath.startsWith(UPLOAD_DIR + path.sep)) throw new ApiError(400, 'Invalid upload');
  const fileName = path.parse(absolutePath).name;
  try {
    const result = await cloudinary.uploader.upload(absolutePath, {
      folder: CLOUDINARY_PRODUCTS_FOLDER,
      public_id: fileName,
      overwrite: true,
      resource_type: 'image',
    });
    return result.secure_url;
  } finally {
    await fs.unlink(absolutePath).catch(() => {});
  }
}

async function cleanupUploads(files) {
  for (const f of files || []) {
    await fs.unlink(path.resolve(BACKEND_ROOT, f.path)).catch(() => {});
  }
}

// The admin form sends `variants` as a JSON string (multipart cannot carry nested arrays).
function parseVariants(rawVariants) {
  let variants = rawVariants;
  if (typeof variants === 'string') {
    try {
      variants = JSON.parse(variants);
    } catch (_) {
      throw new ApiError(400, 'Invalid variants payload');
    }
  }
  if (!Array.isArray(variants) || variants.length === 0) throw new ApiError(400, 'At least one weight variant is required');

  const seen = new Set();
  return variants.map((v) => {
    const unit = v && v.unit;
    const price = Number(v && v.price);
    const stock = Number(v && v.stock);
    if (!VALID_UNITS.includes(unit)) throw new ApiError(400, `Invalid unit: ${String(unit).slice(0, 20)}`);
    if (seen.has(unit)) throw new ApiError(400, `Duplicate weight option: ${unit}`);
    seen.add(unit);
    if (!Number.isFinite(price) || price <= 0 || price > 100000) throw new ApiError(400, `Invalid price for ${unit}`);
    if (!Number.isInteger(stock) || stock < 0 || stock > 1000000) throw new ApiError(400, `Invalid stock for ${unit}`);
    return { unit, price, stock };
  });
}

exports.getAllProducts = asyncHandler(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || MAX_LIST, MAX_LIST);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const products = await Product.find().sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean();
  res.set('Cache-Control', 'public, max-age=30');
  res.json(products);
});

exports.createProduct = asyncHandler(async (req, res) => {
  try {
    const variants = parseVariants(req.body.variants);
    const images = [];
    for (const file of req.files || []) images.push(await uploadLocalFileToCloudinary(file.path));
    const product = await Product.create({ ...pickFields(req.body), variants, images });
    res.status(201).json(product);
  } catch (err) {
    await cleanupUploads(req.files);
    throw asClientError(err);
  }
});

exports.updateProduct = asyncHandler(async (req, res) => {
  try {
    const updateData = pickFields(req.body);
    if (req.body.variants !== undefined) updateData.variants = parseVariants(req.body.variants);
    if (req.files && req.files.length > 0) {
      const urls = [];
      for (const file of req.files) urls.push(await uploadLocalFileToCloudinary(file.path));
      updateData.images = urls;
    }
    const product = await Product.findByIdAndUpdate(req.params.id, { $set: updateData }, { returnDocument: 'after', runValidators: true });
    if (!product) throw new ApiError(404, 'Product not found');
    res.json(product);
  } catch (err) {
    await cleanupUploads(req.files);
    throw asClientError(err);
  }
});

exports.deleteProduct = asyncHandler(async (req, res) => {
  const product = await Product.findByIdAndDelete(req.params.id);
  if (!product) throw new ApiError(404, 'Product not found');
  // Remove legacy locally stored images (never anything outside the uploads folder).
  for (const image of product.images || []) {
    if (typeof image !== 'string' || /^https?:\/\//i.test(image)) continue;
    const full = path.resolve(BACKEND_ROOT, image);
    if (full.startsWith(UPLOAD_DIR + path.sep)) await fs.unlink(full).catch(() => {});
  }
  res.json({ message: 'Product deleted successfully' });
});

exports.getProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id).lean();
  if (!product) throw new ApiError(404, 'Product not found');
  res.json(product);
});

// Exact (case-insensitive) match against the known categories: user text never becomes a regular expression.
exports.getProductsByCategory = asyncHandler(async (req, res) => {
  let wanted;
  try {
    wanted = decodeURIComponent(req.params.category).trim().toLowerCase();
  } catch (_) {
    throw new ApiError(400, 'Invalid category');
  }
  const category = Product.schema.path('category').enumValues.find((c) => c.toLowerCase() === wanted);
  if (!category) return res.json([]);
  const products = await Product.find({ category }).sort({ createdAt: -1 }).limit(MAX_LIST).lean();
  res.set('Cache-Control', 'public, max-age=30');
  res.json(products);
});
