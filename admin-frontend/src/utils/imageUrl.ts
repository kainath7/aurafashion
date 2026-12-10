// Utility for robust product image URL resolution & fallbacks in Admin Frontend
const BACKEND_BASE = (import.meta.env.VITE_API_URL || 'http://localhost:5000/api').replace(/\/api\/?$/, '');

export const FALLBACK_PRODUCT_IMAGE =
  'https://images.unsplash.com/photo-1583391733956-3750e0ff4e8b?auto=format&fit=crop&w=800&q=80';

const LOCALHOST_UPLOAD_REGEX =
  /^https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?(\/uploads\/[^\s]+)$/i;

export const getImageUrl = (url?: string | null): string => {
  if (!url || typeof url !== 'string' || !url.trim()) {
    return FALLBACK_PRODUCT_IMAGE;
  }

  const trimmed = url.trim();

  if (trimmed.startsWith('data:')) {
    return trimmed;
  }

  // Rewrite legacy localhost upload URLs to the live configured backend origin
  const localUploadMatch = trimmed.match(LOCALHOST_UPLOAD_REGEX);
  if (localUploadMatch) {
    return `${BACKEND_BASE}${localUploadMatch[1]}`;
  }

  // Upgrade http://.../uploads/... on the same backend host when BACKEND_BASE is HTTPS
  if (trimmed.startsWith('http://') && BACKEND_BASE.startsWith('https://')) {
    try {
      const parsedUrl = new URL(trimmed);
      const parsedBase = new URL(BACKEND_BASE);
      if (parsedUrl.hostname === parsedBase.hostname && parsedUrl.pathname.startsWith('/uploads/')) {
        return `${BACKEND_BASE}${parsedUrl.pathname}${parsedUrl.search}`;
      }
    } catch {
      // ignore invalid URL
    }
  }

  // Already a full remote URL (Cloudinary, Unsplash, CDN)
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }

  // Relative path uploaded to backend (e.g. /uploads/filename.webp)
  const cleanPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${BACKEND_BASE}${cleanPath}`;
};

export const handleImageError = (
  e: React.SyntheticEvent<HTMLImageElement, Event>,
  fallbackSrc: string = FALLBACK_PRODUCT_IMAGE
) => {
  const target = e.currentTarget;
  if (target.src !== fallbackSrc) {
    target.onerror = null;
    target.src = fallbackSrc;
  }
};
