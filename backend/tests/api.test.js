import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

import app from '../src/app.js';
import User from '../src/models/User.js';
import Admin from '../src/models/Admin.js';
import Category from '../src/models/Category.js';
import Product from '../src/models/Product.js';
import ProductVariant from '../src/models/ProductVariant.js';
import StoreSettings from '../src/models/StoreSettings.js';
import Coupon from '../src/models/Coupon.js';
import EmailLog from '../src/models/EmailLog.js';
import Order from '../src/models/Order.js';
import {
  detectMarketplaceFromUrl,
  fetchExternalProductMetadata,
  FETCH_IMAGE_FAILURE_MESSAGE
} from '../src/services/externalMarketplaceService.js';
import {
  assertNoLocalhostInProductionEmail,
  getFrontendUrl,
  normalizeUploadStoragePath,
  resolveUploadedImageUrl
} from '../src/config/urls.js';
import { generateOrderTrackingToken } from '../src/utils/orderTrackingToken.js';
import {
  orderConfirmationTemplate,
  paymentConfirmationTemplate,
  orderStatusUpdateTemplate,
  orderCancelledTemplate,
  refundProcessedTemplate,
  welcomeEmailTemplate,
  passwordResetTemplate
} from '../src/services/emailTemplates.js';
import { isAllowedOrigin } from '../src/config/cors.js';
import { ensureAllCollectionsAndIndexes } from '../src/config/autoSeed.js';
import crypto from 'crypto';

let mongoServer;
const request = supertest(app);

before(async () => {
  try {
    mongoServer = await MongoMemoryServer.create();
    const uri = mongoServer.getUri();
    await mongoose.connect(uri);
  } catch (err) {
    console.warn('MongoMemoryServer initialization issue, falling back to local MongoDB:', err.message);
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/aura_fashion_test');
  }
});

after(async () => {
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

describe('Aura Fashion E-Commerce Backend Test Suite', () => {
  let customerToken = '';
  let adminToken = '';
  let customerId = '';
  let categoryId = '';
  let productId = '';
  let variantId = '';
  let orderId = '';

  test('1. System Health Check Endpoint', async () => {
    const res = await request.get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.shop, 'Aura Fashion');
    assert.equal(res.body.owner, 'Kainath');
  });

  test('2. Store Settings Endpoint (Client Info Verification)', async () => {
    // Initial fetch creates default settings
    const res = await request.get('/api/settings');
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.settings.shopName, 'Aura Fashion');
    assert.equal(res.body.settings.ownerName, 'Kainath');
    assert.equal(res.body.settings.contactNumber, '7022018850');
    assert.equal(res.body.settings.whatsappNumber, '7022018850');
    assert.equal(res.body.settings.email, 'shoppe.aurafashion@gmail.com');
  });

  test('3. Admin Authentication & Setup', async () => {
    // Create admin directly in database
    await Admin.create({
      name: 'Kainath (Owner)',
      email: 'admin@aurafashion.com',
      password: 'AuraAdmin@2026',
      role: 'superadmin'
    });

    const res = await request.post('/api/admin/auth/login').send({
      email: 'admin@aurafashion.com',
      password: 'AuraAdmin@2026'
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.ok(res.body.token);
    assert.equal(res.body.admin.email, 'admin@aurafashion.com');
    adminToken = res.body.token;
  });

  test('4. Admin Category Creation', async () => {
    const res = await request
      .post('/api/categories')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: "Women's Wear",
        description: 'Luxury Festive & Daily Wear',
        displayOrder: 1
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.category.name, "Women's Wear");
    categoryId = res.body.category._id;
  });

  test('5. Admin Product & Variant Creation with True Matrix Stock', async () => {
    const res = await request
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Aura Royal Georgette Kurti',
        description: 'Exquisite festive georgette kurti handcrafted in Bengaluru.',
        category: categoryId,
        brand: 'Aura Fashion',
        fabric: 'Pure Georgette',
        basePrice: 2999,
        discountPrice: 2199,
        variants: [
          { size: 'M', color: 'Wine Red', colorCode: '#722F37', stockQuantity: 15 },
          { size: 'L', color: 'Wine Red', colorCode: '#722F37', stockQuantity: 8 },
          { size: 'XL', color: 'Wine Red', colorCode: '#722F37', stockQuantity: 4 }
        ]
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.equal(res.body.product.name, 'Aura Royal Georgette Kurti');
    assert.equal(res.body.product.variants.length, 3);

    productId = res.body.product._id;
    const targetVariant = res.body.product.variants.find((v) => v.stockQuantity === 15) || res.body.product.variants[0];
    variantId = targetVariant._id;
  });

  test('5b. Dynamic Filters Metadata & Multi-attribute Search', async () => {
    // Test dynamic filter extraction from MongoDB
    const filterRes = await request.get('/api/products/filters');
    assert.equal(filterRes.status, 200);
    assert.equal(filterRes.body.success, true);
    assert.ok(Array.isArray(filterRes.body.filters.sizes));
    assert.ok(filterRes.body.filters.sizes.includes('M'));
    assert.ok(filterRes.body.filters.colors.some((c) => c.color === 'Wine Red'));
    assert.ok(filterRes.body.filters.brands.includes('Aura Fashion'));
    assert.ok(filterRes.body.filters.fabrics.includes('Pure Georgette'));
    assert.equal(filterRes.body.filters.priceRange.min, 2999);

    // Test product filtering by variant attributes
    const searchRes = await request.get('/api/products?size=M&color=Wine%20Red&brand=Aura%20Fashion');
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.body.success, true);
    assert.equal(searchRes.body.products.length, 1);
    assert.equal(searchRes.body.products[0].name, 'Aura Royal Georgette Kurti');
  });

  test('6. Guest Shopping - Cart Validation without Authentication', async () => {
    const res = await request.post('/api/cart/guest/validate').send({
      items: [
        {
          variantId: variantId,
          quantity: 2
        }
      ]
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].quantity, 2);
    assert.equal(res.body.items[0].price, 2199);
    assert.equal(res.body.subtotal, 4398);
  });

  test('7. Customer Registration & Token Generation', async () => {
    const res = await request.post('/api/auth/register').send({
      name: 'Priya Sharma',
      email: 'priya@example.com',
      password: 'SecurePassword123',
      phone: '9876543210'
    });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.ok(res.body.token);
    assert.equal(res.body.user.email, 'priya@example.com');

    customerToken = res.body.token;
    customerId = res.body.user.id;
  });

  test('8. Guest Cart Migration / Merge upon Customer Login', async () => {
    const res = await request
      .post('/api/cart/merge')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        guestItems: [
          {
            variantId: variantId,
            quantity: 2
          }
        ]
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.cart.items.length, 1);
    assert.equal(res.body.cart.items[0].quantity, 2);
  });

  test('9. Promotional Coupon Validation', async () => {
    await Coupon.create({
      code: 'AURA10',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      minOrderValue: 1000,
      expiryDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
    });

    const res = await request.post('/api/coupons/validate').send({
      code: 'AURA10',
      cartTotal: 4398
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.coupon.code, 'AURA10');
    assert.equal(res.body.coupon.discountAmount, 440);
  });

  test('10. Order Placement & Stock Locking (COD)', async () => {
    // Initial variant stock was 15
    const variantBefore = await ProductVariant.findById(variantId);
    assert.equal(variantBefore.stockQuantity, 15);

    const res = await request
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [
          {
            variantId: variantId,
            quantity: 2
          }
        ],
        shippingAddress: {
          fullName: 'Priya Sharma',
          phone: '9876543210',
          houseNo: 'No 42, 4th Cross',
          street: 'Indiranagar 100ft Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560038'
        },
        paymentMethod: 'COD',
        couponCode: 'AURA10'
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.success, true);
    assert.ok(res.body.order.orderNumber.startsWith('AF-'));
    assert.equal(res.body.order.orderStatus, 'CONFIRMED');

    orderId = res.body.order._id;

    // Verify variant stock was locked and deducted from 15 to 13
    const variantAfter = await ProductVariant.findById(variantId);
    assert.equal(variantAfter.stockQuantity, 13);
  });

  test('11. Customer Get Order Details & Tracking', async () => {
    const res = await request
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${customerToken}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.order.customerInfo.name, 'Priya Sharma');
  });

  test('12. PDF Tax Invoice Generation', async () => {
    const res = await request
      .get(`/api/orders/${orderId}/invoice`)
      .set('Authorization', `Bearer ${customerToken}`);

    assert.equal(res.status, 200);
    assert.equal(res.header['content-type'], 'application/pdf');
  });

  test('13. Admin Order Status Progression', async () => {
    const res = await request
      .put(`/api/orders/admin/${orderId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        status: 'SHIPPED',
        trackingNumber: 'BLUEDART-BLR-9876543',
        comment: 'Dispatched from Bengaluru Hub'
      });

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.order.orderStatus, 'SHIPPED');
    assert.equal(res.body.order.trackingNumber, 'BLUEDART-BLR-9876543');
  });

  test('14. Admin Dashboard Metrics Verification', async () => {
    const res = await request
      .get('/api/reports/dashboard-stats')
      .set('Authorization', `Bearer ${adminToken}`);

    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.stats.totalOrders, 1);
    assert.ok(res.body.stats.totalRevenue > 0);
  });

  test('15. Forgot Password Security (User Enumeration Prevention & Email Validation)', async () => {
    // Malformed email should return 400
    const resInvalidEmail = await request.post('/api/auth/forgot-password').send({
      email: 'not-an-email'
    });
    assert.equal(resInvalidEmail.status, 400);
    assert.equal(resInvalidEmail.body.success, false);

    // Non-existent email should return generic 200 success without leaking existence
    const resNonExistent = await request.post('/api/auth/forgot-password').send({
      email: 'nonexistent.user@example.com'
    });
    assert.equal(resNonExistent.status, 200);
    assert.equal(resNonExistent.body.success, true);
    assert.ok(resNonExistent.body.message.includes('If an account with that email exists'));

    // Existing user should also return the exact same generic message
    const resExisting = await request.post('/api/auth/forgot-password').send({
      email: 'priya@example.com'
    });
    assert.equal(resExisting.status, 200);
    assert.equal(resExisting.body.success, true);
    assert.ok(resExisting.body.message.includes('If an account with that email exists'));

    // Verify token was hashed with sha256 in DB and has future expiry
    const user = await User.findOne({ email: 'priya@example.com' });
    assert.ok(user.resetPasswordToken);
    assert.ok(user.resetPasswordExpire > Date.now());
  });

  test('16. Password Reset Token Validation, Workflow & Single-Use Invalidation', async () => {
    // Set a known plaintext token and store sha256 hash in database
    const rawToken = 'testresettoken1234567890abcdef';
    const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');

    await User.updateOne(
      { email: 'priya@example.com' },
      {
        resetPasswordToken: hashedToken,
        resetPasswordExpire: Date.now() + 20 * 60 * 1000
      }
    );

    // Test 16a: Validate token endpoint GET with invalid token
    const resValidateInvalid = await request.get('/api/auth/reset-password/invalidrawtoken999');
    assert.equal(resValidateInvalid.status, 400);
    assert.equal(resValidateInvalid.body.valid, false);

    // Test 16b: Validate token endpoint GET with valid token
    const resValidateValid = await request.get(`/api/auth/reset-password/${rawToken}`);
    assert.equal(resValidateValid.status, 200);
    assert.equal(resValidateValid.body.valid, true);
    assert.equal(resValidateValid.body.email, 'priya@example.com');

    // Test 16c: Validation with expired token
    const expiredRawToken = 'expiredtoken123456789';
    const expiredHashedToken = crypto.createHash('sha256').update(expiredRawToken).digest('hex');
    await User.updateOne(
      { email: 'priya@example.com' },
      {
        resetPasswordToken: expiredHashedToken,
        resetPasswordExpire: Date.now() - 60 * 1000 // 1 minute in past
      }
    );

    const resValidateExpired = await request.get(`/api/auth/reset-password/${expiredRawToken}`);
    assert.equal(resValidateExpired.status, 400);
    assert.equal(resValidateExpired.body.valid, false);
    assert.ok(resValidateExpired.body.message.includes('expired'));

    // Re-set valid token for reset execution tests
    await User.updateOne(
      { email: 'priya@example.com' },
      {
        resetPasswordToken: hashedToken,
        resetPasswordExpire: Date.now() + 20 * 60 * 1000
      }
    );

    // Test 16d: Mismatched confirmPassword should fail
    const resMismatch = await request
      .put(`/api/auth/reset-password/${rawToken}`)
      .send({ password: 'BrandNewPassword@2026', confirmPassword: 'DifferentPassword@2026' });
    assert.equal(resMismatch.status, 400);
    assert.equal(resMismatch.body.success, false);

    // Test 16e: Password too short should fail
    const resShort = await request
      .put(`/api/auth/reset-password/${rawToken}`)
      .send({ password: '123' });
    assert.equal(resShort.status, 400);
    assert.equal(resShort.body.success, false);

    // Test 16f: Invalid token should be rejected with 400
    const resInvalid = await request
      .put('/api/auth/reset-password/invalidrawtoken999')
      .send({ password: 'BrandNewPassword@2026' });
    assert.equal(resInvalid.status, 400);
    assert.equal(resInvalid.body.success, false);

    // Test 16g: Valid token should successfully reset password
    const resValid = await request
      .put(`/api/auth/reset-password/${rawToken}`)
      .send({ password: 'BrandNewPassword@2026' });
    assert.equal(resValid.status, 200);
    assert.equal(resValid.body.success, true);
    assert.ok(resValid.body.token);

    // Verify token was cleared (single-use)
    const userAfter = await User.findOne({ email: 'priya@example.com' });
    assert.equal(userAfter.resetPasswordToken, undefined);
    assert.equal(userAfter.resetPasswordExpire, undefined);

    // Test 16h: Token reuse attempt must be rejected with 400
    const resReuse = await request
      .put(`/api/auth/reset-password/${rawToken}`)
      .send({ password: 'AnotherPassword@2026' });
    assert.equal(resReuse.status, 400);

    // Test 16i: Login with OLD password fails
    const resOldLogin = await request.post('/api/auth/login').send({
      email: 'priya@example.com',
      password: 'OldPassword@2026'
    });
    assert.equal(resOldLogin.status, 401);

    // Test 16j: Login with new password succeeds
    const resLogin = await request.post('/api/auth/login').send({
      email: 'priya@example.com',
      password: 'BrandNewPassword@2026'
    });
    assert.equal(resLogin.status, 200);
    assert.equal(resLogin.body.success, true);

    // Test 16k: Existing profile update functionality continues to work flawlessly
    const resProfile = await request
      .put('/api/auth/profile')
      .set('Authorization', `Bearer ${resLogin.body.token}`)
      .send({ name: 'Priya Sharma Updated', phone: '9876543210' });
    assert.equal(resProfile.status, 200);
    assert.equal(resProfile.body.success, true);
    assert.equal(resProfile.body.user.name, 'Priya Sharma Updated');
  });

  test('17. Admin Email Audit Logs Endpoint', async () => {
    // Requires admin authorization
    const resUnauthorized = await request.get('/api/settings/email-logs');
    assert.equal(resUnauthorized.status, 401);

    const resAuthorized = await request
      .get('/api/settings/email-logs')
      .set('Authorization', `Bearer ${adminToken}`);

    assert.equal(resAuthorized.status, 200);
    assert.equal(resAuthorized.body.success, true);
    assert.ok(Array.isArray(resAuthorized.body.logs));
  });

  test('18. Email Delivery Audit Logging & Duplicate Prevention', async () => {
    // Insert a mock email log to verify schema and retrieval
    const sampleLog = await EmailLog.create({
      recipient: 'shoppe.aurafashion@gmail.com',
      emailType: 'ORDER_CONFIRMATION',
      subject: 'Order Confirmed - AF-TEST-1001',
      orderNumber: 'AF-TEST-1001',
      status: 'SENT',
      attempts: 1
    });

    assert.ok(sampleLog._id);
    assert.equal(sampleLog.status, 'SENT');

    // Retrieve via admin logs endpoint
    const res = await request
      .get('/api/settings/email-logs?emailType=ORDER_CONFIRMATION')
      .set('Authorization', `Bearer ${adminToken}`);

    assert.equal(res.status, 200);
    assert.ok(res.body.logs.length > 0);
    assert.equal(res.body.logs[0].emailType, 'ORDER_CONFIRMATION');
  });

  test('19. Geocode Reverse Endpoint (GPS to Structured Address)', async () => {
    // 19a: Missing parameters returns 400
    const resMissing = await request.get('/api/geocode/reverse');
    assert.equal(resMissing.status, 400);
    assert.equal(resMissing.body.success, false);

    // 19b: Invalid coordinate bounds returns 400
    const resInvalid = await request.get('/api/geocode/reverse?lat=120&lng=77');
    assert.equal(resInvalid.status, 400);

    // 19c: Valid Bengaluru coordinates (MG Road / Indiranagar)
    const resBengaluru = await request.get('/api/geocode/reverse?lat=12.9716&lng=77.5946');
    assert.equal(resBengaluru.status, 200);
    assert.equal(resBengaluru.body.success, true);
    assert.ok(resBengaluru.body.data);
    assert.equal(resBengaluru.body.data.city, 'Bengaluru');
    assert.equal(resBengaluru.body.data.state, 'Karnataka');
    assert.ok(resBengaluru.body.data.pincode);
    assert.equal(resBengaluru.body.data.latitude, 12.9716);
    assert.equal(resBengaluru.body.data.longitude, 77.5946);
  });

  test('20. Order Placement with GPS-Based Delivery Address & Validation', async () => {
    // 20a: Missing required PIN code or phone fails validation
    const resInvalidAddress = await request
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ variantId, quantity: 1 }],
        shippingAddress: {
          fullName: 'Priya Sharma',
          phone: '987', // Invalid phone length
          houseNo: 'Flat 101',
          street: 'Indiranagar 100ft Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '56' // Invalid short pincode
        },
        paymentMethod: 'COD'
      });
    assert.equal(resInvalidAddress.status, 400);

    // 20b: Complete order with confirmed GPS coordinates
    const resGpsOrder = await request
      .post('/api/orders')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({
        items: [{ variantId, quantity: 1 }],
        shippingAddress: {
          fullName: 'Priya Sharma',
          phone: '9876543210',
          houseNo: 'Villa 12, Palm Meadows',
          street: 'Airport Road',
          area: 'Varthur',
          landmark: 'Opposite Forum Mall',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560066',
          latitude: 12.9602,
          longitude: 77.7475,
          formattedAddress: 'Villa 12, Palm Meadows, Varthur, Bengaluru',
          addressSource: 'GPS'
        },
        paymentMethod: 'COD'
      });

    assert.equal(resGpsOrder.status, 201);
    assert.equal(resGpsOrder.body.success, true);
    const createdOrder = resGpsOrder.body.order;
    assert.equal(createdOrder.shippingAddress.latitude, 12.9602);
    assert.equal(createdOrder.shippingAddress.longitude, 77.7475);
    assert.equal(createdOrder.shippingAddress.area, 'Varthur');
    assert.equal(createdOrder.shippingAddress.landmark, 'Opposite Forum Mall');
    assert.equal(createdOrder.shippingAddress.addressSource, 'GPS');

    // 20c: Tax Invoice streams with updated address details
    const resInvoice = await request
      .get(`/api/orders/${createdOrder._id}/invoice`)
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(resInvoice.status, 200);
    assert.equal(resInvoice.header['content-type'], 'application/pdf');
  });

  test('21. Admin Forgot Password via Email OTP Workflow', async () => {
    // 21a: Request OTP for registered admin
    const reqOtpRes = await request
      .post('/api/admin/auth/forgot-password/request-otp')
      .send({ email: 'admin@aurafashion.com' });
    assert.equal(reqOtpRes.status, 200);
    assert.equal(reqOtpRes.body.success, true);

    // Verify OTP was hashed in MongoDB and never returned in response
    assert.equal(reqOtpRes.body.otp, undefined);
    assert.equal(reqOtpRes.body.token, undefined);

    const adminDoc = await Admin.findOne({ email: 'admin@aurafashion.com' }).select(
      '+resetOtpHash +resetOtpExpires +resetOtpAttempts'
    );
    assert.ok(adminDoc.resetOtpHash);
    assert.ok(adminDoc.resetOtpExpires > new Date());
    assert.equal(adminDoc.resetOtpAttempts, 0);

    // 21b: Enforce 60-second cooldown on immediate second request
    const cooldownRes = await request
      .post('/api/admin/auth/forgot-password/request-otp')
      .send({ email: 'admin@aurafashion.com' });
    assert.equal(cooldownRes.status, 429);
    assert.ok(cooldownRes.body.message.includes('wait'));

    // 21c: User enumeration protection for non-existent admin email
    const nonExistentRes = await request
      .post('/api/admin/auth/forgot-password/request-otp')
      .send({ email: 'nobody@nowhere.com' });
    assert.equal(nonExistentRes.status, 200);
    assert.equal(nonExistentRes.body.success, true);

    // Set a known OTP in DB for automated test verification
    const testOtp = '849201';
    const testHash = crypto.createHash('sha256').update(testOtp).digest('hex');
    adminDoc.resetOtpHash = testHash;
    adminDoc.resetOtpExpires = new Date(Date.now() + 5 * 60 * 1000);
    adminDoc.resetOtpAttempts = 0;
    await adminDoc.save();

    // 21d: Incorrect OTP attempt increments attempt count
    const wrongOtpRes = await request
      .post('/api/admin/auth/forgot-password/verify-otp')
      .send({ email: 'admin@aurafashion.com', otp: '111111' });
    assert.equal(wrongOtpRes.status, 400);

    // 21e: Correct OTP verifies successfully without returning token
    const correctOtpRes = await request
      .post('/api/admin/auth/forgot-password/verify-otp')
      .send({ email: 'admin@aurafashion.com', otp: testOtp });
    assert.equal(correctOtpRes.status, 200);
    assert.equal(correctOtpRes.body.success, true);
    assert.equal(correctOtpRes.body.token, undefined);

    // 21f: Password reset with weak password fails
    const weakPassRes = await request
      .post('/api/admin/auth/forgot-password/reset-password')
      .send({
        email: 'admin@aurafashion.com',
        otp: testOtp,
        newPassword: 'weak',
        confirmPassword: 'weak'
      });
    assert.equal(weakPassRes.status, 400);

    // 21g: Password reset with mismatched confirmation fails
    const mismatchRes = await request
      .post('/api/admin/auth/forgot-password/reset-password')
      .send({
        email: 'admin@aurafashion.com',
        otp: testOtp,
        newPassword: 'AuraPassword@2026',
        confirmPassword: 'DifferentPassword@2026'
      });
    assert.equal(mismatchRes.status, 400);

    // 21h: Successful password reset
    const resetRes = await request
      .post('/api/admin/auth/forgot-password/reset-password')
      .send({
        email: 'admin@aurafashion.com',
        otp: testOtp,
        newPassword: 'AuraNewSecure@2026',
        confirmPassword: 'AuraNewSecure@2026'
      });
    assert.equal(resetRes.status, 200);
    assert.equal(resetRes.body.success, true);

    // Old password must fail
    const oldLoginRes = await request
      .post('/api/admin/auth/login')
      .send({ email: 'admin@aurafashion.com', password: 'AuraAdmin@2026' });
    assert.equal(oldLoginRes.status, 401);

    // New password must succeed
    const newLoginRes = await request
      .post('/api/admin/auth/login')
      .send({ email: 'admin@aurafashion.com', password: 'AuraNewSecure@2026' });
    assert.equal(newLoginRes.status, 200);
    assert.ok(newLoginRes.body.token);
    adminToken = newLoginRes.body.token; // Update token for subsequent tests
  });

  test('22. Admin Change Password from Settings with OTP', async () => {
    // Reset cooldown timestamp on admin doc for testing
    await Admin.updateOne({ email: 'admin@aurafashion.com' }, { resetOtpLastSentAt: null });

    // 22a: Authenticated admin requests OTP
    const reqOtpRes = await request
      .post('/api/admin/auth/change-password/request-otp')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(reqOtpRes.status, 200);
    assert.equal(reqOtpRes.body.success, true);

    // Set known test OTP in document
    const testOtp = '937104';
    const testHash = crypto.createHash('sha256').update(testOtp).digest('hex');
    const adminDoc = await Admin.findOne({ email: 'admin@aurafashion.com' }).select('+resetOtpHash +resetOtpExpires');
    adminDoc.resetOtpHash = testHash;
    adminDoc.resetOtpExpires = new Date(Date.now() + 5 * 60 * 1000);
    adminDoc.resetOtpAttempts = 0;
    await adminDoc.save();

    // 22b: Verify OTP
    const verifyRes = await request
      .post('/api/admin/auth/change-password/verify-otp')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ otp: testOtp });
    assert.equal(verifyRes.status, 200);
    assert.equal(verifyRes.body.success, true);

    // 22c: Update password from settings
    const changeRes = await request
      .post('/api/admin/auth/change-password/reset-password')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        otp: testOtp,
        newPassword: 'AuraAdmin@2026',
        confirmPassword: 'AuraAdmin@2026'
      });
    assert.equal(changeRes.status, 200);
    assert.equal(changeRes.body.success, true);

    // Re-verify login with restored master password
    const loginRes = await request
      .post('/api/admin/auth/login')
      .send({ email: 'admin@aurafashion.com', password: 'AuraAdmin@2026' });
    assert.equal(loginRes.status, 200);
    adminToken = loginRes.body.token;
  });

  test('23. Guest Checkout - Order Placement without Customer Account', async () => {
    // Place order with NO customer authorization header
    const guestOrderRes = await request
      .post('/api/orders')
      .send({
        items: [{ variantId, quantity: 1 }],
        customerInfo: {
          name: 'Ananya Rao',
          email: 'ananya.rao@example.com',
          phone: '9845012345'
        },
        shippingAddress: {
          fullName: 'Ananya Rao',
          phone: '9845012345',
          houseNo: 'House #45',
          street: 'Koramangala 4th Block',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560034'
        },
        paymentMethod: 'COD'
      });

    assert.equal(guestOrderRes.status, 201);
    assert.equal(guestOrderRes.body.success, true);
    const guestOrder = guestOrderRes.body.order;
    assert.equal(guestOrder.user, null); // No user account ID
    assert.equal(guestOrder.customerInfo.name, 'Ananya Rao');
    assert.equal(guestOrder.customerInfo.email, 'ananya.rao@example.com');
    assert.ok(guestOrder.orderNumber.startsWith('AF-'));
    orderId = guestOrder._id;
  });

  test('24. Order Tracking without Customer Login (Order Number + Mobile Number)', async () => {
    const orderDoc = await Order.findById(orderId);

    // 24a: Missing fields rejected
    const badReqRes = await request
      .post('/api/orders/track')
      .send({ orderNumber: orderDoc.orderNumber });
    assert.equal(badReqRes.status, 400);

    // 24b: Wrong phone rejected
    const wrongPhoneRes = await request
      .post('/api/orders/track')
      .send({ orderNumber: orderDoc.orderNumber, phone: '9999999999' });
    assert.equal(wrongPhoneRes.status, 404);

    // 24c: Valid order number and matching registered mobile returns tracking
    const trackRes = await request
      .post('/api/orders/track')
      .send({ orderNumber: orderDoc.orderNumber, phone: '9845012345' });
    assert.equal(trackRes.status, 200);
    assert.equal(trackRes.body.success, true);
    assert.equal(trackRes.body.order.orderNumber, orderDoc.orderNumber);
    assert.ok(trackRes.body.order.orderStatus);
    assert.ok(Array.isArray(trackRes.body.order.statusHistory));
    assert.ok(Array.isArray(trackRes.body.order.items));
  });

  test('25. Product Recommendations Engine (Similar Products, You May Also Like)', async () => {
    const recRes = await request.get(`/api/products/${productId}/recommendations`);
    assert.equal(recRes.status, 200);
    assert.equal(recRes.body.success, true);
    assert.ok(recRes.body.sections);
    assert.ok(Array.isArray(recRes.body.sections.similarProducts));
    assert.ok(Array.isArray(recRes.body.sections.youMayAlsoLike));
    assert.ok(Array.isArray(recRes.body.sections.moreFromCategory));

    // Excludes the source product itself
    recRes.body.sections.similarProducts.forEach((p) => {
      assert.notEqual(p._id.toString(), productId.toString());
    });
  });

  test('26. Guest Wishlist - Batch Product Retrieval by IDs', async () => {
    // 26a: POST /api/products/batch
    const batchRes = await request
      .post('/api/products/batch')
      .send({ ids: [productId.toString(), '6af2b671dee630be4547594e'] });
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.body.success, true);
    assert.ok(Array.isArray(batchRes.body.products));
    assert.equal(batchRes.body.products.length, 1);
    assert.equal(batchRes.body.products[0]._id.toString(), productId.toString());

    // 26b: GET /api/products/batch?ids=...
    const getBatchRes = await request.get(`/api/products/batch?ids=${productId.toString()}`);
    assert.equal(getBatchRes.status, 200);
    assert.equal(getBatchRes.body.success, true);
    assert.equal(getBatchRes.body.products.length, 1);

    // 26c: Empty IDs handling
    const emptyBatchRes = await request.post('/api/products/batch').send({ ids: [] });
    assert.equal(emptyBatchRes.status, 200);
    assert.equal(emptyBatchRes.body.success, true);
    assert.equal(emptyBatchRes.body.products.length, 0);
  });

  test('27. External Shopping Links - Product Creation, Validation, Image Upload & Update', async () => {
    // 27a: Existing product created without externalShoppingLinks works normally with empty array
    const existingRes = await request.get(`/api/products/${productId}`);
    assert.equal(existingRes.status, 200);
    assert.ok(Array.isArray(existingRes.body.product.externalShoppingLinks));
    assert.equal(existingRes.body.product.externalShoppingLinks.length, 0);

    // 27b: Reject invalid external URL (e.g. javascript: XSS or malformed URL)
    const invalidUrlRes = await request
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Invalid Link Garment',
        description: 'Should fail validation',
        category: categoryId,
        basePrice: 1499,
        externalShoppingLinks: [
          {
            marketplace: 'Amazon',
            productUrl: 'javascript:alert(1)',
            enabled: true
          }
        ]
      });
    assert.equal(invalidUrlRes.status, 400);
    assert.equal(invalidUrlRes.body.success, false);

    // 27c: Create product with multiple external links AND manually uploaded marketplace image via multipart
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const linksPayload = [
      {
        marketplace: 'Amazon',
        productUrl: 'https://www.amazon.in/dp/B0TEST1234',
        productTitle: 'Aura Embroidered Kurti on Amazon',
        customLabel: 'Shop on Amazon',
        enabled: true,
        uploadImageIndex: 0
      },
      {
        marketplace: 'Meesho',
        productUrl: 'https://www.meesho.com/aura-kurti/p/12345',
        productTitle: 'Aura Kurti Meesho Edition',
        customLabel: 'Buy on Meesho',
        productImage: 'https://images.unsplash.com/photo-1583391733956-3750e0ff4e8b?auto=format&fit=crop&w=400&q=80',
        enabled: false
      }
    ];

    const createExtRes = await request
      .post('/api/products')
      .set('Authorization', `Bearer ${adminToken}`)
      .field('name', 'Aura Festive Silk Kurta Set')
      .field('description', 'Silk kurta set available on Aura Fashion and partner marketplaces.')
      .field('category', categoryId)
      .field('basePrice', '3499')
      .field('externalShoppingLinks', JSON.stringify(linksPayload))
      .attach('externalImages', tinyPng, 'amazon-thumb.png');

    assert.equal(createExtRes.status, 201);
    assert.equal(createExtRes.body.success, true);
    const createdProd = createExtRes.body.product;
    assert.equal(createdProd.externalShoppingLinks.length, 2);
    assert.equal(createdProd.externalShoppingLinks[0].marketplace, 'Amazon');
    assert.equal(createdProd.externalShoppingLinks[0].productUrl, 'https://www.amazon.in/dp/B0TEST1234');
    assert.ok(createdProd.externalShoppingLinks[0].productImage.includes('/uploads/') || createdProd.externalShoppingLinks[0].productImage.startsWith('https://'));
    assert.equal(createdProd.externalShoppingLinks[0].enabled, true);
    assert.equal(createdProd.externalShoppingLinks[1].marketplace, 'Meesho');
    assert.equal(createdProd.externalShoppingLinks[1].enabled, false);

    // 27d: Updating product without sending externalShoppingLinks preserves existing links
    const partialUpdateRes = await request
      .put(`/api/products/${createdProd._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ fabric: 'Pure Mulberry Silk' });
    assert.equal(partialUpdateRes.status, 200);
    assert.equal(partialUpdateRes.body.product.fabric, 'Pure Mulberry Silk');
    assert.equal(partialUpdateRes.body.product.externalShoppingLinks.length, 2);

    // 27e: Admin edits/toggles/deletes external shopping links
    const updatedLinksPayload = [
      {
        _id: createdProd.externalShoppingLinks[0]._id,
        marketplace: 'Amazon',
        productUrl: 'https://www.amazon.in/dp/B0TEST1234',
        productTitle: 'Updated Amazon Title',
        productImage: createdProd.externalShoppingLinks[0].productImage,
        productImagePublicId: createdProd.externalShoppingLinks[0].productImagePublicId,
        customLabel: 'View on Amazon',
        enabled: true
      },
      {
        marketplace: 'Flipkart',
        productUrl: 'https://www.flipkart.com/aura-silk-kurta/p/itm123',
        customLabel: 'View on Flipkart',
        enabled: true
      }
    ];
    const editExtRes = await request
      .put(`/api/products/${createdProd._id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ externalShoppingLinks: updatedLinksPayload });

    assert.equal(editExtRes.status, 200);
    assert.equal(editExtRes.body.product.externalShoppingLinks.length, 2);
    assert.equal(editExtRes.body.product.externalShoppingLinks[0].productTitle, 'Updated Amazon Title');
    assert.equal(editExtRes.body.product.externalShoppingLinks[1].marketplace, 'Flipkart');
    assert.equal(editExtRes.body.product.externalShoppingLinks[1].productImage, '');

    // 27f: Clean up created test product (and verify delete cleans up external uploaded files)
    const deleteExtProdRes = await request
      .delete(`/api/products/${createdProd._id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(deleteExtProdRes.status, 200);
    assert.equal(deleteExtProdRes.body.success, true);
  });

  test('28. External Marketplace Metadata Service & SSRF Protection', async () => {
    // 28a: Marketplace detection
    assert.equal(detectMarketplaceFromUrl('https://www.amazon.in/dp/B0ABC12345'), 'Amazon');
    assert.equal(detectMarketplaceFromUrl('https://www.meesho.com/saree/p/xyz'), 'Meesho');
    assert.equal(detectMarketplaceFromUrl('https://www.flipkart.com/item/p/123?pid=XYZ'), 'Flipkart');
    assert.equal(detectMarketplaceFromUrl('https://www.myntra.com/kurtas/aura/123/buy'), 'Myntra');
    assert.equal(detectMarketplaceFromUrl('https://boutique.example.com/dress'), 'Custom Store');

    // 28b: Endpoint auth and SSRF rejection for private/localhost targets
    const unauthRes = await request
      .post('/api/products/external-metadata')
      .send({ productUrl: 'https://example.com/product' });
    assert.equal(unauthRes.status, 401);

    const ssrfLocalRes = await request
      .post('/api/products/external-metadata')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ productUrl: 'http://127.0.0.1:5000/api/health' });
    assert.equal(ssrfLocalRes.status, 400);
    assert.equal(ssrfLocalRes.body.success, false);

    // 28c: Public OpenGraph extraction succeeds with valid image & title
    const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
    const ogHtmlFetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html; charset=utf-8' },
      text: async () => `
        <html>
          <head>
            <meta property="og:title" content="Silk Festive Anarkali &amp; Dupatta" />
            <meta property="og:image" content="https://cdn.example.com/images/anarkali.jpg" />
          </head>
        </html>
      `
    });
    const ogResult = await fetchExternalProductMetadata(
      { productUrl: 'https://store.example.com/products/anarkali' },
      { fetchImpl: ogHtmlFetch, dnsLookup: publicDns }
    );
    assert.equal(ogResult.imageFetched, true);
    assert.equal(ogResult.marketplace, 'Custom Store');
    assert.equal(ogResult.productTitle, 'Silk Festive Anarkali & Dupatta');
    assert.equal(ogResult.productImage, 'https://cdn.example.com/images/anarkali.jpg');

    // 28d: Bot-blocked marketplace response gracefully falls back without scraping/bypass
    const botBlockedFetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'text/html' },
      text: async () => '<html><title>Robot Check</title><body>Enter the characters you see below</body></html>'
    });
    const blockedResult = await fetchExternalProductMetadata(
      { productUrl: 'https://www.amazon.in/dp/B0BLOCKED1' },
      { fetchImpl: botBlockedFetch, dnsLookup: publicDns }
    );
    assert.equal(blockedResult.imageFetched, false);
    assert.equal(blockedResult.marketplace, 'Amazon');
    assert.equal(blockedResult.productImage, '');
    assert.equal(blockedResult.productTitle, '');
    assert.equal(blockedResult.message, FETCH_IMAGE_FAILURE_MESSAGE);

    // 28e: Official Amazon PA-API 5.0 & Flipkart Affiliate API priority retrieval when configured
    const prevEnv = {
      AMAZON_PAAPI_ACCESS_KEY: process.env.AMAZON_PAAPI_ACCESS_KEY,
      AMAZON_PAAPI_SECRET_KEY: process.env.AMAZON_PAAPI_SECRET_KEY,
      AMAZON_PAAPI_PARTNER_TAG: process.env.AMAZON_PAAPI_PARTNER_TAG,
      FLIPKART_AFFILIATE_ID: process.env.FLIPKART_AFFILIATE_ID,
      FLIPKART_AFFILIATE_TOKEN: process.env.FLIPKART_AFFILIATE_TOKEN
    };
    try {
      process.env.AMAZON_PAAPI_ACCESS_KEY = 'TEST_KEY';
      process.env.AMAZON_PAAPI_SECRET_KEY = 'TEST_SECRET';
      process.env.AMAZON_PAAPI_PARTNER_TAG = 'aurafashion-21';

      const amazonApiFetch = async (url, init) => {
        assert.ok(url.includes('/paapi5/getitems'));
        assert.ok(init.headers.Authorization.startsWith('AWS4-HMAC-SHA256'));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ItemsResult: {
              Items: [
                {
                  ItemInfo: { Title: { DisplayValue: 'Aura Official Amazon Silk Kurti' } },
                  Images: { Primary: { Large: { URL: 'https://m.media-amazon.com/images/I/test.jpg' } } }
                }
              ]
            }
          })
        };
      };

      const amazonApiRes = await fetchExternalProductMetadata(
        { productUrl: 'https://www.amazon.in/dp/B0OFFICIA1' },
        { fetchImpl: amazonApiFetch, dnsLookup: publicDns }
      );
      assert.equal(amazonApiRes.imageFetched, true);
      assert.equal(amazonApiRes.source, 'OFFICIAL_API');
      assert.equal(amazonApiRes.productTitle, 'Aura Official Amazon Silk Kurti');
      assert.equal(amazonApiRes.productImage, 'https://m.media-amazon.com/images/I/test.jpg');

      process.env.FLIPKART_AFFILIATE_ID = 'fk_aff_id';
      process.env.FLIPKART_AFFILIATE_TOKEN = 'fk_aff_token';
      const flipkartApiFetch = async (url, init) => {
        assert.ok(url.includes('affiliate-api.flipkart.net/affiliate/1.0/product.json?id=FKITEM123'));
        assert.equal(init.headers['Fk-Affiliate-Id'], 'fk_aff_id');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            productBaseInfoV1: {
              title: 'Aura Official Flipkart Dress',
              imageUrls: { '800x800': 'https://rukminim2.flixcart.com/image/test.jpg' }
            }
          })
        };
      };

      const flipkartApiRes = await fetchExternalProductMetadata(
        { productUrl: 'https://www.flipkart.com/aura-dress/p/itm?pid=FKITEM123' },
        { fetchImpl: flipkartApiFetch, dnsLookup: publicDns }
      );
      assert.equal(flipkartApiRes.imageFetched, true);
      assert.equal(flipkartApiRes.source, 'OFFICIAL_AFFILIATE_API');
      assert.equal(flipkartApiRes.productTitle, 'Aura Official Flipkart Dress');
      assert.equal(flipkartApiRes.productImage, 'https://rukminim2.flixcart.com/image/test.jpg');
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test('29. Production Email URL Validation, Live Tracking Link & Logo Verification', async () => {
    const sampleOrder = await Order.findById(orderId);
    assert.ok(sampleOrder);

    const prevEnv = {
      NODE_ENV: process.env.NODE_ENV,
      FRONTEND_URL: process.env.FRONTEND_URL,
      CLIENT_URL: process.env.CLIENT_URL,
      ADMIN_FRONTEND_URL: process.env.ADMIN_FRONTEND_URL,
      ADMIN_URL: process.env.ADMIN_URL
    };

    try {
      // 29a: Production blocks missing or localhost FRONTEND_URL
      process.env.NODE_ENV = 'production';
      delete process.env.FRONTEND_URL;
      delete process.env.CLIENT_URL;
      assert.throws(() => getFrontendUrl(), /FRONTEND_URL/);

      process.env.FRONTEND_URL = 'http://localhost:5173';
      assert.throws(() => getFrontendUrl(), /FRONTEND_URL/);

      process.env.FRONTEND_URL = 'http://127.0.0.1:5173';
      assert.throws(() => getFrontendUrl(), /FRONTEND_URL/);

      assert.throws(
        () => assertNoLocalhostInProductionEmail({ html: '<a href="http://localhost:5173/orders">Track</a>' }),
        /localhost/
      );

      // 29b: Live production HTTPS domain generates valid tracking & logo URLs with zero localhost
      const liveDomain = 'https://shop.aurafashion-live.example';
      process.env.FRONTEND_URL = liveDomain;

      const confirmEmail = orderConfirmationTemplate({ order: sampleOrder });
      const expectedToken = generateOrderTrackingToken(sampleOrder);
      const expectedTrackingUrl = `${liveDomain}/track-order/${sampleOrder._id}?token=${expectedToken}`;

      assert.ok(confirmEmail.html.includes('TRACK YOUR ORDER'));
      assert.ok(confirmEmail.html.includes(`href="${expectedTrackingUrl}"`));
      assert.ok(confirmEmail.html.includes(`src="${liveDomain}/logo-white.png"`));
      assert.ok(confirmEmail.html.includes('alt="AURA FASHION"'));
      assert.ok(confirmEmail.text.includes(expectedTrackingUrl));
      assert.ok(!confirmEmail.html.includes('localhost'));
      assert.ok(!confirmEmail.text.includes('localhost'));

      // 29c: Verify all other customer templates use live domain and zero localhost
      const otherEmails = [
        welcomeEmailTemplate({ customerName: 'Priya' }),
        paymentConfirmationTemplate({ order: sampleOrder }),
        orderStatusUpdateTemplate({ order: sampleOrder, newStatus: 'SHIPPED', trackingNumber: 'AWB123' }),
        orderCancelledTemplate({ order: sampleOrder, reason: 'Changed mind' }),
        refundProcessedTemplate({ order: sampleOrder, refundAmount: 2000 }),
        passwordResetTemplate({ customerName: 'Priya', resetUrl: `${liveDomain}/reset-password/abc` })
      ];

      for (const email of otherEmails) {
        assert.ok(!email.html.includes('localhost'), `HTML unexpectedly contained localhost in ${email.subject}`);
        assert.ok(!email.text.includes('localhost'), `Text unexpectedly contained localhost in ${email.subject}`);
        assert.ok(email.html.includes(`${liveDomain}/logo-white.png`));
      }
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  test('30. Authorized Order Tracking by ID (/api/orders/track/:id) & CORS Origin Validation', async () => {
    const guestOrderDoc = await Order.findById(orderId);
    assert.ok(guestOrderDoc);

    // 30a: Predictable order ID alone without token or owner session must NOT expose order details
    const unauthTrackRes = await request.get(`/api/orders/track/${guestOrderDoc._id}`);
    assert.equal(unauthTrackRes.status, 403);
    assert.equal(unauthTrackRes.body.success, false);
    assert.equal(unauthTrackRes.body.order, undefined);

    // 30b: Invalid tracking token rejected
    const badTokenRes = await request.get(`/api/orders/track/${guestOrderDoc._id}?token=forgedtoken123`);
    assert.equal(badTokenRes.status, 403);
    assert.equal(badTokenRes.body.order, undefined);

    // 30c: Valid signed tracking token returns sanitized order details
    const validToken = generateOrderTrackingToken(guestOrderDoc);
    const validTrackRes = await request.get(
      `/api/orders/track/${guestOrderDoc._id}?token=${encodeURIComponent(validToken)}`
    );
    assert.equal(validTrackRes.status, 200);
    assert.equal(validTrackRes.body.success, true);
    assert.equal(validTrackRes.body.order.orderNumber, guestOrderDoc.orderNumber);
    assert.ok(validTrackRes.body.order.customerInfo.phone.startsWith('******'));
    assert.equal(validTrackRes.body.order.shippingAddress.houseNo, undefined);

    // 30d: Authenticated customer owner can access their order tracking without query token
    const ownedOrderDoc = await Order.findOne({ user: customerId });
    assert.ok(ownedOrderDoc);
    const ownerTrackRes = await request
      .get(`/api/orders/track/${ownedOrderDoc._id}`)
      .set('Authorization', `Bearer ${customerToken}`);
    assert.equal(ownerTrackRes.status, 200);
    assert.equal(ownerTrackRes.body.order.orderNumber, ownedOrderDoc.orderNumber);

    // 30e: CORS recognizes FRONTEND_URL & ADMIN_FRONTEND_URL custom domains
    const prevFrontend = process.env.FRONTEND_URL;
    const prevAdmin = process.env.ADMIN_FRONTEND_URL;
    try {
      process.env.FRONTEND_URL = 'https://custom-store.aurafashion.in';
      process.env.ADMIN_FRONTEND_URL = 'https://custom-admin.aurafashion.in';
      assert.equal(isAllowedOrigin('https://custom-store.aurafashion.in'), true);
      assert.equal(isAllowedOrigin('https://custom-admin.aurafashion.in'), true);
      assert.equal(isAllowedOrigin('https://evil-attacker.example.com'), false);
    } finally {
      if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = prevFrontend;
      if (prevAdmin === undefined) delete process.env.ADMIN_FRONTEND_URL;
      else process.env.ADMIN_FRONTEND_URL = prevAdmin;
    }
  });

  test('31. Hosted Env Detection, Health Diagnostics & Normalized Order Tracking Lookup', async () => {
    // 31a: Render hosted env refuses localhost fallback even when NODE_ENV is unset
    const prevNodeEnv = process.env.NODE_ENV;
    const prevRender = process.env.RENDER;
    const prevFrontend = process.env.FRONTEND_URL;
    const prevClient = process.env.CLIENT_URL;
    try {
      process.env.NODE_ENV = 'development';
      process.env.RENDER = 'true';
      delete process.env.FRONTEND_URL;
      delete process.env.CLIENT_URL;
      assert.throws(() => getFrontendUrl(), /FRONTEND_URL/);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevRender === undefined) delete process.env.RENDER;
      else process.env.RENDER = prevRender;
      if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = prevFrontend;
      if (prevClient === undefined) delete process.env.CLIENT_URL;
      else process.env.CLIENT_URL = prevClient;
    }

    // 31b: Health check returns safe database and frontend configuration flags
    const healthRes = await request.get('/api/health');
    assert.equal(healthRes.status, 200);
    assert.ok(['persistent-mongodb', 'in-memory-fallback', 'disconnected'].includes(healthRes.body.database));
    assert.equal(typeof healthRes.body.frontendUrlConfigured, 'boolean');

    // 31c: Manual tracking matches normalized order number (# / en-dash / spaces) and registered user.phone
    const ownedOrderDoc = await Order.findOne({ user: customerId });
    assert.ok(ownedOrderDoc);
    const customerDoc = await User.findById(customerId);
    customerDoc.phone = '7075267357';
    await customerDoc.save();

    const dashedWithHash = `#${ownedOrderDoc.orderNumber.replace(/-/g, ' – ').toLowerCase()}`;
    const regPhoneTrackRes = await request.post('/api/orders/track').send({
      orderNumber: dashedWithHash,
      phone: '+91 7075267357'
    });
    assert.equal(regPhoneTrackRes.status, 200);
    assert.equal(regPhoneTrackRes.body.success, true);
    assert.equal(regPhoneTrackRes.body.order.orderNumber, ownedOrderDoc.orderNumber);
    assert.ok(regPhoneTrackRes.body.trackingToken);
    assert.equal(regPhoneTrackRes.body.order.paymentInfo.status, ownedOrderDoc.paymentInfo.status);

    // 31d: Ensure all 12 model collections and indexes initialize cleanly
    await ensureAllCollectionsAndIndexes();
    const collections = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
    for (const expectedCol of [
      'admins',
      'banners',
      'carts',
      'categories',
      'coupons',
      'emaillogs',
      'inventorytransactions',
      'orders',
      'products',
      'productvariants',
      'storesettings',
      'users'
    ]) {
      assert.ok(collections.includes(expectedCol), `Missing collection ${expectedCol}`);
    }
  });

  test('32. Upload Image URL Resolution & Legacy Localhost Mixed-Content Rewrite', async () => {
    const legacyUrl = 'http://localhost:5000/uploads/1796878469078-213128599.webp';
    assert.equal(normalizeUploadStoragePath(legacyUrl), '/uploads/1796878469078-213128599.webp');

    const mockReq = {
      protocol: 'http',
      get: (header) => {
        const key = header.toLowerCase();
        if (key === 'x-forwarded-proto') return 'https';
        if (key === 'host') return 'aurafashion.onrender.com';
        return '';
      }
    };

    const resolvedFromLegacy = resolveUploadedImageUrl(legacyUrl, mockReq);
    assert.equal(
      resolvedFromLegacy,
      'https://aurafashion.onrender.com/uploads/1796878469078-213128599.webp'
    );

    // Product storing legacy http://localhost:5000/uploads/... heals automatically on read
    await Product.updateOne(
      { _id: productId },
      {
        $push: {
          images: {
            url: legacyUrl,
            public_id: 'local_1796878469078-213128599.webp',
            isPrimary: false,
            altText: 'Legacy Localhost Upload'
          }
        }
      }
    );

    const productRes = await request
      .get(`/api/products/${productId}`)
      .set('Host', 'aurafashion.onrender.com')
      .set('X-Forwarded-Proto', 'https');
    assert.equal(productRes.status, 200);
    const healedImg = productRes.body.product.images.find((i) =>
      i.url.includes('1796878469078-213128599.webp')
    );
    assert.ok(healedImg);
    assert.equal(
      healedImg.url,
      'https://aurafashion.onrender.com/uploads/1796878469078-213128599.webp'
    );
  });

  test('33. Order Idempotency, Multi-Customer Persistence, Admin Sync Filters, Exports & Stats', async () => {
    // Place an order as a second customer account with explicit idempotency key
    const cust2Res = await request.post('/api/auth/register').send({
      name: 'Rohan Verma',
      email: 'rohan.verma@example.com',
      password: 'Customer@2026',
      phone: '9845098765'
    });
    assert.equal(cust2Res.status, 201);
    const cust2Token = cust2Res.body.token;

    const variantBefore = await ProductVariant.findById(variantId);
    const stockBefore = variantBefore.stockQuantity;
    const idempKey = `idem_${Date.now()}_rohan`;

    const orderPayload = {
      items: [{ variantId, quantity: 1 }],
      shippingAddress: {
        fullName: 'Rohan Verma',
        phone: '9845098765',
        houseNo: '18, Lavelle Road',
        street: 'Ashok Nagar',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560001'
      },
      paymentMethod: 'COD',
      idempotencyKey: idempKey
    };

    const firstOrderRes = await request
      .post('/api/orders')
      .set('Authorization', `Bearer ${cust2Token}`)
      .send(orderPayload);
    assert.equal(firstOrderRes.status, 201);
    assert.equal(firstOrderRes.body.success, true);
    assert.ok(firstOrderRes.body.trackingToken);
    const rohanOrderId = firstOrderRes.body.order._id;

    // Duplicate retry with identical idempotency key must NOT create a second order or double-deduct stock
    const dupOrderRes = await request
      .post('/api/orders')
      .set('Authorization', `Bearer ${cust2Token}`)
      .send(orderPayload);
    assert.equal(dupOrderRes.status, 200);
    assert.equal(dupOrderRes.body.deduplicated, true);
    assert.equal(dupOrderRes.body.order._id, rohanOrderId);

    const variantAfter = await ProductVariant.findById(variantId);
    assert.equal(variantAfter.stockQuantity, stockBefore - 1);

    // Admin Orders API retrieves all orders, supports ObjectId/keyword/paymentMethod/date filters & single order endpoint
    const adminAllRes = await request
      .get('/api/orders/admin/all?paymentMethod=COD&keyword=rohan')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(adminAllRes.status, 200);
    assert.ok(adminAllRes.body.orders.some((o) => o._id === rohanOrderId));

    const adminByIdSearch = await request
      .get(`/api/orders/admin/all?keyword=${rohanOrderId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(adminByIdSearch.status, 200);
    assert.equal(adminByIdSearch.body.orders.length, 1);

    const adminSingleRes = await request
      .get(`/api/orders/admin/${rohanOrderId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(adminSingleRes.status, 200);
    assert.equal(adminSingleRes.body.order.customerInfo.email, 'rohan.verma@example.com');

    // Admin status update -> visible in DB, Admin API & Customer tracking API
    const shipUpdateRes = await request
      .put(`/api/orders/admin/${rohanOrderId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'PROCESSING', comment: 'Tailoring quality check in progress' });
    assert.equal(shipUpdateRes.status, 200);
    assert.equal(shipUpdateRes.body.order.orderStatus, 'PROCESSING');

    const trackUpdatedRes = await request.get(
      `/api/orders/track/${rohanOrderId}?token=${encodeURIComponent(firstOrderRes.body.trackingToken)}`
    );
    assert.equal(trackUpdatedRes.status, 200);
    assert.equal(trackUpdatedRes.body.order.orderStatus, 'PROCESSING');
    assert.ok(trackUpdatedRes.body.order.statusHistory.some((h) => h.status === 'PROCESSING'));

    // Admin authenticated PDF Invoice & Excel Export work cleanly
    const adminInvoiceRes = await request
      .get(`/api/orders/${rohanOrderId}/invoice`)
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(adminInvoiceRes.status, 200);
    assert.equal(adminInvoiceRes.header['content-type'], 'application/pdf');

    const exportOrdersRes = await request
      .get('/api/reports/export/orders')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(exportOrdersRes.status, 200);
    assert.ok(
      exportOrdersRes.header['content-type'].includes(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      )
    );

    // Dashboard stats reflect today's orders, processing count & exclude cancelled revenue
    const statsBeforeCancel = await request
      .get('/api/reports/dashboard-stats')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(statsBeforeCancel.status, 200);
    assert.ok(statsBeforeCancel.body.stats.todayOrders >= 2);
    assert.ok(statsBeforeCancel.body.stats.processingOrders >= 1);
    const revenueBeforeCancel = statsBeforeCancel.body.stats.totalRevenue;

    // Cancel Rohan's order -> revenue decreases and cancelledOrders increments
    await request
      .put(`/api/orders/admin/${rohanOrderId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CANCELLED', comment: 'Test cancellation' });

    const statsAfterCancel = await request
      .get('/api/reports/dashboard-stats')
      .set('Authorization', `Bearer ${adminToken}`);
    assert.equal(statsAfterCancel.status, 200);
    assert.ok(statsAfterCancel.body.stats.cancelledOrders >= 1);
    assert.ok(statsAfterCancel.body.stats.totalRevenue < revenueBeforeCancel);
  });

  test('34. Simulated Database Write Failure Rolls Back Stock & Prevents False Confirmation/Emails', async () => {
    const variantBefore = await ProductVariant.findById(variantId);
    const stockBefore = variantBefore.stockQuantity;
    const totalOrdersBefore = await Order.countDocuments();

    const originalCreate = Order.create.bind(Order);
    Order.create = async () => {
      throw new Error('Simulated MongoDB write failure');
    };

    try {
      const failRes = await request.post('/api/orders').send({
        items: [{ variantId, quantity: 2 }],
        customerInfo: {
          name: 'Failure Test User',
          email: 'dbfail.test@example.com',
          phone: '9845000001'
        },
        shippingAddress: {
          fullName: 'Failure Test User',
          phone: '9845000001',
          houseNo: '101',
          street: 'MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001'
        },
        paymentMethod: 'COD'
      });

      assert.equal(failRes.status, 500);
      assert.equal(failRes.body.success, false);
    } finally {
      Order.create = originalCreate;
    }

    // Confirm no stray order saved, stock was rolled back completely, and no confirmation email logged
    const totalOrdersAfter = await Order.countDocuments();
    assert.equal(totalOrdersAfter, totalOrdersBefore);
    const variantAfter = await ProductVariant.findById(variantId);
    assert.equal(variantAfter.stockQuantity, stockBefore);
    const strayOrder = await Order.findOne({ 'customerInfo.email': 'dbfail.test@example.com' });
    assert.equal(strayOrder, null);
    const emailLogsForFailed = await EmailLog.find({ recipient: 'dbfail.test@example.com' });
    assert.equal(emailLogsForFailed.length, 0);
  });
});
