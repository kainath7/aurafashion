import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Shirt,
  Boxes,
  FolderTree,
  ShoppingBag,
  Users,
  Sparkles,
  Settings,
  BarChart3,
  LogOut,
  Bell,
  Menu,
  X,
  ExternalLink,
  AlertTriangle
} from 'lucide-react';
import { useAdminAuth } from '../context/AdminAuthContext';
import api from '../services/api';
import { disconnectAdminSocket, getAdminSocket } from '../services/socket';

interface AdminLayoutProps {
  children: React.ReactNode;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({ children }) => {
  const location = useLocation();
  const navigate = useNavigate();
  const { admin, logout, token } = useAdminAuth();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [newOrderNotification, setNewOrderNotification] = useState<string | null>(null);
  const [socketConnected, setSocketConnected] = useState(() =>
    Boolean(token && getAdminSocket().connected)
  );
  const [storeFrontendUrl, setStoreFrontendUrl] = useState<string>(
    import.meta.env.VITE_FRONTEND_URL || import.meta.env.VITE_CLIENT_URL || ''
  );
  const [databaseMode, setDatabaseMode] = useState<string>('unknown');

  useEffect(() => {
    api
      .get('/settings')
      .then((res) => {
        if (res.data?.frontendUrl) {
          setStoreFrontendUrl(res.data.frontendUrl);
        }
      })
      .catch(() => {});

    api
      .get('/health')
      .then((res) => {
        if (res.data?.database) {
          setDatabaseMode(res.data.database);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!token) return;

    const socket = getAdminSocket();

    const handleConnect = () => {
      setSocketConnected(true);
      socket.emit('join_admin_channel', token);
    };

    const handleNewOrder = (data: any) => {
      setNewOrderNotification(`New Order ${data.orderNumber} placed for ₹${data.grandTotal}!`);
      setTimeout(() => setNewOrderNotification(null), 8000);
    };

    const handleDisconnect = () => {
      setSocketConnected(false);
    };

    if (socket.connected) {
      socket.emit('join_admin_channel', token);
    }

    socket.on('connect', handleConnect);
    socket.on('new_order', handleNewOrder);
    socket.on('disconnect', handleDisconnect);

    return () => {
      socket.off('connect', handleConnect);
      socket.off('new_order', handleNewOrder);
      socket.off('disconnect', handleDisconnect);
    };
  }, [token]);

  const navItems = [
    { label: 'Dashboard', path: '/', icon: LayoutDashboard },
    { label: 'Products', path: '/products', icon: Shirt },
    { label: 'Inventory', path: '/inventory', icon: Boxes },
    { label: 'Categories', path: '/categories', icon: FolderTree },
    { label: 'Orders', path: '/orders', icon: ShoppingBag },
    { label: 'Customers', path: '/customers', icon: Users },
    { label: 'Promotions', path: '/promotions', icon: Sparkles },
    { label: 'Store Settings', path: '/settings', icon: Settings },
    { label: 'Reports & Exports', path: '/reports', icon: BarChart3 }
  ];

  return (
    <div className="min-h-screen flex bg-slate-50">
      {/* Mobile Sidebar Overlay */}
      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-slate-900 text-slate-300 flex flex-col justify-between transition-transform duration-300 lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          {/* Header */}
          <div className="h-20 px-6 flex items-center justify-between border-b border-slate-800">
            <div className="flex items-center gap-3">
              <img
                src="/logo-white.png"
                alt="Aura Fashion"
                className="h-10 w-auto object-contain"
              />
              <span className="text-[10px] uppercase tracking-widest text-[#D4AF37] font-semibold border-l border-slate-800 pl-3">
                Portal
              </span>
            </div>
            <button
              onClick={() => setSidebarOpen(false)}
              className="lg:hidden text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Nav List */}
          <nav className="p-4 space-y-1.5 text-xs font-semibold">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = location.pathname === item.path;

              return (
                <Link
                  key={item.path}
                  to={item.path}
                  onClick={() => setSidebarOpen(false)}
                  className={`flex items-center gap-3 px-3.5 py-3 rounded-lg transition-colors ${
                    isActive
                      ? 'bg-[#832729] text-white shadow-md'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer */}
        <div className="p-4 border-t border-slate-800 space-y-3">
          {storeFrontendUrl && (
            <a
              href={storeFrontendUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between px-3 py-2 text-xs font-semibold text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors"
            >
              <span>Customer Website</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}

          <div className="pt-2 flex items-center justify-between">
            <div className="truncate">
              <p className="text-xs font-bold text-white truncate">{admin?.name}</p>
              <p className="text-[10px] text-slate-500 uppercase">{admin?.role}</p>
            </div>
            <button
              onClick={() => {
                disconnectAdminSocket();
                logout();
                navigate('/login');
              }}
              title="Logout"
              className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800 transition-colors"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-h-screen">
        {/* Top Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between sticky top-0 z-30">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h2 className="text-sm font-bold text-slate-800 uppercase tracking-wider">
              {navItems.find((i) => i.path === location.pathname)?.label || 'Administration'}
            </h2>
          </div>

          <div className="flex items-center gap-4">
            {/* Live Socket Status Pill */}
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-500">
              <span
                className={`w-2 h-2 rounded-full ${
                  socketConnected ? 'bg-emerald-500 animate-pulse' : 'bg-red-400'
                }`}
              />
              <span className="hidden sm:inline">
                {socketConnected ? 'Real-Time Sync Active' : 'Connecting to Gateway...'}
              </span>
            </div>

            <div className="w-px h-5 bg-slate-200" />

            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-[#832729]/10 text-[#832729] flex items-center justify-center font-bold text-xs">
                {admin?.name?.charAt(0) || 'A'}
              </div>
              <span className="text-xs font-semibold text-slate-700 hidden sm:inline">
                {admin?.name}
              </span>
            </div>
          </div>
        </header>

        {/* Ephemeral Database Warning Banner */}
        {databaseMode === 'in-memory-fallback' && (
          <div className="bg-amber-600 text-white text-xs font-semibold py-2.5 px-6 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              Backend is running on temporary in-memory fallback storage (MONGO_URI is not connected). Customer orders will not persist across server restarts until MongoDB Atlas is configured on the backend host.
            </span>
          </div>
        )}

        {/* Real-time Toast Alert for New Orders */}
        {newOrderNotification && (
          <div className="bg-[#832729] text-white text-xs font-bold py-3 px-6 shadow-xl flex items-center justify-between animate-bounce">
            <Link to="/orders" className="flex items-center gap-2 hover:underline">
              <Bell className="w-4 h-4" />
              <span>{newOrderNotification} — View Orders</span>
            </Link>
            <button
              onClick={() => setNewOrderNotification(null)}
              className="text-white/80 hover:text-white text-xs"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Body Content */}
        <main className="flex-1 p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
};
