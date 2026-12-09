const mongoose = require('mongoose');

const addressSchema = new mongoose.Schema({
  street: { type: String, trim: true, maxlength: 200 },
  city: { type: String, trim: true, maxlength: 100 },
  state: { type: String, trim: true, maxlength: 100 },
  pincode: { type: String, trim: true, maxlength: 10 },
  isDefault: { type: Boolean, default: true },
});

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, trim: true, lowercase: true, maxlength: 254 },
    password: { type: String, required: true },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    isActive: { type: Boolean, default: true },
    // Existing accounts count as verified; new sign-ups start unverified.
    emailVerified: { type: Boolean, default: true },
    emailVerifyToken: { type: String, default: null },
    emailVerifyExpires: { type: Date, default: null },
    addresses: { type: [addressSchema], default: [] },

    // Password reset: only the SHA-256 hash of the token is stored.
    resetPasswordToken: { type: String, default: null },
    resetPasswordExpires: { type: Date, default: null },

    // One-time code (hashed) used by the admin password reset.
    otp: { type: String, default: null },
    otpExpires: { type: Date, default: null },
    otpType: { type: String, default: null },
    otpAttempts: { type: Number, default: 0 },

    // Incremented on password change/reset/deactivation so every older login token stops working.
    tokenVersion: { type: Number, default: 0 },

    // Brute-force protection.
    failedLoginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
  },
  { timestamps: true }
);

userSchema.index({ role: 1 });
userSchema.index({ resetPasswordToken: 1 }, { sparse: true });

userSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret.password;
    delete ret.resetPasswordToken;
    delete ret.resetPasswordExpires;
    delete ret.emailVerifyToken;
    delete ret.emailVerifyExpires;
    delete ret.otp;
    delete ret.otpExpires;
    delete ret.otpType;
    delete ret.otpAttempts;
    delete ret.tokenVersion;
    delete ret.failedLoginAttempts;
    delete ret.lockUntil;
    return ret;
  },
});

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
