const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const UPLOAD_DIR = path.join(__dirname, '../uploads/products');
// The extension comes from our own table, never from the client-supplied file name.
const ALLOWED_TYPES = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => cb(null, `image-${crypto.randomBytes(16).toString('hex')}${ALLOWED_TYPES[file.mimetype]}`),
});

const fileFilter = (req, file, cb) => {
  if (ALLOWED_TYPES[file.mimetype]) return cb(null, true);
  cb(new Error('Only JPG, PNG, WEBP or GIF images are allowed.'), false);
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024, files: 5, fields: 40, parts: 50 },
});

// Converts absolute file paths to paths relative to the backend root.
const convertToRelativePath = (req, res, next) => {
  if (req.files) {
    req.files = req.files.map((file) => ({
      ...file,
      path: path.relative(path.join(__dirname, '..'), file.path).replace(/\\/g, '/'),
    }));
  }
  next();
};

module.exports = { upload, convertToRelativePath, UPLOAD_DIR };
