import mongoose from 'mongoose';
import { ensureInitialData } from './autoSeed.js';
import { isHostedProductionEnv, isLocalhostHostname } from './urls.js';

let memoryServerInstance = null;
let usingMemoryFallback = false;

export const getDatabaseStatus = () => {
  const isConnected = mongoose.connection.readyState === 1;
  if (!isConnected) {
    return { connected: false, mode: 'disconnected' };
  }
  return {
    connected: true,
    mode: usingMemoryFallback || Boolean(memoryServerInstance) ? 'in-memory-fallback' : 'persistent-mongodb'
  };
};

// Helper to mask sensitive credentials in connection string for logging
const maskMongoUri = (uri) => {
  if (!uri) return 'undefined';
  return uri.replace(/\/\/([^:]+):([^@]+)@/, '//$1:****@');
};

const isLocalMongoUri = (uri = '') => {
  if (!uri) return true;
  if (uri.startsWith('mongodb+srv://')) return false;
  try {
    const firstHost = uri.replace(/^mongodb:\/\//i, '').split('/')[0].split(',')[0];
    const hostPart = firstHost.includes('@') ? firstHost.split('@').pop() : firstHost;
    const hostname = hostPart.replace(/:\d+$/, '');
    return isLocalhostHostname(hostname);
  } catch {
    return false;
  }
};

export const connectDB = async () => {
  const uri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/aura_fashion';
  const hasExplicitRemoteUri = Boolean(process.env.MONGO_URI) && !isLocalMongoUri(uri);
  usingMemoryFallback = false;

  mongoose.connection.on('connected', () => {
    console.log(`[Database] MongoDB Connected to host: ${mongoose.connection.host}, database: ${mongoose.connection.name}`);
  });

  mongoose.connection.on('error', (err) => {
    console.error(`[Database Error] Connection error: ${err.message}`);
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[Database Warning] MongoDB disconnected.');
  });

  try {
    console.log(`[Database] Attempting connection to ${maskMongoUri(uri)}...`);
    const conn = await mongoose.connect(uri, {
      autoIndex: true,
      serverSelectionTimeoutMS: hasExplicitRemoteUri ? 12000 : 4000
    });
    
    // Ensure default administrator, store settings and sample apparel exist
    await ensureInitialData();
    return conn;
  } catch (error) {
    console.warn(`[Database Warning] Primary MongoDB connection failed (${error.message}).`);
    if (isHostedProductionEnv()) {
      console.error(
        '[Database Critical] Hosted environment is falling back to ephemeral in-memory MongoDB. Orders and customer accounts will reset on restart until MONGO_URI is configured and reachable!'
      );
    }
    console.log(`[Database] Initializing local in-memory MongoDB fallback engine...`);

    try {
      const { MongoMemoryServer } = await import('mongodb-memory-server');
      memoryServerInstance = await MongoMemoryServer.create();
      const fallbackUri = memoryServerInstance.getUri();
      usingMemoryFallback = true;

      const fallbackConn = await mongoose.connect(fallbackUri, {
        autoIndex: true
      });

      console.log(`[Database Fallback] ✅ Connected to local MongoDB fallback at ${fallbackUri}`);
      
      // Seed default admin and data into the active connection
      await ensureInitialData();

      console.log(`----------------------------------------------------------------`);
      console.log(`✨ [Aura Fashion Admin Ready]`);
      console.log(`   Email:    admin@aurafashion.com`);
      console.log(`   Password: AuraAdmin@2026`);
      console.log(`----------------------------------------------------------------`);

      return fallbackConn;
    } catch (fallbackError) {
      console.error(`[Database Error] Critical: Failed to start fallback MongoDB engine: ${fallbackError.message}`);
      return null;
    }
  }
};

export default connectDB;
