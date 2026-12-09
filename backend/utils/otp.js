const crypto = require('crypto');
const { getTransporter } = require('./mailer');
const escapeHtml = require('./escapeHtml');

const generateResetToken = () => crypto.randomBytes(32).toString('hex');

// 6-digit one-time code from a cryptographically secure source.
const generateOTP = () => String(crypto.randomInt(100000, 1000000));

const baseUrl = (admin) =>
  (admin ? process.env.ADMIN_FRONTEND_URL || 'https://admin.amanspice.com' : process.env.FRONTEND_URL).replace(/\/+$/, '');

const wrap = (title, body) => `
  <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 5px;">
    <h2 style="color: #333; text-align: center;">${title}</h2>
    ${body}
  </div>`;

const button = (href, color, label) => `
  <div style="text-align: center; margin: 30px 0;">
    <a href="${escapeHtml(href)}" style="background-color: ${color}; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; font-weight: bold;">${label}</a>
  </div>`;

const sendResetPasswordEmail = async (email, type, resetToken = null) => {
  const transporter = getTransporter();
  if (!transporter) return { messageId: 'email-disabled' };

  const admin = type.startsWith('admin');
  let subject;
  let html;

  if (type === 'verify_email') {
    const link = `${baseUrl(false)}/verify-email?token=${encodeURIComponent(resetToken)}`;
    subject = 'Confirm your email address';
    html = wrap(
      'Confirm your email',
      `<p>Welcome to Aman Spices! Please confirm your email address to place orders:</p>
       ${button(link, '#4CAF50', 'Confirm Email')}
       <p style="color: #666; font-size: 14px;">This link expires in 24 hours.</p>
       <p style="color: #666; font-size: 14px; word-break: break-all;">${escapeHtml(link)}</p>`
    );
  } else if (type === 'reset_request' || type === 'admin_reset_request') {
    const link = `${baseUrl(admin)}/reset-password?token=${encodeURIComponent(resetToken)}`;
    subject = admin ? 'Admin Password Reset Request' : 'Reset Your Password';
    html = wrap(
      admin ? 'Admin Password Reset' : 'Reset Your Password',
      `<p>We received a request to reset your ${admin ? 'admin ' : ''}password. Click the button below to create a new password:</p>
       ${button(link, admin ? '#dc2626' : '#4CAF50', admin ? 'Reset Admin Password' : 'Reset Password')}
       <p style="color: #666; font-size: 14px;">This link will expire in 10 minutes and can be used once.</p>
       <p style="color: #666; font-size: 14px;">If you did not request this, you can ignore this email.</p>
       <p style="color: #666; font-size: 14px;">If the button doesn't work, copy this link into your browser:</p>
       <p style="color: #666; font-size: 14px; word-break: break-all;">${escapeHtml(link)}</p>`
    );
  } else if (type === 'password_reset_confirmation' || type === 'admin_password_reset_confirmation') {
    subject = admin ? 'Admin Password Reset Successful' : 'Password Reset Successful';
    html = wrap(
      subject,
      `<p>Your ${admin ? 'admin ' : ''}password has been reset. If you did not make this change, please contact support immediately.</p>`
    );
  } else {
    throw new Error('Unknown e-mail type');
  }

  return transporter.sendMail({ from: `"Aman Spices" <${process.env.EMAIL_USER}>`, to: email, subject, html });
};

const sendAdminOTP = async (email, otp) => {
  const transporter = getTransporter();
  if (!transporter) return { messageId: 'email-disabled' };
  const html = wrap(
    'Admin Password Reset',
    `<p>Use this verification code to reset your admin password:</p>
     <div style="text-align: center; margin: 30px 0;">
       <div style="background-color: #dc2626; color: white; padding: 20px; border-radius: 8px; font-size: 32px; font-weight: bold; letter-spacing: 8px; display: inline-block;">${escapeHtml(otp)}</div>
     </div>
     <p style="color: #666; font-size: 14px;">This code expires in 10 minutes. Never share it with anyone.</p>
     <p style="color: #666; font-size: 14px;">If you did not request this, ignore this email.</p>`
  );
  return transporter.sendMail({
    from: `"Aman Spices" <${process.env.EMAIL_USER}>`,
    to: email,
    subject: 'Admin Password Reset - Verification Code',
    html,
  });
};

module.exports = { generateResetToken, generateOTP, sendResetPasswordEmail, sendAdminOTP };
