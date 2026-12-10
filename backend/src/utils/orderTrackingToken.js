import crypto from 'crypto';

const getTrackingSecret = () =>
  process.env.ORDER_TRACKING_SECRET ||
  process.env.JWT_SECRET ||
  'aura_fashion_super_secret_jwt_key_2026_secure';

/**
 * Generates an order-scoped HMAC-SHA256 tracking token so customers opening
 * a tracking link directly from email can view their order without exposing
 * orders to predictable-ID enumeration.
 */
export const generateOrderTrackingToken = (order) => {
  if (!order || !order._id || !order.orderNumber) return '';
  const payload = `${order._id.toString()}:${order.orderNumber}:${(order.customerInfo?.email || '')
    .trim()
    .toLowerCase()}`;
  return crypto
    .createHmac('sha256', getTrackingSecret())
    .update(payload)
    .digest('hex')
    .slice(0, 32);
};

/**
 * Constant-time verification of an order tracking token.
 */
export const verifyOrderTrackingToken = (order, token) => {
  if (!order || !token || typeof token !== 'string') return false;
  const expected = generateOrderTrackingToken(order);
  const candidate = token.trim();
  if (!expected || candidate.length !== expected.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(expected));
  } catch {
    return false;
  }
};

/**
 * Builds the canonical live order tracking URL for customer emails.
 */
export const buildOrderTrackingUrl = (order, frontendUrl) => {
  const base = frontendUrl.replace(/\/+$/, '');
  const orderId = order._id.toString();
  const token = generateOrderTrackingToken(order);
  return token
    ? `${base}/track-order/${orderId}?token=${encodeURIComponent(token)}`
    : `${base}/track-order/${orderId}`;
};
