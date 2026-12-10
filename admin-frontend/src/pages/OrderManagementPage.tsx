import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Search,
  Download,
  MessageCircle,
  Eye,
  X,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  Ban
} from 'lucide-react';
import api from '../services/api';
import { Order } from '../types';
import { getAdminSocket } from '../services/socket';
import { useAdminAuth } from '../context/AdminAuthContext';
import { getImageUrl, handleImageError } from '../utils/imageUrl';
import { downloadAuthenticatedFile } from '../utils/downloadFile';

export const OrderManagementPage: React.FC = () => {
  const { token } = useAdminAuth();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [paymentMethodFilter, setPaymentMethodFilter] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalOrders, setTotalOrders] = useState(0);
  const [fetchError, setFetchError] = useState('');

  // Selected order details modal
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const selectedOrderIdRef = useRef<string | null>(null);
  const [newStatus, setNewStatus] = useState('');
  const [statusComment, setStatusComment] = useState('');
  const [trackingNumber, setTrackingNumber] = useState('');
  const [updating, setUpdating] = useState(false);

  const fetchOrders = useCallback(async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      setFetchError('');
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', '20');
      if (statusFilter) params.set('status', statusFilter);
      if (paymentMethodFilter) params.set('paymentMethod', paymentMethodFilter);
      if (keyword.trim()) params.set('keyword', keyword.trim());
      if (dateFilter) {
        const startLocal = new Date(`${dateFilter}T00:00:00`);
        const endLocal = new Date(`${dateFilter}T23:59:59.999`);
        if (!Number.isNaN(startLocal.getTime()) && !Number.isNaN(endLocal.getTime())) {
          params.set('startDate', startLocal.toISOString());
          params.set('endDate', endLocal.toISOString());
        } else {
          params.set('date', dateFilter);
        }
      }

      const res = await api.get(`/orders/admin/all?${params.toString()}`);
      if (res.data.success) {
        setOrders(res.data.orders || []);
        setTotalPages(Math.max(1, res.data.totalPages || 1));
        setTotalOrders(res.data.totalOrders ?? (res.data.orders?.length || 0));
      }
    } catch (err: any) {
      console.error('Error fetching admin orders', err);
      setFetchError(err.response?.data?.message || 'Unable to load orders from server.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [page, statusFilter, paymentMethodFilter, dateFilter, keyword]);

  useEffect(() => {
    selectedOrderIdRef.current = selectedOrder?._id || null;
  }, [selectedOrder]);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  // Real-time WebSocket order synchronization + fallback visibility/interval refresh
  useEffect(() => {
    const socket = getAdminSocket();

    const syncOrdersAndModal = async (payload?: any) => {
      await fetchOrders(true);
      if (payload?.orderId && payload.orderId === selectedOrderIdRef.current) {
        try {
          const detailRes = await api.get(`/orders/admin/${payload.orderId}`);
          if (detailRes.data?.success && detailRes.data?.order) {
            setSelectedOrder(detailRes.data.order);
            setNewStatus(detailRes.data.order.orderStatus);
            setTrackingNumber(detailRes.data.order.trackingNumber || '');
          }
        } catch {
          // ignore modal refresh errors
        }
      }
    };

    const handleConnect = () => {
      if (token) socket.emit('join_admin_channel', token);
      fetchOrders(true);
    };

    if (socket.connected && token) {
      socket.emit('join_admin_channel', token);
    }

    socket.on('new_order', syncOrdersAndModal);
    socket.on('order_status_updated', syncOrdersAndModal);
    socket.on('connect', handleConnect);

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchOrders(true);
      }
    }, 30000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        fetchOrders(true);
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      socket.off('new_order', syncOrdersAndModal);
      socket.off('order_status_updated', syncOrdersAndModal);
      socket.off('connect', handleConnect);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [fetchOrders, token]);

  const handleOpenDetails = async (ord: Order) => {
    setSelectedOrder(ord);
    setNewStatus(ord.orderStatus);
    setStatusComment('');
    setTrackingNumber(ord.trackingNumber || '');
    try {
      const res = await api.get(`/orders/admin/${ord._id}`);
      if (res.data?.success && res.data?.order) {
        setSelectedOrder(res.data.order);
        setNewStatus(res.data.order.orderStatus);
        setTrackingNumber(res.data.order.trackingNumber || '');
      }
    } catch {
      // keep existing order summary if detail refresh fails
    }
  };

  const applyOrderStatusUpdate = async (targetStatus: string, commentText: string) => {
    if (!selectedOrder) return;
    setUpdating(true);
    try {
      const res = await api.put(`/orders/admin/${selectedOrder._id}/status`, {
        status: targetStatus,
        comment: commentText,
        trackingNumber
      });

      if (res.data.success) {
        setSelectedOrder(res.data.order);
        setNewStatus(res.data.order.orderStatus);
        setOrders((prev) => prev.map((o) => (o._id === selectedOrder._id ? res.data.order : o)));
        await fetchOrders(true);
        alert(`Order status updated to ${targetStatus}`);
      }
    } catch (err: any) {
      alert(err.response?.data?.message || 'Error updating order');
    } finally {
      setUpdating(false);
    }
  };

  const handleUpdateStatus = async () => {
    await applyOrderStatusUpdate(newStatus, statusComment);
  };

  const handleCancelOrder = async () => {
    if (!selectedOrder || selectedOrder.orderStatus === 'CANCELLED') return;
    if (!window.confirm(`Cancel order ${selectedOrder.orderNumber} and restore inventory?`)) {
      return;
    }
    await applyOrderStatusUpdate(
      'CANCELLED',
      statusComment.trim() || 'Cancelled by store administration'
    );
  };

  const statusOptions = [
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

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-serif text-2xl font-bold text-slate-900">
            Order Fulfillment & Logistics
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Process incoming orders, trigger live courier tracking updates, view customer shipping information. ({totalOrders} total)
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => fetchOrders()}
            className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5 text-slate-600" /> Refresh
          </button>

          <button
            type="button"
            onClick={() => downloadAuthenticatedFile('/reports/export/orders', 'aura_fashion_orders.xlsx')}
            className="px-4 py-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[#832729]" /> Export Full Order Log (Excel)
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-col lg:flex-row items-stretch lg:items-center gap-3 justify-between">
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search by order ID / reference, customer name, email, phone, city..."
            value={keyword}
            onChange={(e) => {
              setKeyword(e.target.value);
              setPage(1);
            }}
            className="w-full pl-9 pr-4 py-2 border border-slate-200 rounded-lg text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by order status"
            className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 bg-white"
          >
            <option value="">All Statuses</option>
            {statusOptions.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <select
            value={paymentMethodFilter}
            onChange={(e) => {
              setPaymentMethodFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by payment method"
            className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 bg-white"
          >
            <option value="">All Payments</option>
            <option value="COD">COD</option>
            <option value="RAZORPAY">RAZORPAY</option>
          </select>

          <input
            type="date"
            value={dateFilter}
            onChange={(e) => {
              setDateFilter(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by order date"
            className="px-3 py-2 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 bg-white"
          />

          {(statusFilter || paymentMethodFilter || dateFilter || keyword) && (
            <button
              type="button"
              onClick={() => {
                setStatusFilter('');
                setPaymentMethodFilter('');
                setDateFilter('');
                setKeyword('');
                setPage(1);
              }}
              className="px-3 py-2 text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {fetchError && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-semibold">
          {fetchError}
        </div>
      )}

      {/* Orders Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-slate-400">Loading orders...</div>
        ) : orders.length === 0 ? (
          <div className="p-12 text-center text-xs text-slate-400">No orders matching your criteria.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-400 font-bold uppercase tracking-wider border-b border-slate-200">
                <tr>
                  <th className="py-3 px-4">Order Reference</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Delivery City</th>
                  <th className="py-3 px-4">Items</th>
                  <th className="py-3 px-4">Grand Total</th>
                  <th className="py-3 px-4">Payment</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {orders.map((ord) => (
                  <tr key={ord._id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4">
                      <p className="font-bold text-slate-800">{ord.orderNumber}</p>
                      <p className="text-[10px] text-slate-400">
                        {new Date(ord.createdAt).toLocaleString('en-IN', {
                          dateStyle: 'medium',
                          timeStyle: 'short'
                        })}
                      </p>
                    </td>

                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-800">{ord.customerInfo.name}</p>
                      <p className="text-[11px] text-slate-500">{ord.customerInfo.phone}</p>
                    </td>

                    <td className="py-3 px-4 text-slate-600">
                      {ord.shippingAddress.city}, {ord.shippingAddress.state}
                    </td>

                    <td className="py-3 px-4">
                      <span className="font-semibold px-2 py-0.5 bg-slate-100 rounded text-slate-700">
                        {ord.items.length} item(s)
                      </span>
                    </td>

                    <td className="py-3 px-4 font-serif font-bold text-slate-900 text-sm">
                      ₹{ord.pricing.grandTotal}
                    </td>

                    <td className="py-3 px-4">
                      <span className="font-semibold text-[11px] text-slate-700 block">
                        {ord.paymentMethod}
                      </span>
                      <span
                        className={`text-[9px] font-bold uppercase ${
                          ord.paymentInfo.status === 'COMPLETED'
                            ? 'text-emerald-700'
                            : ord.paymentInfo.status === 'FAILED'
                            ? 'text-red-600'
                            : 'text-amber-600'
                        }`}
                      >
                        {ord.paymentInfo.status}
                      </span>
                    </td>

                    <td className="py-3 px-4">
                      <span
                        className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          ord.orderStatus === 'DELIVERED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : ord.orderStatus === 'CANCELLED'
                            ? 'bg-red-100 text-red-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {ord.orderStatus}
                      </span>
                    </td>

                    <td className="py-3 px-4 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => handleOpenDetails(ord)}
                          className="px-2.5 py-1 bg-slate-900 text-white rounded text-[11px] font-semibold hover:bg-slate-800 flex items-center gap-1 cursor-pointer"
                        >
                          <Eye className="w-3.5 h-3.5" /> Manage
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-100 bg-slate-50 flex items-center justify-between text-xs text-slate-600">
            <span>
              Page <strong>{page}</strong> of <strong>{totalPages}</strong> ({totalOrders} orders)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-2.5 py-1 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
              >
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Detailed Order Modal */}
      {selectedOrder && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl shadow-2xl max-w-3xl w-full p-6 sm:p-8 space-y-6 max-h-[90vh] overflow-y-auto relative my-8">
            <button
              onClick={() => setSelectedOrder(null)}
              className="absolute top-6 right-6 text-slate-400 hover:text-slate-700 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b gap-3">
              <div>
                <p className="text-xs uppercase text-slate-400 font-bold">Managing Order</p>
                <h2 className="font-serif text-2xl font-bold text-slate-900">
                  {selectedOrder.orderNumber}
                </h2>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Created: {new Date(selectedOrder.createdAt).toLocaleString('en-IN')}
                  {selectedOrder.updatedAt &&
                    ` • Updated: ${new Date(selectedOrder.updatedAt).toLocaleString('en-IN')}`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Print Invoice */}
                <button
                  type="button"
                  onClick={() =>
                    downloadAuthenticatedFile(
                      `/orders/${selectedOrder._id}/invoice`,
                      `Invoice-${selectedOrder.orderNumber}.pdf`,
                      true
                    )
                  }
                  className="px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-bold uppercase tracking-wider text-slate-700 hover:bg-slate-50 flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" /> PDF Invoice
                </button>

                {/* WhatsApp Direct Link */}
                <a
                  href={`https://wa.me/91${selectedOrder.customerInfo.phone}?text=${encodeURIComponent(
                    `Hello ${selectedOrder.customerInfo.name}! This is Kainath from Aura Fashion regarding your order ${selectedOrder.orderNumber}.`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-bold uppercase tracking-wider hover:bg-emerald-700 flex items-center gap-1"
                >
                  <MessageCircle className="w-3.5 h-3.5 fill-white" /> WhatsApp Customer
                </a>
              </div>
            </div>

            {/* Status Transition Control */}
            <div className="bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3 text-xs">
              <h3 className="font-bold uppercase tracking-wider text-slate-800">
                Update Order Lifecycle Status
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="font-semibold text-slate-600 block mb-1">New Status</label>
                  <select
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value)}
                    className="w-full px-2.5 py-1.5 border rounded bg-white text-xs font-bold"
                  >
                    {statusOptions.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="font-semibold text-slate-600 block mb-1">Tracking Number / AWB</label>
                  <input
                    type="text"
                    value={trackingNumber}
                    onChange={(e) => setTrackingNumber(e.target.value)}
                    placeholder="Courier AWB code"
                    className="w-full px-2.5 py-1.5 border rounded bg-white text-xs"
                  />
                </div>

                <div>
                  <label className="font-semibold text-slate-600 block mb-1">Fulfillment Note</label>
                  <input
                    type="text"
                    value={statusComment}
                    onChange={(e) => setStatusComment(e.target.value)}
                    placeholder="e.g. Dispatched via BlueDart"
                    className="w-full px-2.5 py-1.5 border rounded bg-white text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                {!['CANCELLED', 'DELIVERED', 'RETURNED'].includes(selectedOrder.orderStatus) ? (
                  <button
                    type="button"
                    onClick={handleCancelOrder}
                    disabled={updating}
                    className="px-3 py-2 border border-red-300 text-red-700 bg-red-50 rounded-lg text-xs font-bold uppercase tracking-wider hover:bg-red-100 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Ban className="w-3.5 h-3.5" /> Cancel Order
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="button"
                  onClick={handleUpdateStatus}
                  disabled={updating}
                  className="px-4 py-2 bg-[#832729] text-white rounded-lg text-xs font-bold uppercase tracking-wider hover:bg-[#6E1F21] cursor-pointer disabled:opacity-50"
                >
                  {updating ? 'Broadcasting Update...' : 'Commit Status Change'}
                </button>
              </div>
            </div>

            {/* Items Breakdown */}
            <div className="space-y-3 text-xs">
              <h3 className="font-bold text-slate-800 uppercase tracking-wider">Garments in Order</h3>
              <div className="space-y-2 divide-y divide-slate-100">
                {selectedOrder.items.map((item) => (
                  <div key={item._id} className="pt-2 first:pt-0 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <img
                        src={getImageUrl(item.productImage)}
                        alt={item.productName}
                        onError={handleImageError}
                        className="w-10 h-12 object-cover rounded bg-slate-100"
                      />
                      <div>
                        <p className="font-bold text-slate-800">{item.productName}</p>
                        <p className="text-slate-500 text-[11px]">
                          Size: {item.size} &bull; Color: {item.color} &bull; SKU: {item.sku} &bull; ₹{item.price} &times; {item.quantity}
                        </p>
                      </div>
                    </div>
                    <span className="font-bold text-slate-900">₹{item.subtotal}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Payment & Delivery Breakdown */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs pt-4 border-t">
              <div className="space-y-3">
                <div className="space-y-1">
                  <p className="font-bold text-slate-800">Customer Details</p>
                  <p className="text-slate-600">Name: {selectedOrder.customerInfo.name}</p>
                  <p className="text-slate-600">Email: {selectedOrder.customerInfo.email}</p>
                  <p className="text-slate-600">Phone: {selectedOrder.customerInfo.phone}</p>
                </div>

                <div className="space-y-1 pt-2 border-t border-slate-100">
                  <p className="font-bold text-slate-800">Payment Summary</p>
                  <p className="text-slate-600">
                    Method: <span className="font-semibold">{selectedOrder.paymentMethod}</span> ({selectedOrder.paymentInfo.status})
                  </p>
                  <p className="text-slate-600">Items Total: ₹{selectedOrder.pricing.itemsTotal}</p>
                  <p className="text-slate-600">Delivery Fee: ₹{selectedOrder.pricing.deliveryCharge}</p>
                  {selectedOrder.pricing.discountAmount > 0 && (
                    <p className="text-emerald-700">
                      Discount ({selectedOrder.pricing.couponCode || 'Coupon'}): -₹{selectedOrder.pricing.discountAmount}
                    </p>
                  )}
                  <p className="font-bold text-slate-900">Grand Total: ₹{selectedOrder.pricing.grandTotal}</p>
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <p className="font-bold text-slate-800">Destination Address</p>
                  {selectedOrder.shippingAddress.latitude && selectedOrder.shippingAddress.longitude && (
                    <span className="text-[10px] bg-emerald-50 text-emerald-700 font-bold px-2 py-0.5 rounded border border-emerald-200">
                      GPS Captured
                    </span>
                  )}
                </div>
                <p className="text-slate-600">
                  {[
                    selectedOrder.shippingAddress.houseNo,
                    selectedOrder.shippingAddress.street,
                    selectedOrder.shippingAddress.area
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </p>
                {selectedOrder.shippingAddress.landmark && (
                  <p className="text-slate-500 text-[11px]">Landmark: {selectedOrder.shippingAddress.landmark}</p>
                )}
                <p className="text-slate-600">
                  {selectedOrder.shippingAddress.city}, {selectedOrder.shippingAddress.state} -{' '}
                  <span className="font-mono font-semibold">{selectedOrder.shippingAddress.pincode}</span>
                </p>

                {selectedOrder.shippingAddress.latitude && selectedOrder.shippingAddress.longitude && (
                  <div className="pt-2">
                    <a
                      href={`https://www.google.com/maps?q=${selectedOrder.shippingAddress.latitude},${selectedOrder.shippingAddress.longitude}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[11px] font-bold text-[#832729] hover:underline flex items-center gap-1"
                    >
                      📍 Open Navigation Pin on Google Maps &rarr;
                    </a>
                  </div>
                )}

                {selectedOrder.statusHistory && selectedOrder.statusHistory.length > 0 && (
                  <div className="pt-3 border-t border-slate-100 space-y-1">
                    <p className="font-bold text-slate-800">Delivery & Status History</p>
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      {selectedOrder.statusHistory.map((h, idx) => (
                        <p key={idx} className="text-[11px] text-slate-600">
                          <span className="font-semibold text-slate-800">{h.status}</span> —{' '}
                          {new Date(h.timestamp).toLocaleString('en-IN')}
                          {h.comment ? ` (${h.comment})` : ''}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
