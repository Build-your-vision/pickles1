const { z } = require('zod');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const ApiError = require('../utils/ApiError');
const { parse, asyncHandler } = require('../middleware/validate');
const { signToken } = require('../middleware/auth');
const { passwordSchema, hashPassword, DUMMY_HASH, sha256 } = require('../utils/password');
const { generateResetToken, sendResetPasswordEmail } = require('../utils/otp');

const MAX_FAILED_LOGINS = 5;
const LOCK_MS = 15 * 60 * 1000;
const RESET_TTL_MS = 10 * 60 * 1000;

const emailField = z.string().trim().toLowerCase().email('Enter a valid email address').max(254);
const optionalText = (max) => z.preprocess((v) => (v == null ? undefined : String(v)), z.string().trim().max(max).optional());

const addressInput = z.object({
  street: optionalText(200),
  city: optionalText(100),
  state: optionalText(100),
  pincode: optionalText(10),
  isDefault: z.boolean().optional(),
});

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name is too short').max(80),
  email: emailField,
  password: passwordSchema,
  phone: z.string().trim().regex(/^\+?[0-9][0-9 ()-]{6,18}$/, 'Enter a valid phone number'),
  addresses: z.array(addressInput).max(5).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().max(254),
  password: z.string().min(1).max(200),
});

const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
const publicUser = (u) => ({ id: u._id, name: u.name, email: u.email, phone: u.phone, role: u.role, addresses: u.addresses, emailVerified: u.emailVerified !== false });

// Creates a fresh verification token for the user and e-mails the link in the background.
async function issueEmailVerification(user) {
  const rawToken = generateResetToken();
  await User.updateOne(
    { _id: user._id },
    { emailVerified: false, emailVerifyToken: sha256(rawToken), emailVerifyExpires: new Date(Date.now() + VERIFY_TTL_MS) }
  );
  setImmediate(() => sendResetPasswordEmail(user.email, 'verify_email', rawToken).catch((e) => console.error('[auth] verification e-mail failed:', e.message)));
}
exports.issueEmailVerification = issueEmailVerification;

// Verifies credentials with brute-force protection. Used by both the customer and the admin login.
async function authenticate(email, password, { adminOnly = false } = {}) {
  const user = await User.findOne(adminOnly ? { email, role: 'admin' } : { email });

  // Same answer as a wrong password, so a locked account cannot be told apart from a missing one.
  if (user && user.lockUntil && user.lockUntil.getTime() > Date.now()) {
    await bcrypt.compare(password, DUMMY_HASH);
    throw new ApiError(400, 'Invalid credentials');
  }

  // Always run a bcrypt comparison so response time does not reveal whether the account exists.
  const matches = await bcrypt.compare(password, user ? user.password : DUMMY_HASH);

  if (!user || !matches) {
    if (user) {
      // Atomic increment: parallel guesses cannot all read the same old counter.
      const after = await User.findOneAndUpdate({ _id: user._id }, { $inc: { failedLoginAttempts: 1 } }, { returnDocument: 'after' });
      if (after && after.failedLoginAttempts >= MAX_FAILED_LOGINS) {
        await User.updateOne({ _id: user._id }, { failedLoginAttempts: 0, lockUntil: new Date(Date.now() + LOCK_MS) });
      }
    }
    throw new ApiError(400, 'Invalid credentials');
  }
  if (user.isActive === false) throw new ApiError(403, 'This account has been disabled.');
  if (user.failedLoginAttempts || user.lockUntil) {
    await User.updateOne({ _id: user._id }, { failedLoginAttempts: 0, lockUntil: null });
  }
  return user;
}

exports.authenticate = authenticate;
exports.RESET_TTL_MS = RESET_TTL_MS;

exports.register = asyncHandler(async (req, res) => {
  const data = parse(registerSchema, req.body);
  if (await User.findOne({ email: data.email })) throw new ApiError(400, 'User already exists');

  let user;
  try {
    user = await User.create({
      name: data.name,
      email: data.email,
      password: await hashPassword(data.password),
      phone: data.phone,
      addresses: data.addresses || [],
      role: 'user',
      emailVerified: false,
    });
  } catch (err) {
    if (err && err.code === 11000) throw new ApiError(400, 'User already exists');
    throw err;
  }
  await issueEmailVerification(user);
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

exports.login = asyncHandler(async (req, res) => {
  const { email, password } = parse(loginSchema, req.body);
  const user = await authenticate(email, password);
  res.json({ token: signToken(user), user: publicUser(user) });
});

// Logging out bumps the token version, so the token that was just used (and any copy of it) stops working at once.
exports.logout = asyncHandler(async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { tokenVersion: 1 } });
  res.json({ message: 'Logged out successfully' });
});

exports.getCurrentUser = (req, res) => {
  const u = req.user;
  res.json({ id: u._id, name: u.name, email: u.email, phone: u.phone, role: u.role, emailVerified: u.emailVerified !== false });
};

// Always answers the same way, so it cannot be used to find out which e-mails are registered.
exports.forgotPassword = asyncHandler(async (req, res) => {
  const { email } = parse(z.object({ email: emailField }), req.body);
  const user = await User.findOne({ email, isActive: { $ne: false } });

  const issuedRecently = user && user.resetPasswordExpires && user.resetPasswordExpires.getTime() > Date.now();
  if (user && !issuedRecently) {
    const rawToken = generateResetToken();
    await User.updateOne(
      { _id: user._id },
      { resetPasswordToken: sha256(rawToken), resetPasswordExpires: new Date(Date.now() + RESET_TTL_MS) }
    );
    setImmediate(() => {
      sendResetPasswordEmail(user.email, user.role === 'admin' ? 'admin_reset_request' : 'reset_request', rawToken).catch((err) =>
        console.error('[auth] reset e-mail failed:', err.message)
      );
    });
  }
  res.json({ message: 'If an account exists for that email, a password reset link has been sent.' });
});

exports.resetPassword = asyncHandler(async (req, res) => {
  const { token, newPassword } = parse(
    z.object({ token: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid or expired reset link'), newPassword: passwordSchema }),
    req.body
  );
  const user = await User.findOne({ resetPasswordToken: sha256(token), resetPasswordExpires: { $gt: new Date() } });
  if (!user) throw new ApiError(400, 'Invalid or expired reset link');

  user.password = await hashPassword(newPassword);
  user.resetPasswordToken = null;
  user.resetPasswordExpires = null;
  user.tokenVersion = (user.tokenVersion || 0) + 1; // signs out every existing session
  user.failedLoginAttempts = 0;
  user.lockUntil = null;
  await user.save();

  setImmediate(() => {
    sendResetPasswordEmail(user.email, user.role === 'admin' ? 'admin_password_reset_confirmation' : 'password_reset_confirmation').catch(() => {});
  });
  res.json({ message: 'Password reset successful' });
});

exports.verifyEmail = asyncHandler(async (req, res) => {
  const { token } = parse(z.object({ token: z.string().regex(/^[a-f0-9]{64}$/, 'Invalid or expired link') }), req.body);
  const user = await User.findOneAndUpdate(
    { emailVerifyToken: sha256(token), emailVerifyExpires: { $gt: new Date() } },
    { emailVerified: true, emailVerifyToken: null, emailVerifyExpires: null },
    { returnDocument: 'after' }
  );
  if (!user) throw new ApiError(400, 'Invalid or expired link. Please request a new one.');
  res.json({ message: 'Email verified. You can now place orders.' });
});

exports.resendVerification = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (user.emailVerified !== false) return res.json({ message: 'Your email is already verified.' });
  const recentlySent = user.emailVerifyExpires && user.emailVerifyExpires.getTime() - Date.now() > VERIFY_TTL_MS - 60 * 1000;
  if (!recentlySent) await issueEmailVerification(user);
  res.json({ message: 'Verification email sent. Please check your inbox.' });
});
