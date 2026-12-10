import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import ProductVariant from '../models/ProductVariant.js';
import InventoryTransaction from '../models/InventoryTransaction.js';
import StoreSettings from '../models/StoreSettings.js';
import Coupon from '../models/Coupon.js';
import Cart from '../models/Cart.js';
import { getRazorpayInstance, verifyRazorpaySignature } from '../config/razorpay.js';
import { getIO } from '../sockets/socketHandler.js';
import { generateOrderTrackingToken, verifyOrderTrackingToken } from '../utils/orderTrackingToken.js';
import { getDatabaseStatus } from '../config/db.js';
import {
  isHostedProductionEnv,
  normalizeUploadStoragePath,
  resolveUploadedImageUrl
} from '../config/urls.js';
import PDFDocument from 'pdfkit';
import {
  sendOrderConfirmationEmail,
  sendPaymentConfirmationEmail,
  sendOrderStatusUpdateEmail,
  sendOrderCancelledEmail,
  sendRefundProcessedEmail,
  sendAdminNewOrderAlert,
  sendAdminLowStockAlert,
  sendAdminOrderCancelledAlert
} from '../services/emailService.js';

// Helper to generate unique human-readable order number: AF-YYYYMMDD-XXXX
const generateOrderNumber = (wide = false) => {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomStr = wide ? crypto.randomInt(100000, 1000000) : crypto.randomInt(1000, 10000);
  return `AF-${dateStr}-${randomStr}`;
};

const formatOrderForResponse = (orderDoc, req = null) => {
  if (!orderDoc) return null;
  const o = orderDoc.toObject ? orderDoc.toObject() : { ...orderDoc };
  if (Array.isArray(o.items)) {
    o.items = o.items.map((item) => ({
      ...item,
      productImage: resolveUploadedImageUrl(item.productImage, req, item.productImage || '')
    }));
  }
  return o;
};

// @desc    Create new order (with stock locking & Razorpay/COD checkout, Guest-friendly)
// @route   POST /api/orders
// @access  Public / Optional Customer
export const createOrder = async (req, res, next) => {
  try {
    // Ensure persistent database readiness before accepting any order
    if (
      mongoose.connection.readyState !== 1 ||
      (isHostedProductionEnv() && getDatabaseStatus().mode === 'in-memory-fallback')
    ) {
      return res.status(503).json({
        success: false,
        message:
          'Order service is temporarily unavailable because the primary database is not connected. Please try again shortly.'
      });
    }

    const { items, customerInfo, shippingAddress, paymentMethod, couponCode } = req.body;
    const rawIdempotencyKey = req.body?.idempotencyKey || req.get('x-idempotency-key') || '';
    const cleanIdempotencyKey =
      typeof rawIdempotencyKey === 'string' && rawIdempotencyKey.trim()
        ? rawIdempotencyKey.trim().slice(0, 120)
        : undefined;

    if (cleanIdempotencyKey) {
      const existingOrder = await Order.findOne({ idempotencyKey: cleanIdempotencyKey });
      if (existingOrder) {
        return res.status(200).json({
          success: true,
          deduplicated: true,
          order: formatOrderForResponse(existingOrder, req),
          trackingToken: generateOrderTrackingToken(existingOrder),
          razorpayOrder: null,
          razorpayKey: process.env.RAZORPAY_KEY_ID || 'rzp_test_AURAFASHION123'
        });
      }
    }

    if (!items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ success: false, message: 'Your order must contain at least one item' });
    }

    if (!shippingAddress || !shippingAddress.fullName || !shippingAddress.phone || !shippingAddress.houseNo || !shippingAddress.street || !shippingAddress.city || !shippingAddress.pincode) {
      return res.status(400).json({ success: false, message: 'Please provide a complete delivery address (Full Name, Phone, House/Flat, Street, City, and PIN code are required).' });
    }

    // Resolve customer contact details (guest checkout form or shipping address or user profile)
    const customerName = (customerInfo?.name || shippingAddress.fullName || req.user?.name || '').trim();
    const customerEmail = (customerInfo?.email || shippingAddress.email || req.user?.email || '').trim().toLowerCase();
    const customerPhone = (customerInfo?.phone || shippingAddress.phone || req.user?.phone || '').toString().trim();

    if (!customerName) {
      return res.status(400).json({ success: false, message: 'Customer full name is required.' });
    }

    if (!customerEmail || !customerEmail.includes('@')) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address for order confirmation and tracking updates.' });
    }

    const cleanCustomerPhone = customerPhone.replace(/\D/g, '');
    if (cleanCustomerPhone.length < 10) {
      return res.status(400).json({ success: false, message: 'Please provide a valid 10-digit mobile number for delivery coordination.' });
    }

    const cleanPincode = shippingAddress.pincode.toString().trim();
    if (cleanPincode.length < 5 || cleanPincode.length > 10) {
      return res.status(400).json({ success: false, message: 'Please provide a valid PIN code.' });
    }

    const cleanPhone = shippingAddress.phone.toString().replace(/\D/g, '');
    if (cleanPhone.length < 10) {
      return res.status(400).json({ success: false, message: 'Please provide a valid 10-digit mobile number.' });
    }

    let lat = null;
    let lng = null;
    if (shippingAddress.latitude !== undefined && shippingAddress.latitude !== null && shippingAddress.latitude !== '') {
      const parsedLat = parseFloat(shippingAddress.latitude);
      if (!isNaN(parsedLat) && parsedLat >= -90 && parsedLat <= 90) {
        lat = parsedLat;
      }
    }
    if (shippingAddress.longitude !== undefined && shippingAddress.longitude !== null && shippingAddress.longitude !== '') {
      const parsedLng = parseFloat(shippingAddress.longitude);
      if (!isNaN(parsedLng) && parsedLng >= -180 && parsedLng <= 180) {
        lng = parsedLng;
      }
    }

    if (!['RAZORPAY', 'COD'].includes(paymentMethod)) {
      return res.status(400).json({ success: false, message: 'Invalid payment method' });
    }

    // Load store settings for delivery rules
    const settings = (await StoreSettings.findOne()) || {
      deliveryCharge: 99,
      freeDeliveryThreshold: 1499,
      codAvailable: true
    };

    if (paymentMethod === 'COD' && !settings.codAvailable) {
      return res.status(400).json({ success: false, message: 'Cash on Delivery is currently unavailable' });
    }

    // Server-side validation of products, variants, verified prices, and stock
    let itemsTotal = 0;
    const validatedOrderItems = [];
    const stockDeltasToApply = [];

    for (const item of items) {
      const variant = await ProductVariant.findById(item.variantId).populate('product');
      if (!variant || !variant.isActive || !variant.product || !variant.product.isActive) {
        return res.status(400).json({
          success: false,
          message: `One of the items in your order is no longer available.`
        });
      }

      const qty = parseInt(item.quantity, 10);
      if (qty <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid item quantity' });
      }

      if (variant.stockQuantity < qty) {
        return res.status(400).json({
          success: false,
          message: `Insufficient stock for ${variant.product.name} (${variant.color}, ${variant.size}). Available: ${variant.stockQuantity}`
        });
      }

      const unitPrice =
        (variant.product.discountPrice !== null && variant.product.discountPrice !== undefined
          ? variant.product.discountPrice
          : variant.product.basePrice) + (variant.additionalPrice || 0);

      const subtotal = unitPrice * qty;
      itemsTotal += subtotal;

      const primaryImage =
        variant.product.images.find((img) => img.isPrimary)?.url ||
        variant.product.images[0]?.url ||
        '';

      validatedOrderItems.push({
        product: variant.product._id,
        variant: variant._id,
        productName: variant.product.name,
        productImage: normalizeUploadStoragePath(primaryImage),
        size: variant.size,
        color: variant.color,
        sku: variant.sku,
        price: unitPrice,
        quantity: qty,
        subtotal
      });

      stockDeltasToApply.push({
        variant,
        qty
      });
    }

    // Calculate delivery charge
    let deliveryCharge = itemsTotal >= settings.freeDeliveryThreshold ? 0 : settings.deliveryCharge;
    if (paymentMethod === 'COD' && settings.codExtraCharge) {
      deliveryCharge += settings.codExtraCharge;
    }

    // Coupon verification
    let discountAmount = 0;
    let appliedCoupon = null;
    if (couponCode) {
      const coupon = await Coupon.findOne({
        code: couponCode.toUpperCase(),
        isActive: true,
        expiryDate: { $gte: new Date() }
      });

      if (coupon && itemsTotal >= (coupon.minOrderValue || 0)) {
        if (coupon.discountType === 'PERCENTAGE') {
          discountAmount = (itemsTotal * coupon.discountValue) / 100;
          if (coupon.maxDiscountAmount) {
            discountAmount = Math.min(discountAmount, coupon.maxDiscountAmount);
          }
        } else {
          discountAmount = Math.min(coupon.discountValue, itemsTotal);
        }
        appliedCoupon = coupon;
      }
    }

    const grandTotal = Math.max(0, itemsTotal + deliveryCharge - discountAmount);
    let orderNumber = generateOrderNumber();

    // Order status initialization
    const initialStatus = paymentMethod === 'COD' ? 'CONFIRMED' : 'PENDING';
    const statusHistory = [
      {
        status: initialStatus,
        timestamp: new Date(),
        comment: paymentMethod === 'COD' ? 'Order placed with Cash on Delivery' : 'Order initialized awaiting payment',
        updatedBy: req.user?.name || customerName
      }
    ];

    let razorpayOrderDetails = null;
    let razorpayOrderId = '';

    // Initialize Razorpay order if online payment
    if (paymentMethod === 'RAZORPAY') {
      const razorpay = getRazorpayInstance();
      if (razorpay) {
        try {
          const rzpOrder = await razorpay.orders.create({
            amount: Math.round(grandTotal * 100), // amount in paise
            currency: 'INR',
            receipt: orderNumber,
            notes: {
              customerEmail,
              customerPhone: cleanCustomerPhone
            }
          });
          razorpayOrderId = rzpOrder.id;
          razorpayOrderDetails = rzpOrder;
        } catch (rzpErr) {
          console.error('[Razorpay Order Creation Error]:', rzpErr);
          // Allow fallback/sandbox handling if test credentials
          razorpayOrderId = `test_order_${Date.now()}`;
        }
      } else {
        // Fallback for demo/testing without credentials
        razorpayOrderId = `test_order_${Date.now()}`;
      }
    }

    // Atomic stock deduction & coupon tracking with full rollback on DB write failure
    const appliedDeltas = [];
    const createdTxIds = [];
    let couponIncremented = false;

    const rollbackInventoryAndCoupon = async () => {
      for (const applied of appliedDeltas) {
        try {
          await ProductVariant.findByIdAndUpdate(applied.variantId, {
            $inc: { stockQuantity: applied.qty }
          });
        } catch (rbErr) {
          console.error('[Stock Rollback Error]:', rbErr.message);
        }
      }
      if (createdTxIds.length > 0) {
        try {
          await InventoryTransaction.deleteMany({ _id: { $in: createdTxIds } });
        } catch (txErr) {
          console.error('[InventoryTx Rollback Error]:', txErr.message);
        }
      }
      if (couponIncremented && appliedCoupon?._id) {
        try {
          await Coupon.findByIdAndUpdate(appliedCoupon._id, { $inc: { usedCount: -1 } });
        } catch (cpErr) {
          console.error('[Coupon Rollback Error]:', cpErr.message);
        }
      }
    };

    let order = null;
    try {
      for (const { variant, qty } of stockDeltasToApply) {
        const updatedVariant = await ProductVariant.findOneAndUpdate(
          { _id: variant._id, stockQuantity: { $gte: qty }, isActive: true },
          { $inc: { stockQuantity: -qty } },
          { new: true }
        );

        if (!updatedVariant) {
          const stockErr = new Error(
            `Insufficient stock for ${variant.product.name} (${variant.color}, ${variant.size}).`
          );
          stockErr.statusCode = 400;
          throw stockErr;
        }

        variant.stockQuantity = updatedVariant.stockQuantity;
        appliedDeltas.push({ variantId: variant._id, qty });

        const tx = await InventoryTransaction.create({
          product: variant.product._id,
          variant: variant._id,
          sku: variant.sku,
          type: 'PURCHASE',
          quantityDelta: -qty,
          previousStock: updatedVariant.stockQuantity + qty,
          newStock: updatedVariant.stockQuantity,
          reason: `Order ${orderNumber}`,
          performedBy: req.user?.name || customerName
        });
        createdTxIds.push(tx._id);
      }

      if (appliedCoupon) {
        await Coupon.findByIdAndUpdate(appliedCoupon._id, { $inc: { usedCount: 1 } });
        couponIncremented = true;
      }

      const orderPayload = {
        orderNumber,
        user: req.user ? req.user._id : null,
        customerInfo: {
          name: customerName,
          email: customerEmail,
          phone: cleanCustomerPhone
        },
        shippingAddress: {
          fullName: shippingAddress.fullName.trim(),
          phone: cleanCustomerPhone,
          houseNo: shippingAddress.houseNo.trim(),
          street: shippingAddress.street.trim(),
          area: (shippingAddress.area || '').trim(),
          landmark: (shippingAddress.landmark || '').trim(),
          city: shippingAddress.city.trim(),
          state: shippingAddress.state ? shippingAddress.state.trim() : 'Karnataka',
          pincode: cleanPincode,
          deliveryInstructions: shippingAddress.deliveryInstructions || '',
          latitude: lat,
          longitude: lng,
          formattedAddress: shippingAddress.formattedAddress || '',
          addressSource: ['GPS', 'MANUAL', 'MAP_PICKER'].includes(shippingAddress.addressSource)
            ? shippingAddress.addressSource
            : lat && lng
            ? 'GPS'
            : 'MANUAL'
        },
        items: validatedOrderItems,
        pricing: {
          itemsTotal,
          deliveryCharge,
          couponCode: appliedCoupon ? appliedCoupon.code : null,
          discountAmount,
          grandTotal
        },
        paymentMethod,
        paymentInfo: {
          razorpayOrderId,
          status: 'PENDING'
        },
        orderStatus: initialStatus,
        statusHistory,
        ...(cleanIdempotencyKey ? { idempotencyKey: cleanIdempotencyKey } : {})
      };

      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          order = await Order.create(orderPayload);
          break;
        } catch (createErr) {
          const isOrderNumCollision =
            createErr?.code === 11000 &&
            createErr?.keyPattern &&
            Object.prototype.hasOwnProperty.call(createErr.keyPattern, 'orderNumber');
          if (isOrderNumCollision && attempt < 2) {
            orderNumber = generateOrderNumber(true);
            orderPayload.orderNumber = orderNumber;
            continue;
          }
          const isIdempotencyCollision =
            createErr?.code === 11000 &&
            cleanIdempotencyKey &&
            createErr?.keyPattern &&
            Object.prototype.hasOwnProperty.call(createErr.keyPattern, 'idempotencyKey');
          if (isIdempotencyCollision) {
            const existingOrder = await Order.findOne({ idempotencyKey: cleanIdempotencyKey });
            if (existingOrder) {
              await rollbackInventoryAndCoupon();
              return res.status(200).json({
                success: true,
                deduplicated: true,
                order: formatOrderForResponse(existingOrder, req),
                trackingToken: generateOrderTrackingToken(existingOrder),
                razorpayOrder: null,
                razorpayKey: process.env.RAZORPAY_KEY_ID || 'rzp_test_AURAFASHION123'
              });
            }
          }
          throw createErr;
        }
      }
    } catch (persistErr) {
      await rollbackInventoryAndCoupon();
      if (persistErr?.statusCode) {
        res.status(persistErr.statusCode);
      }
      throw persistErr;
    }

    if (!order || !order._id) {
      await rollbackInventoryAndCoupon();
      return res.status(500).json({
        success: false,
        message: 'Failed to persist order in database. No charges or confirmation were recorded.'
      });
    }

    // Clear user cart in DB ONLY after database confirms order persistence
    if (req.user) {
      await Cart.findOneAndUpdate({ user: req.user._id }, { items: [], coupon: null });
    }

    // Real-time broadcast to Admin room via Socket.IO
    try {
      const io = getIO();
      if (io) {
        io.to('admin_room').emit('new_order', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          customerName: order.customerInfo.name,
          customerEmail: order.customerInfo.email,
          grandTotal: order.pricing.grandTotal,
          paymentMethod: order.paymentMethod,
          orderStatus: order.orderStatus,
          itemsCount: order.items.length,
          createdAt: order.createdAt
        });
      }
    } catch (socketErr) {
      console.warn('[Socket Error]:', socketErr.message);
    }

    // Trigger confirmation email ONLY after database confirmed order creation
    try {
      sendOrderConfirmationEmail(order).catch((e) => console.warn('[Email Warning]:', e.message));
      sendAdminNewOrderAlert(order).catch((e) => console.warn('[Email Warning]:', e.message));

      // Check for low inventory stock threshold
      for (const { variant } of stockDeltasToApply) {
        if (variant.stockQuantity <= 5) {
          sendAdminLowStockAlert({
            product: variant.product,
            variant,
            currentStock: variant.stockQuantity
          }).catch((e) => console.warn('[Low Stock Alert Warning]:', e.message));
        }
      }
    } catch (emailErr) {
      console.warn('[Email Dispatch Warning]:', emailErr.message);
    }

    res.status(201).json({
      success: true,
      order: formatOrderForResponse(order, req),
      trackingToken: generateOrderTrackingToken(order),
      razorpayOrder: razorpayOrderDetails,
      razorpayKey: process.env.RAZORPAY_KEY_ID || 'rzp_test_AURAFASHION123'
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Verify Razorpay online payment signature (Guest & Customer friendly)
// @route   POST /api/orders/:id/verify-payment
// @access  Public
export const verifyPayment = async (req, res, next) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    
    // Allow lookup by ID for guest or customer
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (req.user && order.user && order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Unauthorized access to order' });
    }

    let isValid = false;
    try {
      isValid = verifyRazorpaySignature({
        order_id: razorpay_order_id,
        payment_id: razorpay_payment_id,
        signature: razorpay_signature
      });
    } catch (sigErr) {
      // In development mode with dummy keys, allow verification if flagged
      if (process.env.NODE_ENV !== 'production' && razorpay_payment_id) {
        isValid = true;
      }
    }

    if (!isValid) {
      order.paymentInfo.status = 'FAILED';
      await order.save();
      return res.status(400).json({ success: false, message: 'Payment verification failed' });
    }

    order.paymentInfo.razorpayOrderId = razorpay_order_id;
    order.paymentInfo.razorpayPaymentId = razorpay_payment_id;
    order.paymentInfo.razorpaySignature = razorpay_signature;
    order.paymentInfo.status = 'COMPLETED';
    order.paymentInfo.paidAt = new Date();
    order.orderStatus = 'CONFIRMED';
    order.statusHistory.push({
      status: 'CONFIRMED',
      timestamp: new Date(),
      comment: `Payment received successfully via Razorpay (Txn: ${razorpay_payment_id})`,
      updatedBy: 'Razorpay Webhook/Verification'
    });

    await order.save();

    // Broadcast to Admin and Customer rooms
    try {
      const io = getIO();
      if (io) {
        io.to('admin_room').emit('order_status_updated', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          orderStatus: order.orderStatus,
          paymentStatus: order.paymentInfo.status
        });
        io.to(`order_${order._id}`).emit('status_change', {
          orderId: order._id,
          status: order.orderStatus,
          paymentStatus: order.paymentInfo.status
        });
      }
    } catch (e) {}

    // Dispatch payment confirmation email
    sendPaymentConfirmationEmail(order).catch((e) => console.warn('[Payment Email Warning]:', e.message));

    res.json({
      success: true,
      message: 'Payment verified and order confirmed successfully',
      order: formatOrderForResponse(order, req),
      trackingToken: generateOrderTrackingToken(order)
    });
  } catch (error) {
    next(error);
  }
};

const formatTrackedOrderProjection = (order, req = null) => ({
  _id: order._id,
  orderNumber: order.orderNumber,
  createdAt: order.createdAt,
  orderStatus: order.orderStatus,
  statusHistory: order.statusHistory,
  trackingNumber: order.trackingNumber,
  paymentMethod: order.paymentMethod,
  paymentStatus: order.paymentInfo?.status,
  paymentInfo: {
    status: order.paymentInfo?.status
  },
  customerInfo: {
    name: order.customerInfo?.name,
    phone: order.customerInfo?.phone ? `******${order.customerInfo.phone.slice(-4)}` : ''
  },
  shippingAddress: {
    fullName: order.shippingAddress?.fullName,
    city: order.shippingAddress?.city,
    state: order.shippingAddress?.state,
    pincode: order.shippingAddress?.pincode,
    addressSource: order.shippingAddress?.addressSource
  },
  items: Array.isArray(order.items)
    ? order.items.map((item) => {
        const i = item.toObject ? item.toObject() : { ...item };
        return {
          ...i,
          productImage: resolveUploadedImageUrl(i.productImage, req, i.productImage || '')
        };
      })
    : [],
  pricing: order.pricing
});

const escapeRegex = (str = '') => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeOrderNumberInput = (raw = '') =>
  raw
    .toString()
    .trim()
    .replace(/^#+/, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, '')
    .toUpperCase();

const extractLast10Digits = (raw = '') => raw.toString().replace(/\D/g, '').slice(-10);

// @desc    Track order without customer login (Order Number + Registered Mobile)
// @route   POST /api/orders/track
// @access  Public
export const trackOrder = async (req, res, next) => {
  try {
    const { orderNumber, phone } = req.body;

    if (!orderNumber || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both your Order Number and registered Mobile Number.'
      });
    }

    const cleanOrderNumber = normalizeOrderNumberInput(orderNumber);
    const cleanInputPhone = extractLast10Digits(phone);

    if (!cleanOrderNumber || cleanInputPhone.length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid Order Number and 10-digit mobile number.'
      });
    }

    const order = await Order.findOne({
      orderNumber: { $regex: new RegExp(`^${escapeRegex(cleanOrderNumber)}$`, 'i') }
    }).populate('user', 'phone');

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'No order found matching the provided order number and mobile number.'
      });
    }

    const candidatePhones = [
      order.customerInfo?.phone,
      order.shippingAddress?.phone,
      order.user?.phone
    ]
      .map(extractLast10Digits)
      .filter((digits) => digits.length === 10);

    if (!candidatePhones.includes(cleanInputPhone)) {
      return res.status(404).json({
        success: false,
        message: 'No order found matching the provided order number and mobile number.'
      });
    }

    return res.status(200).json({
      success: true,
      trackingToken: generateOrderTrackingToken(order),
      order: formatTrackedOrderProjection(order, req)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Track order via direct signed email link or authenticated owner
// @route   GET /api/orders/track/:id
// @access  Public with valid signed token, or authenticated order owner
export const trackOrderById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const token = typeof req.query.token === 'string' ? req.query.token : '';

    if (!/^[0-9a-fA-F]{24}$/.test(id)) {
      return res.status(400).json({
        success: false,
        requiresVerification: true,
        message: 'Invalid order tracking reference.'
      });
    }

    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found.'
      });
    }

    const hasValidToken = verifyOrderTrackingToken(order, token);
    const isOrderOwner = Boolean(
      req.user && order.user && order.user.toString() === req.user._id.toString()
    );

    if (!hasValidToken && !isOrderOwner) {
      return res.status(403).json({
        success: false,
        requiresVerification: true,
        message: 'Verification required. Please enter your Order Number and registered mobile number to track this order.'
      });
    }

    return res.status(200).json({
      success: true,
      order: formatTrackedOrderProjection(order, req)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get customer's orders
// @route   GET /api/orders/my-orders
// @access  Private (Customer)
export const getMyOrders = async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(200).json({ success: true, count: 0, orders: [] });
    }
    const orders = await Order.find({ user: req.user._id }).sort({ createdAt: -1 });
    res.json({
      success: true,
      count: orders.length,
      orders: orders.map((o) => formatOrderForResponse(o, req))
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Get single order details
// @route   GET /api/orders/:id
// @access  Public / Optional Auth
export const getOrderById = async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (req.user && order.user && order.user.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    }

    res.json({
      success: true,
      order: formatOrderForResponse(order, req),
      trackingToken: generateOrderTrackingToken(order)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Customer cancel eligible order
// @route   PUT /api/orders/:id/cancel
// @access  Private (Customer)
export const cancelMyOrder = async (req, res, next) => {
  try {
    const { reason } = req.body;
    const order = await Order.findOne({ _id: req.params.id, user: req.user._id });

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    // Only allow cancellation if order is PENDING or CONFIRMED
    if (!['PENDING', 'CONFIRMED'].includes(order.orderStatus)) {
      return res.status(400).json({
        success: false,
        message: `Order cannot be cancelled in '${order.orderStatus}' status. Please contact customer support.`
      });
    }

    order.orderStatus = 'CANCELLED';
    order.statusHistory.push({
      status: 'CANCELLED',
      timestamp: new Date(),
      comment: reason ? `Cancelled by customer: ${reason}` : 'Cancelled by customer',
      updatedBy: req.user.name
    });

    // Restock items
    for (const item of order.items) {
      const variant = await ProductVariant.findById(item.variant);
      if (variant) {
        const prevStock = variant.stockQuantity;
        variant.stockQuantity = prevStock + item.quantity;
        await variant.save();

        await InventoryTransaction.create({
          product: variant.product,
          variant: variant._id,
          sku: variant.sku,
          type: 'CANCELLED_RETURN',
          quantityDelta: item.quantity,
          previousStock: prevStock,
          newStock: variant.stockQuantity,
          reason: `Restock from cancelled order ${order.orderNumber}`,
          performedBy: req.user.name
        });
      }
    }

    await order.save();

    try {
      const io = getIO();
      if (io) {
        io.to(`order_${order._id}`).emit('status_change', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          status: order.orderStatus,
          paymentStatus: order.paymentInfo?.status,
          trackingNumber: order.trackingNumber,
          statusHistory: order.statusHistory,
          comment: reason || 'Cancelled by customer'
        });
        io.to('admin_room').emit('order_status_updated', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          orderStatus: order.orderStatus,
          paymentStatus: order.paymentInfo?.status
        });
      }
    } catch (e) {}

    // Dispatch cancellation emails to customer and admin
    sendOrderCancelledEmail(order, reason).catch((e) => console.warn('[Cancel Email Warning]:', e.message));
    sendAdminOrderCancelledAlert(order, reason).catch((e) => console.warn('[Cancel Alert Warning]:', e.message));

    res.json({
      success: true,
      message: 'Order cancelled and inventory restored successfully',
      order: formatOrderForResponse(order, req)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Admin: get all orders with filters, search & pagination
// @route   GET /api/orders/admin/all
// @access  Private (Admin)
export const adminGetAllOrders = async (req, res, next) => {
  try {
    const {
      status,
      paymentStatus,
      paymentMethod,
      keyword,
      date,
      startDate,
      endDate,
      page = 1,
      limit = 20
    } = req.query;
    const query = {};

    if (status) query.orderStatus = status;
    if (paymentStatus) query['paymentInfo.status'] = paymentStatus;
    if (paymentMethod) query.paymentMethod = paymentMethod;

    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      query.createdAt = {
        $gte: new Date(`${date}T00:00:00.000Z`),
        $lte: new Date(`${date}T23:59:59.999Z`)
      };
    } else if (startDate || endDate) {
      const range = {};
      if (startDate && !Number.isNaN(Date.parse(startDate))) {
        range.$gte = new Date(startDate);
      }
      if (endDate && !Number.isNaN(Date.parse(endDate))) {
        const end = new Date(endDate);
        if (/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
          end.setUTCHours(23, 59, 59, 999);
        }
        range.$lte = end;
      }
      if (Object.keys(range).length > 0) {
        query.createdAt = range;
      }
    }

    if (keyword && typeof keyword === 'string' && keyword.trim()) {
      const trimmed = keyword.trim();
      const regexFilter = { $regex: escapeRegex(trimmed), $options: 'i' };
      const orClauses = [
        { orderNumber: regexFilter },
        { 'customerInfo.name': regexFilter },
        { 'customerInfo.email': regexFilter },
        { 'customerInfo.phone': regexFilter },
        { 'shippingAddress.fullName': regexFilter },
        { 'shippingAddress.phone': regexFilter },
        { 'shippingAddress.city': regexFilter }
      ];
      if (/^[0-9a-fA-F]{24}$/.test(trimmed)) {
        orClauses.push({ _id: trimmed });
      }
      query.$or = orClauses;
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    const totalOrders = await Order.countDocuments(query);
    const orders = await Order.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum);

    res.json({
      success: true,
      count: orders.length,
      totalOrders,
      currentPage: pageNum,
      totalPages: Math.max(1, Math.ceil(totalOrders / limitNum)),
      orders: orders.map((o) => formatOrderForResponse(o, req))
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Admin: get single order details
// @route   GET /api/orders/admin/:id
// @access  Private (Admin)
export const adminGetOrderById = async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    res.json({
      success: true,
      order: formatOrderForResponse(order, req)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Admin: update order status
// @route   PUT /api/orders/admin/:id/status
// @access  Private (Admin)
export const adminUpdateOrderStatus = async (req, res, next) => {
  try {
    const { status, comment, trackingNumber } = req.body;
    const order = await Order.findById(req.params.id);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const validStatuses = [
      'PENDING',
      'CONFIRMED',
      'PROCESSING',
      'PACKED',
      'SHIPPED',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED',
      'RETURNED'
    ];

    if (!validStatuses.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid order status' });
    }

    const previousStatus = order.orderStatus;

    // If changing to DELIVERED and paymentMethod is COD, mark payment as COMPLETED
    if (status === 'DELIVERED' && order.paymentMethod === 'COD' && order.paymentInfo.status === 'PENDING') {
      order.paymentInfo.status = 'COMPLETED';
      order.paymentInfo.paidAt = new Date();
    }

    // If changing to CANCELLED and was not cancelled before, restore stock
    if (status === 'CANCELLED' && order.orderStatus !== 'CANCELLED') {
      for (const item of order.items) {
        const variant = await ProductVariant.findById(item.variant);
        if (variant) {
          const prev = variant.stockQuantity;
          variant.stockQuantity = prev + item.quantity;
          await variant.save();

          await InventoryTransaction.create({
            product: variant.product,
            variant: variant._id,
            sku: variant.sku,
            type: 'CANCELLED_RETURN',
            quantityDelta: item.quantity,
            previousStock: prev,
            newStock: variant.stockQuantity,
            reason: `Admin cancelled order ${order.orderNumber}`,
            performedBy: req.admin.name
          });
        }
      }
    }

    order.orderStatus = status;
    if (typeof trackingNumber === 'string' && trackingNumber.trim()) {
      order.trackingNumber = trackingNumber.trim();
    }

    order.statusHistory.push({
      status,
      timestamp: new Date(),
      comment: comment || `Status updated to ${status}`,
      updatedBy: req.admin.name
    });

    await order.save();

    // Broadcast update via Socket.IO
    try {
      const io = getIO();
      if (io) {
        io.to(`order_${order._id}`).emit('status_change', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          status: order.orderStatus,
          paymentStatus: order.paymentInfo?.status,
          trackingNumber: order.trackingNumber,
          statusHistory: order.statusHistory,
          comment: comment || ''
        });
        io.to('admin_room').emit('order_status_updated', {
          orderId: order._id,
          orderNumber: order.orderNumber,
          orderStatus: order.orderStatus,
          paymentStatus: order.paymentInfo?.status
        });
      }
    } catch (e) {}

    // Dispatch status update email to customer
    try {
      if (status === 'CANCELLED') {
        sendOrderCancelledEmail(order, comment || 'Cancelled by store administration').catch((e) =>
          console.warn('[Status Email Warning]:', e.message)
        );
      } else if (status === 'RETURNED') {
        sendRefundProcessedEmail(order, order.pricing.grandTotal).catch((e) =>
          console.warn('[Refund Email Warning]:', e.message)
        );
      } else {
        sendOrderStatusUpdateEmail({
          order,
          previousStatus,
          newStatus: status,
          trackingNumber: trackingNumber || order.trackingNumber,
          comment
        }).catch((e) => console.warn('[Status Email Warning]:', e.message));
      }
    } catch (emailErr) {
      console.warn('[Order Status Email Warning]:', emailErr.message);
    }

    res.json({
      success: true,
      message: `Order status updated to ${status}`,
      order: formatOrderForResponse(order, req)
    });
  } catch (error) {
    next(error);
  }
};

// @desc    Download / stream printable PDF tax invoice
// @route   GET /api/orders/:id/invoice
// @access  Private (Customer, Admin, Guest Order, or Signed Tracking Token)
export const generateOrderInvoice = async (req, res, next) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    // Permission check (admin, owner, guest order without user, or valid signed email tracking token)
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const hasValidToken = verifyOrderTrackingToken(order, token);
    const isAdmin = Boolean(req.admin);
    const isOwner = Boolean(req.user && order.user && order.user.toString() === req.user._id.toString());
    const isGuestOrder = !order.user;
    if (!isAdmin && !hasValidToken && !isOwner && !(isGuestOrder && !req.user)) {
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    }

    const doc = new PDFDocument({ margin: 40, size: 'A4' });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Invoice-${order.orderNumber}.pdf"`);

    doc.pipe(res);

    // Header with Logo
    const logoCandidates = [
      path.join(process.cwd(), 'public', 'logo-black.png'),
      path.join(process.cwd(), '..', 'customer-frontend', 'public', 'logo-black.png'),
      path.join(process.cwd(), '..', 'admin-frontend', 'public', 'logo-black.png')
    ];
    const foundLogo = logoCandidates.find((p) => fs.existsSync(p));

    if (foundLogo) {
      try {
        doc.image(foundLogo, 40, 25, { width: 110 });
        doc
          .fontSize(9)
          .fillColor('#555555')
          .text('Curated Elegance & Modern Clothing', 165, 42)
          .text('Bengaluru, Karnataka, India', 165, 56)
          .text('Phone / WhatsApp: +91 7022018850 | Email: shoppe.aurafashion@gmail.com', 165, 70);
      } catch (err) {
        doc
          .fontSize(22)
          .fillColor('#832729')
          .text('AURA FASHION', 40, 40)
          .fontSize(10)
          .fillColor('#555555')
          .text('Curated Elegance & Modern Clothing', 40, 68)
          .text('Bengaluru, Karnataka, India', 40, 82)
          .text('Phone / WhatsApp: +91 7022018850 | Email: shoppe.aurafashion@gmail.com', 40, 96);
      }
    } else {
      doc
        .fontSize(22)
        .fillColor('#832729')
        .text('AURA FASHION', 40, 40)
        .fontSize(10)
        .fillColor('#555555')
        .text('Curated Elegance & Modern Clothing', 40, 68)
        .text('Bengaluru, Karnataka, India', 40, 82)
        .text('Phone / WhatsApp: +91 7022018850 | Email: shoppe.aurafashion@gmail.com', 40, 96);
    }

    doc.moveTo(40, 115).lineTo(555, 115).strokeColor('#E2E8F0').stroke();

    // Invoice Meta
    doc
      .fontSize(16)
      .fillColor('#1E293B')
      .text('TAX INVOICE', 40, 130)
      .fontSize(10)
      .text(`Invoice No: ${order.orderNumber}`, 40, 155)
      .text(`Date: ${new Date(order.createdAt).toLocaleDateString('en-IN', { dateStyle: 'long' })}`, 40, 170)
      .text(`Payment Mode: ${order.paymentMethod} (${order.paymentInfo.status})`, 40, 185)
      .text(`Order Status: ${order.orderStatus}`, 40, 200);

    // Bill To
    doc
      .fontSize(12)
      .fillColor('#1E293B')
      .text('Billed & Shipped To:', 320, 130)
      .fontSize(10)
      .fillColor('#475569')
      .text(order.shippingAddress.fullName, 320, 150)
      .text(
        `${order.shippingAddress.houseNo}, ${order.shippingAddress.street}${
          order.shippingAddress.area ? ', ' + order.shippingAddress.area : ''
        }`,
        320,
        165
      )
      .text(
        `${order.shippingAddress.landmark ? 'Landmark: ' + order.shippingAddress.landmark + ' | ' : ''}${
          order.shippingAddress.city
        }, ${order.shippingAddress.state} - ${order.shippingAddress.pincode}`,
        320,
        180
      )
      .text(
        `Phone: ${order.shippingAddress.phone}${
          order.shippingAddress.latitude && order.shippingAddress.longitude
            ? ` (GPS: ${order.shippingAddress.latitude.toFixed(4)}, ${order.shippingAddress.longitude.toFixed(4)})`
            : ''
        }`,
        320,
        195
      );

    doc.moveTo(40, 225).lineTo(555, 225).strokeColor('#E2E8F0').stroke();

    // Table Header
    let y = 240;
    doc
      .fontSize(10)
      .fillColor('#1E293B')
      .text('Item Description', 45, y)
      .text('Variant (Size/Color)', 250, y)
      .text('Qty', 380, y)
      .text('Unit Price', 420, y)
      .text('Subtotal', 490, y);

    doc.moveTo(40, y + 15).lineTo(555, y + 15).strokeColor('#CBD5E1').stroke();
    y += 25;

    // Items
    order.items.forEach((item) => {
      doc
        .fontSize(9)
        .fillColor('#334155')
        .text(item.productName, 45, y, { width: 195, lineBreak: false })
        .text(`${item.size} / ${item.color}`, 250, y)
        .text(item.quantity.toString(), 385, y)
        .text(`Rs. ${item.price.toFixed(2)}`, 420, y)
        .text(`Rs. ${item.subtotal.toFixed(2)}`, 490, y);

      y += 20;
    });

    doc.moveTo(40, y + 5).lineTo(555, y + 5).strokeColor('#CBD5E1').stroke();
    y += 18;

    // Totals
    doc
      .fontSize(10)
      .fillColor('#475569')
      .text('Items Total:', 380, y)
      .text(`Rs. ${order.pricing.itemsTotal.toFixed(2)}`, 480, y);
    y += 18;

    doc
      .text('Delivery Charges:', 380, y)
      .text(`Rs. ${order.pricing.deliveryCharge.toFixed(2)}`, 480, y);
    y += 18;

    if (order.pricing.discountAmount > 0) {
      doc
        .fillColor('#15803D')
        .text(`Discount (${order.pricing.couponCode || 'Coupon'}):`, 380, y)
        .text(`-Rs. ${order.pricing.discountAmount.toFixed(2)}`, 480, y);
      y += 18;
    }

    doc
      .fontSize(12)
      .fillColor('#832729')
      .text('Grand Total:', 380, y)
      .text(`Rs. ${order.pricing.grandTotal.toFixed(2)}`, 480, y);

    // Footer
    doc
      .fontSize(9)
      .fillColor('#94A3B8')
      .text(
        'Thank you for shopping with Aura Fashion! For support, WhatsApp +91 7022018850 or email shoppe.aurafashion@gmail.com',
        40,
        740,
        { align: 'center', width: 515 }
      );

    doc.end();
  } catch (error) {
    next(error);
  }
};
