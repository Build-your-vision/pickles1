const bcrypt = require('bcryptjs');
const { z } = require('zod');
const User = require('../models/User');
const ApiError = require('../utils/ApiError');
const { parse, asyncHandler } = require('../middleware/validate');
const { passwordSchema, hashPassword } = require('../utils/password');

const MAX_PAGE_SIZE = 500;

const optionalText = (max) => z.preprocess((v) => (v == null ? undefined : String(v)), z.string().trim().max(max).optional());
const profileSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
  phone: z.string().trim().regex(/^\+?[0-9][0-9 ()-]{6,18}$/, 'Enter a valid phone number').optional(),
  currentPassword: z.string().max(200).optional(),
  addresses: z
    .array(z.object({ street: optionalText(200), city: optionalText(100), state: optionalText(100), pincode: optionalText(10), isDefault: z.boolean().optional() }))
    .max(5)
    .optional(),
});

exports.getAllUsers = asyncHandler(async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || MAX_PAGE_SIZE, MAX_PAGE_SIZE);
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const [users, total] = await Promise.all([
    User.find().select('-password').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    User.estimatedDocumentCount(),
  ]);
  res.set('X-Total-Count', String(total));
  res.json(
    users.map((u) => ({
      _id: u._id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      role: u.role,
      isActive: u.isActive,
      createdAt: u.createdAt,
      addresses: u.addresses || [],
      defaultAddress: (u.addresses || []).find((a) => a.isDefault) || null,
    }))
  );
});

exports.getProfile = (req, res) => res.json({ user: req.user });

exports.updateProfile = asyncHandler(async (req, res) => {
  const data = parse(profileSchema, req.body);
  const user = await User.findById(req.user._id);
  if (!user) throw new ApiError(404, 'User not found');

  let emailChanged = false;
  // Changing the e-mail address (the login identity) requires the current password.
  if (data.email && data.email !== user.email) {
    if (!data.currentPassword || !(await bcrypt.compare(data.currentPassword, user.password))) {
      throw new ApiError(400, 'Enter your current password to change your email');
    }
    if (await User.findOne({ email: data.email, _id: { $ne: user._id } })) throw new ApiError(400, 'That email is already in use');
    user.email = data.email;
    user.emailVerified = false;
    emailChanged = true;
  }
  if (data.name) user.name = data.name;
  if (data.phone) user.phone = data.phone;
  if (data.addresses) user.addresses = data.addresses;

  try {
    await user.save();
  } catch (err) {
    if (err && err.code === 11000) throw new ApiError(400, 'That email is already in use');
    throw err;
  }
  if (emailChanged) await require('./authController').issueEmailVerification(user);
  res.json({ user });
});

exports.changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = parse(
    z.object({ currentPassword: z.string().min(1).max(200), newPassword: passwordSchema }),
    req.body
  );
  const user = await User.findById(req.user._id);
  if (!user || !(await bcrypt.compare(currentPassword, user.password))) {
    throw new ApiError(400, 'Current password is incorrect');
  }
  user.password = await hashPassword(newPassword);
  user.tokenVersion = (user.tokenVersion || 0) + 1; // signs out every other session
  await user.save();
  res.json({ message: 'Password updated successfully. Please log in again.' });
});

exports.getUserStats = asyncHandler(async (req, res) => {
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  const [total, active, fresh] = await Promise.all([
    User.estimatedDocumentCount(),
    User.countDocuments({ isActive: { $ne: false } }),
    User.countDocuments({ createdAt: { $gte: since } }),
  ]);
  res.json({ total, active, new: fresh });
});

exports.updateStatus = asyncHandler(async (req, res) => {
  const { isActive } = parse(z.object({ isActive: z.boolean() }), req.body);
  if (String(req.params.id) === String(req.user._id)) throw new ApiError(400, 'You cannot change your own status');
  const update = isActive ? { isActive } : { isActive, $inc: { tokenVersion: 1 } };
  const user = await User.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after' });
  if (!user) throw new ApiError(404, 'User not found');
  res.json({ user });
});
