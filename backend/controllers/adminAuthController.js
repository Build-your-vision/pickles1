const { z } = require('zod');
const User = require('../models/User');
const ApiError = require('../utils/ApiError');
const { parse, asyncHandler } = require('../middleware/validate');
const { signToken } = require('../middleware/auth');
const { passwordSchema, hashPassword, sha256, safeEqual } = require('../utils/password');
const { generateResetToken, generateOTP, sendResetPasswordEmail, sendAdminOTP } = require('../utils/otp');
const { authenticate, RESET_TTL_MS } = require('./authController');

const MAX_OTP_ATTEMPTS = 5;
const OTP_TTL_MS = 10 * 60 * 1000;

const emailField = z.string().trim().toLowerCase().email().max(254);
const tokenField = z.string().regex(/^[a-f0-9]{64}$/, 'Invalid or expired reset token');
const otpHash = (user, otp) => sha256(`${user._id}:${otp}`);

exports.adminLogin = asyncHandler(async (req, res) => {
  const { email, password } = parse(
    z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().min(1).max(200) }),
    req.body
  );
  const user = await authenticate(email, password, { adminOnly: true });
  res.json({
    success: true,
    token: signToken(user, { admin: true }),
    user: { id: user._id, name: user.name, email: user.email, phone: user.phone, role: user.role },
  });
});

exports.adminLogout = asyncHandler(async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
  res.json({ success: true, message: 'Logged out successfully' });
});

// Link-based reset. Answers identically whether or not the admin exists.
exports.adminForgotPassword = asyncHandler(async (req, res) => {
  const { email } = parse(z.object({ email: emailField }), req.body);
  const user = await User.findOne({ email, role: 'admin', isActive: { $ne: false } });
  const issuedRecently = user && user.resetPasswordExpires && user.resetPasswordExpires.getTime() > Date.now();
  if (user && !issuedRecently) {
    const rawToken = generateResetToken();
    await User.updateOne(
      { _id: user._id },
      { resetPasswordToken: sha256(rawToken), resetPasswordExpires: new Date(Date.now() + RESET_TTL_MS) }
    );
    setImmediate(() => sendResetPasswordEmail(user.email, 'admin_reset_request', rawToken).catch((e) => console.error('[admin] reset e-mail failed:', e.message)));
  }
  res.json({ success: true, message: 'If an admin account exists for that email, a password reset link has been sent.' });
});

async function applyNewPassword(user, newPassword) {
  user.password = await hashPassword(newPassword);
  user.resetPasswordToken = null;
  user.resetPasswordExpires = null;
  user.otp = null;
  user.otpExpires = null;
  user.otpType = null;
  user.otpAttempts = 0;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  user.failedLoginAttempts = 0;
  user.lockUntil = null;
  await user.save();
  setImmediate(() => sendResetPasswordEmail(user.email, 'admin_password_reset_confirmation').catch(() => {}));
}

exports.adminResetPassword = asyncHandler(async (req, res) => {
  const { token, newPassword } = parse(z.object({ token: tokenField, newPassword: passwordSchema }), req.body);
  const user = await User.findOne({ role: 'admin', resetPasswordToken: sha256(token), resetPasswordExpires: { $gt: new Date() } });
  if (!user) throw new ApiError(400, 'Invalid or expired reset link');
  await applyNewPassword(user, newPassword);
  res.json({ success: true, message: 'Password reset successful' });
});

// Step 1 of the code-based reset: e-mail a one-time code.
exports.adminSendOTP = asyncHandler(async (req, res) => {
  const { email } = parse(z.object({ email: emailField }), req.body);
  const user = await User.findOne({ email, role: 'admin', isActive: { $ne: false } });
  const issuedRecently = user && user.otpExpires && user.otpExpires.getTime() > Date.now();
  if (user && !issuedRecently) {
    const otp = generateOTP();
    await User.updateOne(
      { _id: user._id },
      { otp: otpHash(user, otp), otpExpires: new Date(Date.now() + OTP_TTL_MS), otpType: 'forgot-password', otpAttempts: 0 }
    );
    setImmediate(() => sendAdminOTP(user.email, otp).catch((e) => console.error('[admin] OTP e-mail failed:', e.message)));
  }
  res.json({ success: true, message: 'If an admin account exists for that email, a verification code has been sent.' });
});

// Step 2: check the code (limited attempts), hand back a one-time reset token.
exports.adminVerifyOTP = asyncHandler(async (req, res) => {
  const { email, otp, type } = parse(
    z.object({ email: emailField, otp: z.string().regex(/^[0-9]{6}$/, 'Invalid verification code'), type: z.string().max(40) }),
    req.body
  );
  const user = await User.findOne({ email, role: 'admin' });
  const invalid = () => new ApiError(400, 'Invalid or expired verification code');
  if (!user || !user.otp || !user.otpExpires || user.otpExpires < new Date() || user.otpType !== type) throw invalid();

  // Count the attempt BEFORE comparing, atomically, so parallel guesses cannot exceed the limit.
  const counted = await User.findOneAndUpdate(
    { _id: user._id, otpAttempts: { $lt: MAX_OTP_ATTEMPTS } },
    { $inc: { otpAttempts: 1 } },
    { returnDocument: 'before' }
  );
  if (!counted) {
    await User.updateOne({ _id: user._id }, { otp: null, otpExpires: null, otpType: null });
    throw new ApiError(429, 'Too many incorrect attempts. Please request a new code.');
  }
  if (!safeEqual(user.otp, otpHash(user, otp))) throw invalid();

  const rawToken = generateResetToken();
  await User.updateOne(
    { _id: user._id },
    { resetPasswordToken: sha256(rawToken), resetPasswordExpires: new Date(Date.now() + RESET_TTL_MS), otp: null, otpExpires: null, otpType: null, otpAttempts: 0 }
  );
  res.json({ success: true, message: 'Verification code verified successfully', token: rawToken });
});

// Step 3: set the new password with the token from step 2.
exports.adminResetPasswordWithToken = asyncHandler(async (req, res) => {
  const { email, token, newPassword } = parse(z.object({ email: emailField, token: tokenField, newPassword: passwordSchema }), req.body);
  const user = await User.findOne({ email, role: 'admin', resetPasswordToken: sha256(token), resetPasswordExpires: { $gt: new Date() } });
  if (!user) throw new ApiError(400, 'Invalid or expired reset token');
  await applyNewPassword(user, newPassword);
  res.json({ success: true, message: 'Password reset successful' });
});
