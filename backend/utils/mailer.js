const nodemailer = require('nodemailer');

let transporter = null;
let warned = false;

// One shared SMTP transport. TLS certificates are verified (no rejectUnauthorized override).
function getTransporter() {
  if (transporter) return transporter;
  if (!process.env.EMAIL_USER || !process.env.EMAIL_PASSWORD) {
    if (!warned) {
      console.warn('[mail] EMAIL_USER / EMAIL_PASSWORD not configured: e-mails are disabled');
      warned = true;
    }
    return null;
  }
  transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASSWORD },
  });
  return transporter;
}

module.exports = { getTransporter };
