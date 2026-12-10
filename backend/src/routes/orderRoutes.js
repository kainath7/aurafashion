import express from 'express';
import {
  createOrder,
  verifyPayment,
  getMyOrders,
  getOrderById,
  trackOrder,
  trackOrderById,
  cancelMyOrder,
  adminGetAllOrders,
  adminGetOrderById,
  adminUpdateOrderStatus,
  generateOrderInvoice
} from '../controllers/orderController.js';
import { protectCustomer, protectAdmin, optionalCustomer, optionalAdmin } from '../middleware/auth.js';

const router = express.Router();

// Order tracking without customer login (Public lookup or signed tracking link)
router.post('/track', trackOrder);
router.get('/track/:id', optionalCustomer, trackOrderById);

// Admin order routes (Protected - declared before dynamic /:id routes)
router.get('/admin/all', protectAdmin, adminGetAllOrders);
router.get('/admin/:id', protectAdmin, adminGetOrderById);
router.put('/admin/:id/status', protectAdmin, adminUpdateOrderStatus);

// Customer / Guest order routes
router.post('/', optionalCustomer, createOrder);
router.post('/:id/verify-payment', optionalCustomer, verifyPayment);
router.get('/my-orders', protectCustomer, getMyOrders);
router.put('/:id/cancel', protectCustomer, cancelMyOrder);

// Order details and invoice (Accessible to guest order placer, customer, or admin)
router.get('/:id', optionalCustomer, getOrderById);
router.get('/:id/invoice', optionalCustomer, optionalAdmin, generateOrderInvoice);

export default router;
