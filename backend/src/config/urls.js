const LOCALHOST_HOST_PATTERN =
  /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|::1|\[::1\])$/i;

export const isLocalhostHostname = (hostname = '') => {
  const host = hostname.trim().toLowerCase();
  if (!host) return true;
  if (LOCALHOST_HOST_PATTERN.test(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local')) return true;
  return false;
};

export const isHostedProductionEnv = () =>
  process.env.NODE_ENV === 'production' ||
  Boolean(process.env.RENDER) ||
  Boolean(process.env.RENDER_EXTERNAL_URL) ||
  Boolean(process.env.RAILWAY_ENVIRONMENT) ||
  Boolean(process.env.FLY_APP_NAME);

const parseCandidates = (...envValues) =>
  envValues
    .filter((v) => typeof v === 'string' && v.trim().length > 0)
    .flatMap((v) => v.split(','))
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

const validateUrlCandidate = (candidate, { requireHttps = false, forbidLocalhost = false } = {}) => {
  try {
    const parsed = new URL(candidate);
    if (requireHttps && parsed.protocol !== 'https:') return null;
    if (!requireHttps && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    if (forbidLocalhost && isLocalhostHostname(parsed.hostname)) return null;
    return candidate.replace(/\/+$/, '');
  } catch {
    return null;
  }
};

/**
 * Resolves and validates the customer-facing frontend URL.
 * In production, strictly requires a live HTTPS non-localhost FRONTEND_URL (or CLIENT_URL)
 * and never falls back to localhost.
 */
export const getFrontendUrl = () => {
  const isProduction = isHostedProductionEnv();
  const candidates = parseCandidates(process.env.FRONTEND_URL, process.env.CLIENT_URL);

  for (const candidate of candidates) {
    const valid = validateUrlCandidate(candidate, {
      requireHttps: isProduction,
      forbidLocalhost: isProduction
    });
    if (valid) return valid;
  }

  if (isProduction) {
    throw new Error(
      'Production FRONTEND_URL is not configured or points to localhost/HTTP. Please set FRONTEND_URL to your live HTTPS Aura Fashion domain.'
    );
  }

  return 'http://localhost:5173';
};

/**
 * Resolves and validates the admin dashboard URL.
 * In production, never falls back to localhost:5174; returns null if not configured.
 */
export const getAdminFrontendUrl = () => {
  const isProduction = isHostedProductionEnv();
  const candidates = parseCandidates(process.env.ADMIN_FRONTEND_URL, process.env.ADMIN_URL);

  for (const candidate of candidates) {
    const valid = validateUrlCandidate(candidate, {
      requireHttps: isProduction,
      forbidLocalhost: isProduction
    });
    if (valid) return valid;
  }

  if (isProduction) {
    return null;
  }

  return 'http://localhost:5174';
};

/**
 * Resolves the public HTTPS logo URL for email headers without exposing private backend URLs.
 */
export const getEmailLogoUrl = (frontendUrl) => {
  const isProduction = isHostedProductionEnv();
  const explicitLogo = process.env.EMAIL_LOGO_URL?.trim();

  if (explicitLogo) {
    const validLogo = validateUrlCandidate(explicitLogo, {
      requireHttps: isProduction,
      forbidLocalhost: isProduction
    });
    if (validLogo) return validLogo;
    if (isProduction) {
      throw new Error('EMAIL_LOGO_URL must be a valid public HTTPS non-localhost URL in production.');
    }
  }

  const resolvedFrontend = frontendUrl || getFrontendUrl();
  return `${resolvedFrontend.replace(/\/+$/, '')}/logo-white.png`;
};

const LOCALHOST_URL_REGEX =
  /https?:\/\/(?:localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])(?::\d+)?/i;

/**
 * Final safeguard ensuring production outgoing emails never contain localhost or 127.0.0.1 URLs.
 */
export const assertNoLocalhostInProductionEmail = ({ html = '', text = '' }) => {
  if (!isHostedProductionEnv()) return;
  if (LOCALHOST_URL_REGEX.test(html) || LOCALHOST_URL_REGEX.test(text)) {
    throw new Error(
      'Blocked outgoing production email containing a localhost or 127.0.0.1 URL.'
    );
  }
};
