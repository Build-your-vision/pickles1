// End-to-end API tests. Run with:  NODE_ENV=test MONGODB_URI=mongodb://127.0.0.1:27017/amanspices_test node --test tests/
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/amanspices_test';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123456';
process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
process.env.RAZORPAY_KEY_SECRET = 'rzp-secret-for-tests';
process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec-for-tests';
process.env.FRONTEND_URL = 'https://shop.test';
process.env.ADMIN_FRONTEND_URL = 'https://admin.test';
process.env.EMAIL_USER = 'shop@test.local';
process.env.ALLOW_COD = 'true'; // cash on delivery is off in production; the order logic is still tested
process.env.EMAIL_PASSWORD = 'x';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');

// ---- Stubs: Razorpay and the mail transport (no network in tests) --------------------------------------------
const rz = { orders: {}, payments: {}, refunds: [], n: 0 };
const fakeRazorpay = {
  createOrder: async (p) => { const id = `order_T${++rz.n}abcdefgh`; rz.orders[id] = p; return { id, amount: p.amount, currency: p.currency }; },
  fetchPayment: async (id) => { if (!rz.payments[id]) throw { error: { description: 'not found' } }; return rz.payments[id]; },
  fetchOrderPayments: async (oid) => ({ items: Object.values(rz.payments).filter((p) => p.order_id === oid) }),
  capturePayment: async () => ({}),
  refundPayment: async (pid) => { rz.refunds.push(pid); return { id: `rfnd_${rz.refunds.length}` }; },
};
const mails = [];
const razorpayPath = require.resolve('../services/razorpay');
require.cache[razorpayPath] = { id: razorpayPath, filename: razorpayPath, loaded: true, exports: fakeRazorpay };
const mailerPath = require.resolve('../utils/mailer');
require.cache[mailerPath] = { id: mailerPath, filename: mailerPath, loaded: true, exports: { getTransporter: () => ({ sendMail: async (m) => { mails.push(m); return { messageId: 'x' }; } }) } };

const mongoose = require('mongoose');
const createApp = require('../app');
const User = require('../models/User');
const Product = require('../models/Product');
const Order = require('../models/Order');
const { hashPassword, sha256 } = require('../utils/password');
const { reconcilePendingPayments } = require('../services/reconcile');

let server; let base;
const api = async (method, url, body, token, headers = {}) => {
  const res = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  let json = null; try { json = await res.json(); } catch (_) {}
  return { status: res.status, body: json, headers: res.headers };
};
const flush = () => new Promise((r) => setTimeout(r, 150));
const sign = (orderId, paymentId) => crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
const addr = { street: '12 Main Road', city: 'Hyderabad', state: 'Telangana', pincode: '500001' };
let pn = 0;
const makePayment = (orderId, amount, status = 'captured') => { const id = `pay_T${++pn}abcdefghij`; rz.payments[id] = { id, order_id: orderId, amount, currency: 'INR', status }; return id; };

let admin; let alice; let bob; let pickle; let sweet;
const stockOf = async (p, unit) => (await Product.findById(p._id).lean()).variants.find((v) => v.unit === unit).stock;
const register = async (name, email) => {
  const r = await api('POST', '/api/auth/register', { name, email, password: 'Passw0rd!x', phone: '9876543210' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  if (!process.env.__KEEP_UNVERIFIED) await User.updateOne({ email }, { emailVerified: true });
  return r.body.token;
};

test.before(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  await User.create({ name: 'Admin', email: 'admin@test.local', phone: '9999999999', role: 'admin', password: await hashPassword('Adm1nPass!x') });
  pickle = await Product.create({ name: 'Mango Pickle', description: 'd', category: 'Veg pickles', images: ['https://img/x.jpg'], variants: [{ unit: '250g', price: 200, stock: 10 }, { unit: '500g', price: 380, stock: 5 }] });
  sweet = await Product.create({ name: 'Kajjikayalu', description: 'd', category: 'Sweets', images: ['https://img/y.jpg'], variants: [{ unit: '250g', price: 150, stock: 3 }] });
  admin = (await api('POST', '/api/admin/auth/login', { email: 'admin@test.local', password: 'Adm1nPass!x' })).body.token;
  alice = await register('Alice', 'alice@test.local');
  bob = await register('Bob', 'bob@test.local');
});
test.after(async () => { server.close(); await mongoose.connection.dropDatabase(); await mongoose.connection.close(); });

// ---- Authentication ---------------------------------------------------------------------------------------
test('weak passwords and bad input are rejected at sign-up', async () => {
  for (const password of ['short1', 'allletters', '12345678']) {
    const r = await api('POST', '/api/auth/register', { name: 'X Y', email: `w${password}@test.local`, password, phone: '9876543210' });
    assert.equal(r.status, 400, password);
  }
  assert.equal((await api('POST', '/api/auth/register', { name: 'X Y', email: 'x@test.local', password: 'Passw0rd!x', phone: '9876543210', role: 'admin' })).status, 201);
  assert.equal((await User.findOne({ email: 'x@test.local' })).role, 'user', 'role cannot be set by the client');
});

test('NoSQL operator injection in login is rejected', async () => {
  let r = await api('POST', '/api/auth/login', { email: { $ne: null }, password: { $ne: null } });
  assert.equal(r.status, 400);
  r = await api('POST', '/api/admin/auth/login', '{"email":{"$gt":""},"password":"x"}');
  assert.equal(r.status, 400);
});

test('login works, token carries no secrets, tampered token is rejected', async () => {
  const r = await api('POST', '/api/auth/login', { email: 'alice@test.local', password: 'Passw0rd!x' });
  assert.equal(r.status, 200);
  assert.equal((await api('GET', '/api/auth/me', undefined, r.body.token)).status, 200);
  assert.equal((await api('GET', '/api/auth/me', undefined, r.body.token + 'x')).status, 401);
  assert.equal((await api('GET', '/api/auth/me')).status, 401);
});

test('account locks after 5 wrong passwords, then correct password is refused until the lock ends', async () => {
  await register('Carl', 'carl@test.local');
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/api/auth/login', { email: 'carl@test.local', password: 'wrong-pass1' })).status, 400);
  assert.equal((await api('POST', '/api/auth/login', { email: 'carl@test.local', password: 'Passw0rd!x' })).status, 400);
  await User.updateOne({ email: 'carl@test.local' }, { lockUntil: new Date(Date.now() - 1000) });
  assert.equal((await api('POST', '/api/auth/login', { email: 'carl@test.local', password: 'Passw0rd!x' })).status, 200);
});

test('forgot-password never reveals the token or whether the e-mail exists; reset is single-use and ends old sessions', async () => {
  mails.length = 0;
  const known = await api('POST', '/api/auth/forgot-password', { email: 'bob@test.local' });
  const unknown = await api('POST', '/api/auth/forgot-password', { email: 'nobody@test.local' });
  assert.equal(known.status, 200); assert.equal(unknown.status, 200);
  assert.deepEqual(known.body, unknown.body);
  assert.equal(known.body.token, undefined);
  await flush();
  assert.equal(mails.length, 1);
  const token = /token=([a-f0-9]{64})/.exec(mails[0].html)[1];
  const stored = await User.findOne({ email: 'bob@test.local' });
  assert.notEqual(stored.resetPasswordToken, token, 'only a hash is stored');
  assert.equal(stored.resetPasswordToken, sha256(token));
  assert.equal((await api('POST', '/api/auth/reset-password', { token, newPassword: 'weak' })).status, 400);
  assert.equal((await api('POST', '/api/auth/reset-password', { token, newPassword: 'NewPassw0rd!' })).status, 200);
  assert.equal((await api('POST', '/api/auth/reset-password', { token, newPassword: 'Another1Pass' })).status, 400, 'token is single-use');
  assert.equal((await api('GET', '/api/auth/me', undefined, bob)).status, 401, 'old session is signed out');
  bob = (await api('POST', '/api/auth/login', { email: 'bob@test.local', password: 'NewPassw0rd!' })).body.token;
  assert.ok(bob);
});

test('admin password reset: no token in response, OTP is hashed, attempts are limited', async () => {
  mails.length = 0;
  const forgot = await api('POST', '/api/admin/auth/forgot-password', { email: 'admin@test.local' });
  assert.equal(forgot.status, 200); assert.equal(forgot.body.token, undefined);
  const send = await api('POST', '/api/admin/auth/send-otp', { email: 'admin@test.local' });
  assert.equal(send.status, 200); assert.equal(send.body.token, undefined);
  await flush();
  const otpMail = mails.find((m) => /Verification Code/.test(m.subject));
  const otp = />(\d{6})</.exec(otpMail.html)[1];
  const row = await User.findOne({ email: 'admin@test.local' });
  assert.notEqual(row.otp, otp);
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/api/admin/auth/verify-otp', { email: 'admin@test.local', otp: '000000', type: 'forgot-password' })).status, 400);
  assert.equal((await api('POST', '/api/admin/auth/verify-otp', { email: 'admin@test.local', otp, type: 'forgot-password' })).status, 429, 'correct code refused after too many guesses');
});

// ---- Access control ------------------------------------------------------------------------------------------
let aliceOrderId;
test('COD order: prices come from the database, payment status cannot be forged, stock is reserved', async () => {
  const before = await stockOf(pickle, '250g');
  const r = await api('POST', '/api/orders', {
    items: [{ product: String(pickle._id), unit: '250g', quantity: 2, price: 1, name: 'hacked' }],
    address: addr, paymentStatus: 'Paid', totalAmount: 1, paymentMethod: 'Online', status: 'delivered',
  }, alice);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.order.totalAmount, 2 * 200 + 40);
  assert.equal(r.body.order.items[0].price, 200);
  assert.equal(r.body.order.items[0].name, 'Mango Pickle');
  assert.equal(r.body.order.paymentStatus, 'Pending');
  assert.equal(r.body.order.paymentMethod, 'COD');
  assert.equal(r.body.order.status, 'pending');
  assert.equal(await stockOf(pickle, '250g'), before - 2);
  aliceOrderId = r.body.order._id;
});

test('customers cannot read or change other customers\' orders, nor use admin routes', async () => {
  assert.equal((await api('GET', `/api/orders/${aliceOrderId}`, undefined, bob)).status, 404);
  assert.equal((await api('GET', `/api/orders/${aliceOrderId}`, undefined, alice)).status, 200);
  assert.equal((await api('PATCH', `/api/orders/${aliceOrderId}/status`, { status: 'delivered' }, bob)).status, 404);
  assert.equal((await api('PUT', `/api/orders/admin/status/${aliceOrderId}`, { status: 'delivered' }, alice)).status, 403);
  assert.equal((await api('GET', '/api/orders/admin/all', undefined, alice)).status, 403);
  assert.equal((await api('POST', `/api/orders/${aliceOrderId}/cancel`, undefined, bob)).status, 404);
  assert.equal((await api('POST', '/api/orders/verify-otp', { orderId: aliceOrderId }, alice)).status, 404, 'self-service "delivered" route is gone');
  assert.equal((await api('GET', '/api/users', undefined, alice)).status, 403);
  assert.equal((await api('GET', '/api/dashboard/stats', undefined, alice)).status, 403);
  assert.equal((await api('POST', '/api/products', { name: 'x' }, alice)).status, 403);
  assert.equal((await api('GET', '/api/orders/not-an-id', undefined, alice)).status, 400);
});

test('admin status changes follow valid transitions; cancelled order gives stock back exactly once', async () => {
  const before = await stockOf(pickle, '250g');
  assert.equal((await api('PUT', `/api/orders/admin/status/${aliceOrderId}`, { status: 'confirmed' }, admin)).status, 200);
  assert.equal((await api('PUT', `/api/orders/admin/status/${aliceOrderId}`, { status: 'bogus' }, admin)).status, 400);
  assert.equal((await api('POST', `/api/orders/${aliceOrderId}/cancel`, undefined, alice)).status, 200);
  assert.equal(await stockOf(pickle, '250g'), before + 2);
  assert.equal((await api('POST', `/api/orders/${aliceOrderId}/cancel`, undefined, alice)).status, 400, 'cannot cancel twice');
  assert.equal(await stockOf(pickle, '250g'), before + 2, 'stock restored only once');
  assert.equal((await api('PUT', `/api/orders/admin/status/${aliceOrderId}`, { status: 'delivered' }, admin)).status, 409, 'cancelled is final');
});

test('stock cannot be oversold, even by concurrent orders', async () => {
  const body = { items: [{ product: String(sweet._id), unit: '250g', quantity: 2 }], address: addr };
  const results = await Promise.all([api('POST', '/api/orders', body, alice), api('POST', '/api/orders', body, bob), api('POST', '/api/orders', body, alice)]);
  const ok = results.filter((r) => r.status === 201).length;
  assert.equal(ok, 1, 'only one of three orders for 2 units can succeed with 3 in stock');
  assert.ok(results.some((r) => r.status === 409));
  assert.equal(await stockOf(sweet, '250g'), 1);
  assert.equal((await api('POST', '/api/orders', { items: [{ product: String(sweet._id), unit: '250g', quantity: -1 }], address: addr }, alice)).status, 400);
  assert.equal((await api('POST', '/api/orders', { items: [{ product: String(sweet._id), unit: '250g', quantity: 1.5 }], address: addr }, alice)).status, 400);
  assert.equal((await api('POST', '/api/orders', { items: [], address: addr }, alice)).status, 400);
});

// ---- Online payments -----------------------------------------------------------------------------------------
const startOnline = async (token, items, address = addr) => api('POST', '/api/payment/create-order', { items, address, amount: 1 }, token);

test('online payment: amount is computed on the server, never taken from the browser', async () => {
  const r = await startOnline(bob, [{ product: String(pickle._id), unit: '500g', quantity: 2, price: 1 }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.amount, (2 * 380 + 40) * 100);
  assert.equal(rz.orders[r.body.orderId].amount, (2 * 380 + 40) * 100);
  const order = await Order.findById(r.body.order._id);
  assert.equal(order.paymentStatus, 'Pending');
  assert.equal(order.stockReserved, true);
  // Same cart again reuses the open payment instead of locking more stock.
  const again = await startOnline(bob, [{ product: String(pickle._id), unit: '500g', quantity: 2 }]);
  assert.equal(again.body.orderId, r.body.orderId);
  assert.equal(await stockOf(pickle, '500g'), 3);
  await Order.findByIdAndUpdate(order._id, { status: 'cancelled', stockReserved: false }); // tidy up for later tests
  await Product.updateOne({ _id: pickle._id, 'variants.unit': '500g' }, { 'variants.$.stock': 5 });
});

let paidOrder; let paidPaymentId;
test('verify-payment accepts only a genuine, correctly priced, captured payment', async () => {
  const r = await startOnline(alice, [{ product: String(pickle._id), unit: '250g', quantity: 3 }]);
  const orderId = r.body.orderId; const total = r.body.amount;
  const verify = (payId, sig, token = alice) => api('POST', '/api/payment/verify-payment', { razorpay_order_id: orderId, razorpay_payment_id: payId, razorpay_signature: sig }, token);

  const cheapId = makePayment(orderId, 100); // customer paid ₹1 for a bigger order
  assert.equal((await verify(cheapId, sign(orderId, cheapId))).status, 400, 'amount mismatch');
  const goodId = makePayment(orderId, total, 'created');
  assert.equal((await verify(goodId, sign(orderId, goodId))).status, 402, 'not captured');
  assert.equal((await verify(goodId, 'a'.repeat(64))).status, 400, 'bad signature');
  assert.equal((await verify(goodId, 'zz')).status, 400, 'malformed signature');
  assert.equal((await verify(goodId, sign(orderId, goodId), bob)).status, 404, "another customer cannot confirm someone else's order");
  const other = makePayment('order_OtherOrder1234', total);
  assert.equal((await verify(other, sign(orderId, other))).status, 400, 'payment for a different order');

  rz.payments[goodId].status = 'captured';
  const ok = await verify(goodId, sign(orderId, goodId));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.order.paymentStatus, 'Paid');
  assert.equal(ok.body.order.status, 'confirmed');
  assert.equal(ok.body.order.totalAmount, 3 * 200 + 40);
  const again = await verify(goodId, sign(orderId, goodId));
  assert.equal(again.status, 200, 'repeating the same confirmation is harmless');
  assert.equal(await Order.countDocuments({ paymentId: goodId }), 1);
  paidOrder = ok.body.order; paidPaymentId = goodId;
});

test('one payment can never pay for two orders (replay)', async () => {
  const r2 = await startOnline(alice, [{ product: String(pickle._id), unit: '500g', quantity: 1 }]);
  // Razorpay would never attach the first payment to the second order, so forge that to prove the database also refuses it.
  rz.payments[paidPaymentId] = { ...rz.payments[paidPaymentId], order_id: r2.body.orderId, amount: r2.body.amount };
  const res = await api('POST', '/api/payment/verify-payment', { razorpay_order_id: r2.body.orderId, razorpay_payment_id: paidPaymentId, razorpay_signature: sign(r2.body.orderId, paidPaymentId) }, alice);
  assert.equal(res.status, 409);
  assert.equal((await Order.findById(r2.body.order._id)).paymentStatus, 'Pending');
  await Order.findByIdAndUpdate(r2.body.order._id, { status: 'cancelled', stockReserved: false });
  await Product.updateOne({ _id: pickle._id, 'variants.unit': '500g' }, { 'variants.$.stock': 5 });
});

test('cancelling a paid online order refunds it and restocks', async () => {
  const before = await stockOf(pickle, '250g');
  rz.refunds.length = 0;
  const r = await api('POST', `/api/orders/${paidOrder._id}/cancel`, undefined, alice);
  assert.equal(r.status, 200);
  assert.equal(r.body.paymentStatus, 'Refunded');
  assert.deepEqual(rz.refunds, [paidPaymentId]);
  assert.equal(await stockOf(pickle, '250g'), before + 3);
  assert.equal((await api('POST', `/api/orders/${paidOrder._id}/cancel`, undefined, alice)).status, 400);
  assert.deepEqual(rz.refunds, [paidPaymentId], 'refunded once');
});

test('an unpaid online order cannot be fulfilled by an admin', async () => {
  const r = await startOnline(bob, [{ product: String(pickle._id), unit: '250g', quantity: 1 }]);
  assert.equal((await api('PUT', `/api/orders/admin/status/${r.body.order._id}`, { status: 'confirmed' }, admin)).status, 409);
  assert.equal((await api('PUT', `/api/orders/admin/status/${r.body.order._id}`, { status: 'cancelled' }, admin)).status, 200);
});

test('reconciliation confirms a payment the browser never reported and expires abandoned orders', async () => {
  const paid = await startOnline(alice, [{ product: String(pickle._id), unit: '250g', quantity: 1 }]);
  const abandoned = await startOnline(bob, [{ product: String(pickle._id), unit: '500g', quantity: 1 }]);
  const stockBefore = await stockOf(pickle, '500g');
  makePayment(paid.body.orderId, paid.body.amount);
  await Order.collection.updateMany({ _id: { $in: [new mongoose.Types.ObjectId(paid.body.order._id), new mongoose.Types.ObjectId(abandoned.body.order._id)] } }, { $set: { createdAt: new Date(Date.now() - 10 * 60 * 1000) } }); // createdAt is immutable through Mongoose
  await Order.updateOne({ _id: abandoned.body.order._id }, { expiresAt: new Date(Date.now() - 1000) });
  const out = await reconcilePendingPayments();
  assert.ok(out.confirmed >= 1 && out.expired >= 1, JSON.stringify(out));
  assert.equal((await Order.findById(paid.body.order._id)).paymentStatus, 'Paid');
  const ab = await Order.findById(abandoned.body.order._id);
  assert.equal(ab.status, 'cancelled'); assert.equal(ab.stockReserved, false);
  assert.equal(await stockOf(pickle, '500g'), stockBefore + 1);
});

test('webhook: unsigned or badly signed calls are rejected; a signed capture confirms the order', async () => {
  const r = await startOnline(bob, [{ product: String(pickle._id), unit: '250g', quantity: 1 }]);
  const payId = makePayment(r.body.orderId, r.body.amount);
  const payload = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: rz.payments[payId] } } });
  const hook = (sig) => api('POST', '/api/payment/webhook', payload, undefined, sig ? { 'X-Razorpay-Signature': sig } : {});
  assert.equal((await hook()).status, 400);
  assert.equal((await hook('0'.repeat(64))).status, 400);
  assert.equal((await Order.findById(r.body.order._id)).paymentStatus, 'Pending');
  const good = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET).update(payload).digest('hex');
  assert.equal((await hook(good)).status, 200);
  assert.equal((await Order.findById(r.body.order._id)).paymentStatus, 'Paid');
  assert.equal((await hook(good)).status, 200, 'replayed webhook is harmless');
});

// ---- Other hardening -------------------------------------------------------------------------------------------
test('profile changes cannot escalate privileges or hijack the login e-mail without the password', async () => {
  const r = await api('PUT', '/api/users/profile', { name: 'Alice B', role: 'admin', isActive: true, tokenVersion: 99 }, alice);
  assert.equal(r.status, 200);
  assert.equal((await User.findOne({ email: 'alice@test.local' })).role, 'user');
  assert.equal((await api('PUT', '/api/users/profile', { email: 'new@test.local' }, alice)).status, 400);
  assert.equal((await api('PUT', '/api/users/profile', { email: 'new@test.local', currentPassword: 'Passw0rd!x' }, alice)).status, 200);
  assert.equal((await api('PUT', '/api/users/profile', { email: 'new@test.local', currentPassword: 'Passw0rd!x' }, alice)).status, 200);
  await User.updateOne({ email: 'new@test.local' }, { email: 'alice@test.local' });
});

test('a disabled user is locked out immediately, and a password change signs out other sessions', async () => {
  const dave = await register('Dave', 'dave@test.local');
  const id = (await User.findOne({ email: 'dave@test.local' }))._id;
  assert.equal((await api('PUT', `/api/users/${id}/status`, { isActive: false }, admin)).status, 200);
  assert.ok([401, 403].includes((await api('GET', '/api/auth/me', undefined, dave)).status));
  assert.equal((await api('POST', '/api/auth/login', { email: 'dave@test.local', password: 'Passw0rd!x' })).status, 403);
  await api('PUT', `/api/users/${id}/status`, { isActive: true }, admin);
  const d2 = (await api('POST', '/api/auth/login', { email: 'dave@test.local', password: 'Passw0rd!x' })).body.token;
  assert.equal((await api('POST', '/api/users/change-password', { currentPassword: 'Passw0rd!x', newPassword: 'Brand9NewPass' }, d2)).status, 200);
  assert.equal((await api('GET', '/api/auth/me', undefined, d2)).status, 401);
});

test('sign-up requires e-mail verification before ordering', async () => {
  mails.length = 0;
  process.env.__KEEP_UNVERIFIED = '1';
  const t = await register('Fay', 'fay@test.local');
  delete process.env.__KEEP_UNVERIFIED;
  await flush();
  const mail = mails.find((m) => /Confirm your email/.test(m.subject));
  assert.ok(mail, 'verification e-mail is sent');
  const token = /token=([a-f0-9]{64})/.exec(mail.html)[1];
  const body = { items: [{ product: String(pickle._id), unit: '250g', quantity: 1 }], address: addr };
  const blocked = await api('POST', '/api/orders', body, t);
  assert.equal(blocked.status, 403); assert.equal(blocked.body.code, 'EMAIL_NOT_VERIFIED');
  assert.equal((await api('POST', '/api/payment/create-order', body, t)).status, 403);
  assert.equal((await api('POST', '/api/auth/verify-email', { token: 'a'.repeat(64) })).status, 400);
  assert.equal((await api('POST', '/api/auth/verify-email', { token })).status, 200);
  assert.equal((await api('POST', '/api/auth/verify-email', { token })).status, 400, 'link is single-use');
  assert.equal((await api('POST', '/api/orders', body, t)).status, 201);
  await Order.deleteMany({ user: (await User.findOne({ email: 'fay@test.local' }))._id });
});

test('guest checkout: server prices the cart, reserves stock, confirms only a real payment', async () => {
  const customer = { name: 'Guest Gita', email: 'gita@test.local', phone: '+91 98765 43210' };
  const items = [{ product: String(pickle._id), unit: '500g', quantity: 2, price: 1 }];
  const before = await stockOf(pickle, '500g');
  assert.equal((await api('POST', '/api/guest/create-order', { items, address: addr, customer: { ...customer, phone: '123' } })).status, 400);
  assert.equal((await api('POST', '/api/guest/create-order', { items, address: addr, customer: { ...customer, email: 'nope' } })).status, 400);
  const r = await api('POST', '/api/guest/create-order', { items, address: addr, customer });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.total, 2 * 380 + 40);
  assert.equal(r.body.amount, (2 * 380 + 40) * 100);
  assert.equal(await stockOf(pickle, '500g'), before - 2);
  const verify = (payId, sig) => api('POST', '/api/guest/verify-payment', { razorpay_order_id: r.body.orderId, razorpay_payment_id: payId, razorpay_signature: sig });
  const cheap = makePayment(r.body.orderId, 100);
  assert.equal((await verify(cheap, sign(r.body.orderId, cheap))).status, 400, 'underpaid');
  const good = makePayment(r.body.orderId, r.body.amount);
  assert.equal((await verify(good, 'b'.repeat(64))).status, 400, 'bad signature');
  mails.length = 0;
  const ok = await verify(good, sign(r.body.orderId, good));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await verify(good, sign(r.body.orderId, good))).status, 201, 'repeat is harmless');
  await flush();
  assert.ok(mails.some((m) => m.to === 'gita@test.local'), 'guest gets a confirmation e-mail');
  const saved = await Order.findById(ok.body.order._id);
  assert.equal(saved.paymentStatus, 'Paid'); assert.equal(saved.user, undefined); assert.equal(saved.guest.phone, '9876543210');
  await User.create({ name: 'Hank', email: 'hank@test.local', phone: '9876543210', password: await hashPassword('Passw0rd!x') });
  const hank = (await api('POST', '/api/auth/login', { email: 'hank@test.local', password: 'Passw0rd!x' })).body.token;
  const mine = await startOnline(hank, [{ product: String(pickle._id), unit: '250g', quantity: 1 }]);
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const pid = makePayment(mine.body.orderId, mine.body.amount);
  assert.equal((await api('POST', '/api/guest/verify-payment', { razorpay_order_id: mine.body.orderId, razorpay_payment_id: pid, razorpay_signature: sign(mine.body.orderId, pid) })).status, 404, 'user orders cannot go through the guest route');
  await Order.findByIdAndUpdate(mine.body.order._id, { status: 'cancelled', stockReserved: false });
  await Product.updateOne({ _id: pickle._id, 'variants.unit': '250g' }, { $inc: { 'variants.$.stock': 1 } });
});

test('cash on delivery can be switched off', async () => {
  process.env.ALLOW_COD = 'false';
  const r = await api('POST', '/api/orders', { items: [{ product: String(pickle._id), unit: '250g', quantity: 1 }], address: addr }, alice);
  process.env.ALLOW_COD = 'true';
  assert.equal(r.status, 403);
});

test('shipping is charged per kg, decided by the server', async () => {
  const one = await startOnline(bob, [{ product: String(pickle._id), unit: '500g', quantity: 3 }]); // 1.5 kg -> 2 kg billed
  assert.equal(one.body.amount, (3 * 380 + 80) * 100);
  await Order.findByIdAndUpdate(one.body.order._id, { status: 'cancelled', stockReserved: false });
  await Product.updateOne({ _id: pickle._id, 'variants.unit': '500g' }, { $inc: { 'variants.$.stock': 3 } });
});

test('logging out revokes the token on the server', async () => {
  const t = await register('Erin', 'erin@test.local');
  assert.equal((await api('GET', '/api/auth/me', undefined, t)).status, 200);
  assert.equal((await api('POST', '/api/auth/logout', undefined, t)).status, 200);
  assert.equal((await api('GET', '/api/auth/me', undefined, t)).status, 401, 'the old token is dead after logout');
  const again = (await api('POST', '/api/auth/login', { email: 'erin@test.local', password: 'Passw0rd!x' })).body.token;
  assert.equal((await api('GET', '/api/auth/me', undefined, again)).status, 200, 'logging in again works');
});

test('cart validates input and keeps one cart per user', async () => {
  const p = String(pickle._id);
  assert.equal((await api('POST', '/api/cart/items', { productId: p, unit: '250g', quantity: 2 }, bob)).status, 200);
  assert.equal((await api('POST', '/api/cart/items', { productId: p, unit: '250g', quantity: -5 }, bob)).status, 400);
  assert.equal((await api('POST', '/api/cart/items', { productId: p, unit: '999kg', quantity: 1 }, bob)).status, 400);
  assert.equal((await api('POST', '/api/cart/items', { productId: 'nope', unit: '250g', quantity: 1 }, bob)).status, 400);
  assert.equal((await api('POST', '/api/cart/items', { productId: p, unit: '250g', quantity: 1e9 }, bob)).status, 400);
  await Promise.all([api('GET', '/api/cart', undefined, alice), api('GET', '/api/cart', undefined, alice), api('GET', '/api/cart', undefined, alice)]);
  assert.equal(await mongoose.model('Cart').countDocuments({ user: (await User.findOne({ email: 'alice@test.local' }))._id }), 1);
});

test('product admin endpoints work, whitelist fields and validate', async () => {
  const r = await api('POST', '/api/products', { name: 'Test Snack', description: 'crunchy', category: 'Snacks', variants: [{ unit: '250g', price: 99, stock: 4 }], _id: '0'.repeat(24), isAvailable: true }, admin);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.notEqual(r.body._id, '0'.repeat(24));
  assert.equal((await api('POST', '/api/products', { name: 'Bad', description: 'x', category: 'Snacks', variants: [{ unit: '250g', price: -1, stock: 1 }] }, admin)).status, 400);
  assert.equal((await api('PUT', `/api/products/${r.body._id}`, { variants: [{ unit: '1kg', price: 150, stock: 7 }] }, admin)).status, 200);
  assert.equal((await api('DELETE', `/api/products/${r.body._id}`, undefined, admin)).status, 200);
});

test('category search treats input as plain text (no regex injection / ReDoS)', async () => {
  const t0 = Date.now();
  const r = await api('GET', `/api/products/category/${encodeURIComponent('(a+)+$')}`);
  assert.equal(r.status, 200); assert.deepEqual(r.body, []);
  assert.ok(Date.now() - t0 < 1000);
  const ok = await api('GET', '/api/products/category/sweets');
  assert.equal(ok.body.length, 1);
  assert.equal((await api('GET', `/api/products/category/${encodeURIComponent('%E0%A4%A')}`)).status, 400);
});

test('errors never leak internals, and responses carry security headers', async () => {
  const r = await api('POST', '/api/auth/login', '{bad json');
  assert.equal(r.status, 400); assert.equal(r.body.error, 'Invalid JSON');
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(r.headers.get('strict-transport-security'));
  assert.equal((await api('GET', '/api/test/test-email')).status, 404);
  const big = await api('POST', '/api/auth/login', { email: 'a@b.c', password: 'x'.repeat(200000) });
  assert.equal(big.status, 413);
  assert.equal((await api('GET', '/api/health')).status, 200);
});

test('CORS only allows the shop and admin origins', async () => {
  const good = await api('GET', '/api/products', undefined, undefined, { Origin: 'https://shop.test' });
  assert.equal(good.headers.get('access-control-allow-origin'), 'https://shop.test');
  const evil = await api('GET', '/api/products', undefined, undefined, { Origin: 'https://evil.example' });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

test('brute-force login attempts from one address are rate limited (runs last)', async () => {
  let limited = false;
  for (let i = 0; i < 40 && !limited; i++) {
    const r = await api('POST', '/api/auth/login', { email: `ghost${i}@test.local`, password: 'nope' });
    if (r.status === 429) limited = true;
  }
  assert.ok(limited, 'expected HTTP 429 after repeated failures');
});
