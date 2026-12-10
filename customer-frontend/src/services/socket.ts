import { io, Socket } from 'socket.io-client';

export const getSocketUrl = (): string => {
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

let socket: Socket | null = null;

export const getSocket = (): Socket => {
  if (!socket) {
    socket = io(getSocketUrl(), {
      // Start with HTTP long-polling handshake, then upgrade cleanly to WebSocket
      // to avoid "WebSocket is closed before the connection is established" failures.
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

    socket.on('connect', () => {
      console.log('[Socket] Connected to Aura Fashion live stream:', socket?.id);
    });

    socket.on('connect_error', (err) => {
      console.warn('[Socket] Connection retry:', err.message);
    });

    socket.on('disconnect', (reason) => {
      if (reason !== 'io client disconnect') {
        console.log('[Socket] Disconnected:', reason);
      }
    });
  }
  return socket;
};

export default getSocket;
