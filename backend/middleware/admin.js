// Kept for the existing route imports: requires an authenticated admin (role is read fresh from the database).
module.exports = require('./auth').isAdmin;
