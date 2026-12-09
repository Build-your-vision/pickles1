// Creates the first admin account. Credentials come from the environment, never from this file:
//   ADMIN_SEED_EMAIL=you@example.com ADMIN_SEED_PASSWORD='a-strong-password' node seedAdmin.js
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('./models/User');
const { passwordSchema, hashPassword } = require('./utils/password');

async function seedAdmin() {
  const email = (process.env.ADMIN_SEED_EMAIL || '').trim().toLowerCase();
  const password = process.env.ADMIN_SEED_PASSWORD || '';
  if (!email || !password) {
    console.error('Set ADMIN_SEED_EMAIL and ADMIN_SEED_PASSWORD first.');
    process.exit(1);
  }
  const check = passwordSchema.safeParse(password);
  if (!check.success) {
    console.error('Password too weak:', check.error.issues.map((i) => i.message).join('; '));
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    if (await User.findOne({ email })) {
      console.log('An account with that e-mail already exists. Nothing changed.');
      return;
    }
    await User.create({
      name: process.env.ADMIN_SEED_NAME || 'Admin User',
      email,
      phone: process.env.ADMIN_SEED_PHONE || '0000000000',
      password: await hashPassword(password),
      role: 'admin',
      isActive: true,
    });
    console.log('Admin user created:', email);
  } finally {
    await mongoose.connection.close();
  }
}

seedAdmin().catch((err) => {
  console.error('Error creating admin user:', err.message);
  process.exit(1);
});
