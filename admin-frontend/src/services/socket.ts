import { io, Socket } from 'socket.io-client';

export const getAdminSocketUrl = (): string => {
  if (import.meta.env.VITE_SOCKET_URL) {
    return import.meta.env.VITE_SOCKET_URL.trim().replace(/\/+$/, '');
  }
  if (import.meta.env.VITE_API_URL) {
    try {
      return new URL(import.meta.env.VITE_API_URL).origin;
    } catch {
      // ignore malformed URL
    }
  }
  return 'http://localhost:5000';
};

let adminSocket: Socket | null = null;

export const getAdminSocket = (): Socket => {
  if (!adminSocket) {
    adminSocket = io(getAdminSocketUrl(), {
      transports: ['polling', 'websocket'],
      upgrade: true,
      autoConnect: true,
      withCredentials: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 2000,
      reconnectionDelayMax: 10000,
      timeout: 20000,
    });

    adminSocket.on('connect_error', (err) => {
      console.warn('[Admin Socket] Connection retry:', err.message);
    });
  }
  return adminSocket;
};

export const disconnectAdminSocket = () => {
  if (adminSocket) {
    if (adminSocket.connected) {
      adminSocket.disconnect();
    } else {
      adminSocket.removeAllListeners();
      adminSocket.io.opts.reconnection = false;
    }
    adminSocket = null;
  }
};
