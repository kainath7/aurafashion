import nodemailer from 'nodemailer';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config();

import EmailLog from '../models/EmailLog.js';
import Order from '../models/Order.js';
import StoreSettings from '../models/StoreSettings.js';
import {
  assertNoLocalhostInProductionEmail,
  getAdminFrontendUrl,
  getEmailLogoUrl,
  getFrontendUrl
} from '../config/urls.js';
import {
  welcomeEmailTemplate,
  orderConfirmationTemplate,
  paymentConfirmationTemplate,
  orderStatusUpdateTemplate,
  orderCancelledTemplate,
  refundProcessedTemplate,
  passwordResetTemplate,
  adminNewOrderTemplate,
  adminLowStockTemplate,
  adminOrderCancelledAlertTemplate,
  adminOtpTemplate
} from './emailTemplates.js';

let transporterInstance = null;
let activeWorkingPort = null;

// Parse "Name <email@domain.com>" sender strings for REST APIs
const parseSender = (fromStr) => {
  const fallbackEmail = 'shoppe.aurafashion@gmail.com';
  if (!fromStr) return { name: 'Aura Fashion', email: fallbackEmail };
  const match = fromStr.match(/^(?:([^<]+)\s*<)?([^>]+)>?$/);
  if (match) {
    return {
      name: (match[1] || 'Aura Fashion').trim(),
      email: (match[2] || fallbackEmail).trim()
    };
  }
  return { name: 'Aura Fashion', email: fromStr.trim() };
};

// Dispatch via Brevo Official HTTPS REST API (Port 443 - Bypasses all cloud hosting SMTP blocks)
const sendViaBrevoApi = async ({ apiKey, from, to, subject, html, text }) => {
  const sender = parseSender(from);
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'api-key': apiKey.trim()
    },
    body: JSON.stringify({
      sender,
      to: [{ email: to.trim().toLowerCase() }],
      subject,
      htmlContent: html,
      textContent: text || undefined
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `Brevo API returned HTTP ${response.status}`);
  }

  return { messageId: data.messageId || `<brevo-api-${Date.now()}@brevo.com>` };
};

// Dispatch via Resend Official HTTPS REST API (Port 443 - Optional Alternative)
const sendViaResendApi = async ({ apiKey, from, to, subject, html, text }) => {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'content-type': 'application/json',
      'Authorization': `Bearer ${apiKey.trim()}`
    },
    body: JSON.stringify({
      from,
      to: [to.trim().toLowerCase()],
      subject,
      html,
      text: text || undefined
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `Resend API returned HTTP ${response.status}`);
  }

  return { messageId: data.id || `<resend-api-${Date.now()}@resend.com>` };
};

// Create Nodemailer transporter with port auto-selection (2525 / 587)
const createTransporter = (targetPort) => {
  const host = process.env.EMAIL_HOST || 'smtp-relay.brevo.com';
  const port = targetPort || activeWorkingPort || Number(process.env.EMAIL_PORT) || 2525;
  const user = process.env.EMAIL_USER;
  const pass = process.env.EMAIL_PASS;

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: {
      user,
      pass
    },
    tls: {
      rejectUnauthorized: false
    },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000
  });
};

const getTransporter = (port) => {
  if (port || !transporterInstance) {
    const t = createTransporter(port);
    if (!port) transporterInstance = t;
    return t;
  }
  return transporterInstance;
};

// Verify email delivery connectivity (HTTPS API or SMTP)
export const verifySmtpConnection = async () => {
  const brevoApiKey = process.env.BREVO_API_KEY || (process.env.EMAIL_PASS?.startsWith('xkeysib-') ? process.env.EMAIL_PASS : null);
  if (brevoApiKey) {
    try {
      const res = await fetch('https://api.brevo.com/v3/account', {
        headers: { 'api-key': brevoApiKey.trim() }
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        return { success: true, message: `Brevo HTTPS API (Port 443) connected successfully! Account: ${data.email || 'Active'}` };
      }
      return { success: false, message: data.message || `Brevo API returned HTTP ${res.status}` };
    } catch (err) {
      return { success: false, message: err.message };
    }
  }

  try {
    const transporter = getTransporter();
    await transporter.verify();
    return { success: true, message: 'SMTP connection successfully verified with server' };
  } catch (error) {
    console.warn('[Email Warning] SMTP verification check failed:', error.message);
    return { success: false, message: error.message };
  }
};

/**
 * Base email dispatcher with logging, duplicate prevention, and non-blocking safety
 */
export const sendEmail = async ({
  to,
  subject,
  html,
  text,
  emailType,
  orderId = null,
  orderNumber = null,
  metadata = {}
}) => {
  const recipient = to?.trim()?.toLowerCase();
  if (!recipient) {
    console.warn(`[Email Warning] Cannot send ${emailType} email: No recipient provided.`);
    return { success: false, error: 'Recipient email is required' };
  }

  try {
    assertNoLocalhostInProductionEmail({ html, text });
  } catch (urlGuardErr) {
    console.error(`[Email Security Blocked] ${emailType} to ${recipient}: ${urlGuardErr.message}`);
    await logEmail({
      recipient,
      emailType,
      subject,
      orderId,
      orderNumber,
      status: 'FAILED',
      error: urlGuardErr.message,
      attempts: 0,
      metadata
    });
    return { success: false, error: urlGuardErr.message };
  }

  // 1. Check Store Settings Notification Preferences
  try {
    const settings = await StoreSettings.findOne();
    const prefs = settings?.notifications || {};

    if (emailType === 'ORDER_CONFIRMATION' && prefs.orderConfirmationEmail === false) {
      await logEmail({ recipient, emailType, subject, orderId, orderNumber, status: 'SKIPPED', error: 'Disabled in admin preferences' });
      return { success: true, skipped: true, reason: 'Disabled by admin' };
    }
    if (emailType === 'PAYMENT_CONFIRMATION' && prefs.paymentConfirmationEmail === false) {
      await logEmail({ recipient, emailType, subject, orderId, orderNumber, status: 'SKIPPED', error: 'Disabled in admin preferences' });
      return { success: true, skipped: true, reason: 'Disabled by admin' };
    }
    if (emailType.startsWith('ORDER_') && prefs.orderStatusEmail === false) {
      await logEmail({ recipient, emailType, subject, orderId, orderNumber, status: 'SKIPPED', error: 'Disabled in admin preferences' });
      return { success: true, skipped: true, reason: 'Disabled by admin' };
    }
    if (emailType === 'ADMIN_NEW_ORDER' && prefs.adminNewOrderAlert === false) {
      await logEmail({ recipient, emailType, subject, orderId, orderNumber, status: 'SKIPPED', error: 'Disabled in admin preferences' });
      return { success: true, skipped: true, reason: 'Disabled by admin' };
    }
    if (emailType === 'ADMIN_LOW_STOCK' && prefs.adminLowStockAlert === false) {
      await logEmail({ recipient, emailType, subject, orderId, orderNumber, status: 'SKIPPED', error: 'Disabled in admin preferences' });
      return { success: true, skipped: true, reason: 'Disabled by admin' };
    }
  } catch (err) {
    // Continue if settings lookup fails
  }

  // 2. Duplicate Email Prevention for Orders
  if (orderId && ['ORDER_CONFIRMATION', 'PAYMENT_CONFIRMATION'].includes(emailType)) {
    try {
      const recentLog = await EmailLog.findOne({
        orderId,
        emailType,
        status: 'SENT',
        createdAt: { $gte: new Date(Date.now() - 60 * 60 * 1000) } // within 1 hour
      });

      if (recentLog) {
        console.log(`[Email] Skipped duplicate ${emailType} email for order ${orderNumber || orderId}`);
        return { success: true, skipped: true, reason: 'Duplicate prevented' };
      }
    } catch (err) {
      // Continue if duplicate check fails
    }
  }

  const fromAddress = process.env.EMAIL_FROM || 'Aura Fashion <shoppe.aurafashion@gmail.com>';
  const brevoApiKey = process.env.BREVO_API_KEY || (process.env.EMAIL_PASS?.startsWith('xkeysib-') ? process.env.EMAIL_PASS : null);
  const resendApiKey = process.env.RESEND_API_KEY;

  // 3. Priority 1: Dispatch via Brevo HTTPS REST API (Port 443 - zero firewall timeout)
  if (brevoApiKey) {
    try {
      const info = await sendViaBrevoApi({
        apiKey: brevoApiKey,
        from: fromAddress,
        to: recipient,
        subject,
        html,
        text
      });

      console.log(`[Email Sent via Brevo HTTPS API] ${emailType} to ${recipient} | MessageId: ${info.messageId}`);
      await logEmail({
        recipient,
        emailType,
        subject,
        orderId,
        orderNumber,
        status: 'SENT',
        messageId: info.messageId,
        attempts: 1,
        metadata
      });

      if (orderId && mongoose.connection?.readyState === 1) {
        try {
          await Order.findByIdAndUpdate(orderId, {
            $push: {
              sentEmails: {
                emailType,
                recipient,
                sentAt: new Date(),
                messageId: info.messageId
              }
            }
          });
        } catch (e) {
          // Non-blocking
        }
      }

      return { success: true, messageId: info.messageId };
    } catch (apiErr) {
      console.warn(`[Brevo API Error] ${emailType} to ${recipient}: ${apiErr.message}`);
      // Fall through to SMTP if API fails
    }
  } else if (resendApiKey) {
    try {
      const info = await sendViaResendApi({
        apiKey: resendApiKey,
        from: fromAddress,
        to: recipient,
        subject,
        html,
        text
      });

      console.log(`[Email Sent via Resend HTTPS API] ${emailType} to ${recipient} | MessageId: ${info.messageId}`);
      await logEmail({
        recipient,
        emailType,
        subject,
        orderId,
        orderNumber,
        status: 'SENT',
        messageId: info.messageId,
        attempts: 1,
        metadata
      });

      return { success: true, messageId: info.messageId };
    } catch (apiErr) {
      console.warn(`[Resend API Error] ${emailType} to ${recipient}: ${apiErr.message}`);
    }
  }

  // 4. Priority 2: Nodemailer SMTP with Smart Port Failover (2525 -> 587)
  const host = process.env.EMAIL_HOST || 'smtp-relay.brevo.com';
  const configuredPort = Number(process.env.EMAIL_PORT) || 2525;
  const portsToTry = host.includes('brevo.com')
    ? (configuredPort === 587 ? [2525, 587] : [configuredPort, 2525])
    : [configuredPort];

  let lastError = null;
  let attempts = 0;

  for (const port of portsToTry) {
    attempts++;
    try {
      const transporter = getTransporter(port);
      const info = await transporter.sendMail({
        from: fromAddress,
        to: recipient,
        subject,
        html,
        text
      });

      activeWorkingPort = port;
      console.log(`[Email Sent via SMTP:${port}] ${emailType} to ${recipient} | MessageId: ${info.messageId}`);

      // Log success
      await logEmail({
        recipient,
        emailType,
        subject,
        orderId,
        orderNumber,
        status: 'SENT',
        messageId: info.messageId,
        attempts,
        metadata: { ...metadata, port }
      });

      // Atomically track on Order document if orderId provided
      if (orderId && mongoose.connection?.readyState === 1) {
        try {
          await Order.findByIdAndUpdate(orderId, {
            $push: {
              sentEmails: {
                emailType,
                recipient,
                sentAt: new Date(),
                messageId: info.messageId
              }
            }
          });
        } catch (e) {
          // Non-blocking
        }
      }

      return { success: true, messageId: info.messageId };
    } catch (err) {
      lastError = err;
      console.warn(`[Email SMTP Port ${port} Failed] ${emailType} to ${recipient}: ${err.message}`);
      if (attempts < portsToTry.length) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  // Check if error is due to Render Free firewall blocking SMTP
  let friendlyError = lastError?.message || 'SMTP send failure';
  if (
    lastError &&
    (lastError.message?.toLowerCase().includes('timeout') ||
      lastError.code === 'ETIMEDOUT' ||
      lastError.code === 'ECONNREFUSED')
  ) {
    friendlyError =
      'Cloud hosting (Render Free) blocked outbound SMTP ports. To bypass this instantly: Generate a free Brevo API Key (starts with xkeysib-) in Brevo > SMTP & API > API Keys, and add it to Render Environment Variables as BREVO_API_KEY (sends via HTTPS Port 443).';
  }

  // Log permanent failure
  await logEmail({
    recipient,
    emailType,
    subject,
    orderId,
    orderNumber,
    status: 'FAILED',
    error: friendlyError,
    attempts,
    metadata
  });

  return { success: false, error: friendlyError };
};

// Helper to safely record EmailLog in MongoDB
const logEmail = async (data) => {
  try {
    if (mongoose.connection?.readyState === 1) {
      await EmailLog.create(data);
    }
  } catch (err) {
    console.warn('[EmailLog Warning] Could not record email log:', err.message);
  }
};

// ==========================================
// HIGH-LEVEL SERVICE CONVENIENCE METHODS
// ==========================================

// Helper to safely resolve validated production frontend URL & logo URL before sending customer emails
const resolveCustomerEmailContext = async ({ to, emailType, orderId = null, orderNumber = null, metadata = {} }) => {
  try {
    const clientUrl = getFrontendUrl();
    const logoUrl = getEmailLogoUrl(clientUrl);
    return { ok: true, clientUrl, logoUrl };
  } catch (err) {
    console.error(`[Email Config Error] Cannot send ${emailType}: ${err.message}`);
    if (to) {
      await logEmail({
        recipient: to.trim().toLowerCase(),
        emailType,
        subject: `${emailType} blocked - FRONTEND_URL configuration error`,
        orderId,
        orderNumber,
        status: 'FAILED',
        error: err.message,
        attempts: 0,
        metadata
      });
    }
    return { ok: false, error: err.message };
  }
};

// 1. Welcome Email
export const sendWelcomeEmail = async (user) => {
  const ctx = await resolveCustomerEmailContext({
    to: user.email,
    emailType: 'WELCOME',
    metadata: { userId: user._id }
  });
  if (!ctx.ok) return { success: false, error: ctx.error };

  const { subject, html, text } = welcomeEmailTemplate({
    customerName: user.name,
    clientUrl: ctx.clientUrl,
    logoUrl: ctx.logoUrl
  });

  return sendEmail({
    to: user.email,
    subject,
    html,
    text,
    emailType: 'WELCOME',
    metadata: { userId: user._id }
  });
};

// 2. Order Confirmation / Placed Email
export const sendOrderConfirmationEmail = async (order) => {
  const ctx = await resolveCustomerEmailContext({
    to: order.customerInfo?.email,
    emailType: 'ORDER_CONFIRMATION',
    orderId: order._id,
    orderNumber: order.orderNumber
  });
  if (!ctx.ok) return { success: false, error: ctx.error };

  const { subject, html, text } = orderConfirmationTemplate({
    order,
    clientUrl: ctx.clientUrl,
    logoUrl: ctx.logoUrl
  });

  return sendEmail({
    to: order.customerInfo?.email,
    subject,
    html,
    text,
    emailType: 'ORDER_CONFIRMATION',
    orderId: order._id,
    orderNumber: order.orderNumber
  });
};

// 3. Payment Confirmation Email (Razorpay)
export const sendPaymentConfirmationEmail = async (order) => {
  const ctx = await resolveCustomerEmailContext({
    to: order.customerInfo?.email,
    emailType: 'PAYMENT_CONFIRMATION',
    orderId: order._id,
    orderNumber: order.orderNumber
  });
  if (!ctx.ok) return { success: false, error: ctx.error };

  const { subject, html, text } = paymentConfirmationTemplate({
    order,
    clientUrl: ctx.clientUrl,
    logoUrl: ctx.logoUrl
  });

  return sendEmail({
    to: order.customerInfo?.email,
    subject,
    html,
    text,
    emailType: 'PAYMENT_CONFIRMATION',
    orderId: order._id,
    orderNumber: order.orderNumber,
    metadata: {
      paymentId: order.paymentInfo?.razorpayPaymentId,
      paidAt: order.paymentInfo?.paidAt
    }
  });
};

// 4. Order Status Update Email
export const sendOrderStatusUpdateEmail = async ({
  order,
  previousStatus,
  newStatus,
  trackingNumber = '',
  comment = ''
}) => {
  let emailType = 'ORDER_STATUS_UPDATE';
  if (newStatus === 'SHIPPED') emailType = 'ORDER_SHIPPED';
  if (newStatus === 'DELIVERED') emailType = 'ORDER_DELIVERED';

  const ctx = await resolveCustomerEmailContext({
    to: order.customerInfo?.email,
    emailType,
    orderId: order._id,
    orderNumber: order.orderNumber
  });
  if (!ctx.ok) return { success: false, error: ctx.error };

  const { subject, html, text } = orderStatusUpdateTemplate({
    order,
    previousStatus,
    newStatus,
    trackingNumber: trackingNumber || order.trackingNumber,
    comment,
    clientUrl: ctx.clientUrl,
    logoUrl: ctx.logoUrl
  });

  return sendEmail({
    to: order.customerInfo?.email,
    subject,
    html,
    text,
    emailType,
    orderId: order._id,
    orderNumber: order.orderNumber,
    metadata: { previousStatus, newStatus, trackingNumber, comment }
  });
};

// 5. Order Cancellation Email (Customer)
export const sendOrderCancelledEmail = async (order, reason = '') => {
  const ctx = await resolveCustomerEmailContext({
    to: order.customerInfo?.email,
    emailType: 'ORDER_CANCELLED',
    orderId: order._id,
    orderNumber: order.orderNumber
  });
  if (!ctx.ok) return { success: false, error: ctx.error };

  const { subject, html, text } = orderCancelledTemplate({
    order,
    reason,
    clientUrl: ctx.clientUrl,
    logoUrl: ctx.logoUrl
  });

  return sendEmail({
    to: order.customerInfo?.email,
    subject,
    html,
    text,
    emailType: 'ORDER_CANCELLED',
    orderId: order._id,
    orderNumber: order.orderNumber,
    metadata: { reason }
  });
};

// 6. Refund Processed Email
export const sendRefundProcessedEmail = async (order, refundAmount) => {
  const ctx = await resolveCustomerEmailContext({
    to: order.customerInfo?.email,
    emailType: 'REFUND_PROCESSED',
    orderId: order._id,
    orderNumber: order.orderNumber
  });
  if (!ctx.ok) return { success: false, error: ctx.error };

  const { subject, html, text } = refundProcessedTemplate({
    order,
    refundAmount,
    clientUrl: ctx.clientUrl,
    logoUrl: ctx.logoUrl
  });

  return sendEmail({
    to: order.customerInfo?.email,
    subject,
    html,
    text,
    emailType: 'REFUND_PROCESSED',
    orderId: order._id,
    orderNumber: order.orderNumber,
    metadata: { refundAmount }
  });
};

// 7. Password Reset Email (strictly uses validated FRONTEND_URL, never untrusted request Origin)
export const sendPasswordResetEmail = async (user, rawToken) => {
  const ctx = await resolveCustomerEmailContext({
    to: user.email,
    emailType: 'PASSWORD_RESET',
    metadata: { userId: user._id }
  });
  if (!ctx.ok) return { success: false, error: ctx.error };

  const resetUrl = `${ctx.clientUrl}/reset-password/${rawToken}`;

  const { subject, html, text } = passwordResetTemplate({
    customerName: user.name,
    resetUrl,
    expireMinutes: 20,
    clientUrl: ctx.clientUrl,
    logoUrl: ctx.logoUrl
  });

  return sendEmail({
    to: user.email,
    subject,
    html,
    text,
    emailType: 'PASSWORD_RESET',
    metadata: { userId: user._id }
  });
};

// 8. Admin: New Order Alert
export const sendAdminNewOrderAlert = async (order) => {
  const adminUrl = getAdminFrontendUrl();
  let logoUrl = null;
  try {
    logoUrl = getEmailLogoUrl();
  } catch {
    logoUrl = adminUrl ? `${adminUrl}/logo-white.png` : null;
  }

  const settings = await StoreSettings.findOne().catch(() => null);
  const adminEmail = settings?.notifications?.adminNotificationEmail || process.env.ADMIN_EMAIL || 'shoppe.aurafashion@gmail.com';

  const { subject, html, text } = adminNewOrderTemplate({
    order,
    adminUrl,
    logoUrl
  });

  return sendEmail({
    to: adminEmail,
    subject,
    html,
    text,
    emailType: 'ADMIN_NEW_ORDER',
    orderId: order._id,
    orderNumber: order.orderNumber
  });
};

// 9. Admin: Low Stock Inventory Alert
export const sendAdminLowStockAlert = async ({ product, variant, currentStock }) => {
  const adminUrl = getAdminFrontendUrl();
  let logoUrl = null;
  try {
    logoUrl = getEmailLogoUrl();
  } catch {
    logoUrl = adminUrl ? `${adminUrl}/logo-white.png` : null;
  }

  const settings = await StoreSettings.findOne().catch(() => null);
  const adminEmail = settings?.notifications?.adminNotificationEmail || process.env.ADMIN_EMAIL || 'shoppe.aurafashion@gmail.com';

  const { subject, html, text } = adminLowStockTemplate({
    product,
    variant,
    currentStock,
    adminUrl,
    logoUrl
  });

  return sendEmail({
    to: adminEmail,
    subject,
    html,
    text,
    emailType: 'ADMIN_LOW_STOCK',
    metadata: { productId: product._id, sku: variant.sku, currentStock }
  });
};

// 10. Admin: Order Cancelled by Customer Alert
export const sendAdminOrderCancelledAlert = async (order, reason = '') => {
  const adminUrl = getAdminFrontendUrl();
  let logoUrl = null;
  try {
    logoUrl = getEmailLogoUrl();
  } catch {
    logoUrl = adminUrl ? `${adminUrl}/logo-white.png` : null;
  }

  const settings = await StoreSettings.findOne().catch(() => null);
  const adminEmail = settings?.notifications?.adminNotificationEmail || process.env.ADMIN_EMAIL || 'shoppe.aurafashion@gmail.com';

  const { subject, html, text } = adminOrderCancelledAlertTemplate({
    order,
    reason,
    adminUrl,
    logoUrl
  });

  return sendEmail({
    to: adminEmail,
    subject,
    html,
    text,
    emailType: 'ADMIN_ORDER_CANCELLED',
    orderId: order._id,
    orderNumber: order.orderNumber,
    metadata: { reason }
  });
};

// 11. Admin: Security OTP Email
export const sendAdminOtpEmail = async ({ admin, otpCode, purpose = 'Password Recovery', expireMinutes = 5 }) => {
  const adminUrl = getAdminFrontendUrl();
  let logoUrl = null;
  try {
    logoUrl = getEmailLogoUrl();
  } catch {
    logoUrl = adminUrl ? `${adminUrl}/logo-white.png` : null;
  }

  const { subject, html, text } = adminOtpTemplate({
    adminName: admin.name,
    otpCode,
    purpose,
    expireMinutes,
    logoUrl
  });

  return sendEmail({
    to: admin.email,
    subject,
    html,
    text,
    emailType: 'ADMIN_OTP_VERIFICATION',
    metadata: { adminId: admin._id, purpose }
  });
};

export default {
  verifySmtpConnection,
  sendEmail,
  sendWelcomeEmail,
  sendOrderConfirmationEmail,
  sendPaymentConfirmationEmail,
  sendOrderStatusUpdateEmail,
  sendOrderCancelledEmail,
  sendRefundProcessedEmail,
  sendPasswordResetEmail,
  sendAdminNewOrderAlert,
  sendAdminLowStockAlert,
  sendAdminOrderCancelledAlert,
  sendAdminOtpEmail
};
