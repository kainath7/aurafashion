import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';

export const ALLOWED_MARKETPLACES = ['Amazon', 'Meesho', 'Flipkart', 'Myntra', 'Custom Store'];

export const FETCH_IMAGE_FAILURE_MESSAGE =
  'Product image could not be fetched. Please upload the marketplace product image manually.';

const BOT_PROTECTION_PATTERNS = [
  /robot\s*check/i,
  /enter\s+the\s+characters\s+you\s+see\s+below/i,
  /sorry,?\s+we\s+just\s+need\s+to\s+make\s+sure\s+you'?re\s+not\s+a\s+robot/i,
  /validatecaptcha/i,
  /cf-browser-verification/i,
  /just\s+a\s+moment\.\.\./i,
  /attention\s+required!\s*\|\s*cloudflare/i,
  /access\s+denied/i,
  /enable\s+javascript\s+and\s+cookies\s+to\s+continue/i,
  /are\s+you\s+a\s+human/i
];

const BLOCKED_TITLES = new Set([
  'robot check',
  'amazon.in',
  'amazon.com',
  'access denied',
  'just a moment...',
  'attention required! | cloudflare',
  '403 forbidden',
  '404 not found',
  'page not found'
]);

const NON_PRODUCT_IMAGE_PATTERN = /captcha|robot|spacer|pixel|1x1|blank\.gif|favicon|\.ico(\?|$)|\.svg(\?|$)/i;

/**
 * Validates that a string is a syntactically valid http/https URL without whitespace.
 */
export const isValidHttpUrl = (value) => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

/**
 * Validates an optional external image reference (empty, local /uploads/... path, or http/https URL).
 */
export const isValidExternalImageRef = (value) => {
  if (value === undefined || value === null || value === '') return true;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/uploads/') && !trimmed.includes('..') && !/\s/.test(trimmed)) {
    return true;
  }
  return isValidHttpUrl(trimmed);
};

/**
 * Normalizes a non-empty external image URL/path while preserving empty values (never injecting unrelated fallbacks).
 */
export const normalizeOptionalImageRef = (url, req = null) => {
  if (!url || typeof url !== 'string' || !url.trim()) {
    return '';
  }
  const trimmed = url.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  const cleanPath = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const baseUrl = (
    process.env.BACKEND_URL ||
    (req ? `${req.protocol}://${req.get('host')}` : 'http://localhost:5000')
  ).replace(/\/+$/, '');
  return `${baseUrl}${cleanPath}`;
};

/**
 * Detects marketplace name from a valid product URL hostname.
 */
export const detectMarketplaceFromUrl = (urlString) => {
  if (!isValidHttpUrl(urlString)) return 'Custom Store';
  try {
    const host = new URL(urlString.trim()).hostname.toLowerCase();
    if (/(^|\.)amazon\.[a-z.]+$/.test(host) || host === 'amzn.in' || host === 'amzn.to') {
      return 'Amazon';
    }
    if (/(^|\.)meesho\.com$/.test(host)) {
      return 'Meesho';
    }
    if (/(^|\.)flipkart\.com$/.test(host) || host === 'fkrt.it') {
      return 'Flipkart';
    }
    if (/(^|\.)myntra\.com$/.test(host) || host === 'myntr.it') {
      return 'Myntra';
    }
    return 'Custom Store';
  } catch {
    return 'Custom Store';
  }
};

const isPrivateOrReservedIp = (ip) => {
  if (!ip) return true;
  const normalized = ip.toLowerCase();
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(normalized.slice(7));
  }
  const ipVersion = net.isIP(normalized);
  if (ipVersion === 4) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some(Number.isNaN)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (ipVersion === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
    if (/^fe[89ab][0-9a-f]:/.test(normalized)) return true; // Link-local fe80::/10
    if (normalized.startsWith('ff')) return true; // Multicast
    return false;
  }
  return true;
};

/**
 * Prevents SSRF by verifying URL protocol and resolving hostname to non-private public IPs.
 */
export const assertSafePublicUrl = async (urlString, dnsLookup = dns.lookup) => {
  if (!isValidHttpUrl(urlString)) {
    throw new Error('Please provide a valid http:// or https:// product URL.');
  }

  const parsed = new URL(urlString.trim());
  const host = parsed.hostname.toLowerCase();

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Local or internal URLs are not permitted.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private or reserved IP addresses are not permitted.');
    }
    return parsed;
  }

  const records = await dnsLookup(host, { all: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error('Could not resolve product URL hostname.');
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Target URL resolved to a restricted private network address.');
    }
  }

  return parsed;
};

const extractAmazonAsin = (urlString) => {
  try {
    const parsed = new URL(urlString);
    const asinMatch =
      parsed.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|product)\/([A-Z0-9]{10})(?:[/?]|$)/i) ||
      parsed.searchParams.get('asin')?.match(/^([A-Z0-9]{10})$/i);
    return asinMatch ? asinMatch[1].toUpperCase() : null;
  } catch {
    return null;
  }
};

const getAmazonApiHostAndRegion = (urlString) => {
  try {
    const host = new URL(urlString).hostname.toLowerCase();
    if (host.endsWith('.co.uk')) return { host: 'webservices.amazon.co.uk', region: 'eu-west-1', marketplace: 'www.amazon.co.uk' };
    if (host.endsWith('.de')) return { host: 'webservices.amazon.de', region: 'eu-west-1', marketplace: 'www.amazon.de' };
    if (host.endsWith('.com')) return { host: 'webservices.amazon.com', region: 'us-east-1', marketplace: 'www.amazon.com' };
  } catch {
    // default to India
  }
  return {
    host: process.env.AMAZON_PAAPI_HOST || 'webservices.amazon.in',
    region: process.env.AMAZON_PAAPI_REGION || 'eu-west-1',
    marketplace: process.env.AMAZON_PAAPI_MARKETPLACE || 'www.amazon.in'
  };
};

/**
 * Priority 1: Official Amazon Product Advertising API 5.0 (only when credentials are configured).
 */
const fetchFromAmazonOfficialApi = async (productUrl, fetchImpl) => {
  const accessKey = process.env.AMAZON_PAAPI_ACCESS_KEY;
  const secretKey = process.env.AMAZON_PAAPI_SECRET_KEY;
  const partnerTag = process.env.AMAZON_PAAPI_PARTNER_TAG;
  if (!accessKey || !secretKey || !partnerTag) return null;

  const asin = extractAmazonAsin(productUrl);
  if (!asin) return null;

  const { host, region, marketplace } = getAmazonApiHostAndRegion(productUrl);
  const service = 'ProductAdvertisingAPI';
  const apiPath = '/paapi5/getitems';
  const target = 'com.amazon.paapi5.v1.ProductAdvertisingAPIv1.GetItems';

  const payload = JSON.stringify({
    ItemIds: [asin],
    Resources: ['Images.Primary.Large', 'Images.Primary.Medium', 'ItemInfo.Title'],
    PartnerTag: partnerTag,
    PartnerType: 'Associates',
    Marketplace: marketplace
  });

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = crypto.createHash('sha256').update(payload).digest('hex');

  const canonicalHeaders =
    `content-encoding:amz-1.0\n` +
    `content-type:application/json; charset=utf-8\n` +
    `host:${host}\n` +
    `x-amz-date:${amzDate}\n` +
    `x-amz-target:${target}\n`;
  const signedHeaders = 'content-encoding;content-type;host;x-amz-date;x-amz-target';
  const canonicalRequest = `POST\n${apiPath}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign =
    `AWS4-HMAC-SHA256\n${amzDate}\n${credentialScope}\n` +
    crypto.createHash('sha256').update(canonicalRequest).digest('hex');

  const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetchImpl(`https://${host}${apiPath}`, {
      method: 'POST',
      headers: {
        'content-encoding': 'amz-1.0',
        'content-type': 'application/json; charset=utf-8',
        host,
        'x-amz-date': amzDate,
        'x-amz-target': target,
        Authorization: authorization
      },
      body: payload,
      signal: controller.signal
    });
    if (!res.ok) return null;
    const data = await res.json();
    const item = data?.ItemsResult?.Items?.[0];
    if (!item) return null;

    const productTitle = item?.ItemInfo?.Title?.DisplayValue?.trim() || '';
    const productImage =
      item?.Images?.Primary?.Large?.URL || item?.Images?.Primary?.Medium?.URL || '';

    return {
      source: 'OFFICIAL_API',
      productTitle,
      productImage: isValidHttpUrl(productImage) ? productImage : ''
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Priority 1: Generic Authorized Product Feed Endpoint (when EXTERNAL_PRODUCT_FEED_URL is configured).
 */
const fetchFromAuthorizedFeed = async (productUrl, fetchImpl) => {
  const feedUrl = process.env.EXTERNAL_PRODUCT_FEED_URL;
  if (!feedUrl || !isValidHttpUrl(feedUrl)) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const targetUrl = new URL(feedUrl);
    targetUrl.searchParams.set('url', productUrl);

    const headers = { Accept: 'application/json' };
    if (process.env.EXTERNAL_PRODUCT_FEED_TOKEN) {
      headers.Authorization = `Bearer ${process.env.EXTERNAL_PRODUCT_FEED_TOKEN}`;
    }

    const res = await fetchImpl(targetUrl.toString(), { headers, signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const productTitle = typeof data?.productTitle === 'string' ? data.productTitle.trim() : '';
    const productImage =
      typeof data?.productImage === 'string' && isValidHttpUrl(data.productImage)
        ? data.productImage.trim()
        : '';

    if (!productTitle && !productImage) return null;
    return {
      source: 'AUTHORIZED_FEED',
      productTitle,
      productImage
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Priority 2: Official Flipkart Affiliate API (only when affiliate credentials are configured).
 */
const fetchFromFlipkartAffiliateApi = async (productUrl, fetchImpl) => {
  const affiliateId = process.env.FLIPKART_AFFILIATE_ID;
  const affiliateToken = process.env.FLIPKART_AFFILIATE_TOKEN;
  if (!affiliateId || !affiliateToken) return null;

  let pid = null;
  try {
    pid = new URL(productUrl).searchParams.get('pid');
  } catch {
    return null;
  }
  if (!pid) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetchImpl(
      `https://affiliate-api.flipkart.net/affiliate/1.0/product.json?id=${encodeURIComponent(pid)}`,
      {
        headers: {
          'Fk-Affiliate-Id': affiliateId,
          'Fk-Affiliate-Token': affiliateToken,
          Accept: 'application/json'
        },
        signal: controller.signal
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const info = data?.productBaseInfoV1;
    if (!info) return null;

    const productTitle = typeof info.title === 'string' ? info.title.trim() : '';
    const imageUrls = info.imageUrls || {};
    const candidateImage = imageUrls['800x800'] || imageUrls['400x400'] || imageUrls['200x200'] || '';

    return {
      source: 'OFFICIAL_AFFILIATE_API',
      productTitle,
      productImage: isValidHttpUrl(candidateImage) ? candidateImage : ''
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const decodeHtmlEntities = (str) => {
  if (!str) return '';
  return str
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x2F;/gi, '/')
    .replace(/\s+/g, ' ')
    .trim();
};

const parseHtmlAttributes = (tagString) => {
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match;
  while ((match = attrRegex.exec(tagString)) !== null) {
    const key = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeHtmlEntities(val);
  }
  return attrs;
};

const resolveCandidateImage = (rawUrl, baseUrl) => {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const resolved = new URL(rawUrl.trim(), baseUrl).toString();
    if (!isValidHttpUrl(resolved)) return '';
    if (NON_PRODUCT_IMAGE_PATTERN.test(resolved)) return '';
    return resolved;
  } catch {
    return '';
  }
};

const extractMetadataFromHtml = (html, finalUrl) => {
  if (!html || typeof html !== 'string') return { productTitle: '', productImage: '' };

  if (BOT_PROTECTION_PATTERNS.some((pattern) => pattern.test(html))) {
    return { blocked: true, productTitle: '', productImage: '' };
  }

  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  const metaMap = new Map();
  for (const tag of metaTags) {
    const attrs = parseHtmlAttributes(tag);
    const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (key && attrs.content && !metaMap.has(key)) {
      metaMap.set(key, attrs.content);
    }
  }

  let productTitle =
    metaMap.get('og:title') ||
    metaMap.get('twitter:title') ||
    '';

  let productImage = resolveCandidateImage(
    metaMap.get('og:image:secure_url') ||
      metaMap.get('og:image') ||
      metaMap.get('twitter:image') ||
      metaMap.get('twitter:image:src'),
    finalUrl
  );

  // Inspect JSON-LD Product schema if present
  if (!productTitle || !productImage) {
    const jsonLdMatches = html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
    for (const match of jsonLdMatches) {
      try {
        const parsed = JSON.parse(match[1]);
        const nodes = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.['@graph'])
          ? parsed['@graph']
          : [parsed];
        for (const node of nodes) {
          const types = Array.isArray(node?.['@type']) ? node['@type'] : [node?.['@type']];
          if (types.some((t) => typeof t === 'string' && t.toLowerCase() === 'product')) {
            if (!productTitle && typeof node.name === 'string') {
              productTitle = decodeHtmlEntities(node.name);
            }
            if (!productImage && node.image) {
              const rawImg = Array.isArray(node.image)
                ? typeof node.image[0] === 'string'
                  ? node.image[0]
                  : node.image[0]?.url
                : typeof node.image === 'string'
                ? node.image
                : node.image?.url;
              const resolved = resolveCandidateImage(rawImg, finalUrl);
              if (resolved) productImage = resolved;
            }
          }
        }
      } catch {
        // Ignore malformed JSON-LD blocks
      }
    }
  }

  // Fallback to <title> if no OpenGraph/JSON-LD title was found
  if (!productTitle) {
    const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (titleMatch) {
      productTitle = decodeHtmlEntities(titleMatch[1]);
    }
  }

  if (productTitle && BLOCKED_TITLES.has(productTitle.toLowerCase())) {
    productTitle = '';
  }

  return {
    blocked: false,
    productTitle: productTitle.slice(0, 200),
    productImage
  };
};

const safeFetchWithRedirects = async (urlString, fetchImpl, dnsLookup, maxRedirects = 3) => {
  let currentUrl = urlString;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertSafePublicUrl(currentUrl, dnsLookup);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    let response;
    try {
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'AuraFashion-LinkPreview/1.0',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9',
          'Accept-Language': 'en-IN,en;q=0.9'
        },
        signal: controller.signal
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location');
      if (!location) {
        return { response, finalUrl: currentUrl };
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return { response, finalUrl: currentUrl };
  }

  throw new Error('Too many redirects while checking external URL.');
};

const readBodyLimited = async (response, maxBytes = 512 * 1024) => {
  if (typeof response.text === 'function' && !response.body?.getReader) {
    const text = await response.text();
    return text.slice(0, maxBytes);
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    return (await response.text()).slice(0, maxBytes);
  }
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, maxBytes);
};

/**
 * Retrieves external product metadata strictly prioritizing:
 * 1. Official marketplace APIs / authorized product feeds
 * 2. Official affiliate APIs
 * 3. Non-evasive standards-compliant public OpenGraph/JSON-LD metadata (never bypassing bot blocks)
 */
export const fetchExternalProductMetadata = async (
  { productUrl, marketplace },
  { fetchImpl = fetch, dnsLookup = dns.lookup } = {}
) => {
  await assertSafePublicUrl(productUrl, dnsLookup);

  const normalizedUrl = productUrl.trim();
  const detectedMarketplace = detectMarketplaceFromUrl(normalizedUrl);
  const resolvedMarketplace =
    marketplace && ALLOWED_MARKETPLACES.includes(marketplace) && marketplace !== 'Custom Store'
      ? marketplace
      : detectedMarketplace;

  // Priority 1: Official Marketplace APIs or Authorized Product Feeds
  if (detectedMarketplace === 'Amazon') {
    const officialResult = await fetchFromAmazonOfficialApi(normalizedUrl, fetchImpl);
    if (officialResult) {
      const imageFetched = Boolean(officialResult.productImage);
      return {
        success: true,
        imageFetched,
        source: officialResult.source,
        marketplace: resolvedMarketplace,
        productUrl: normalizedUrl,
        productTitle: officialResult.productTitle,
        productImage: officialResult.productImage,
        message: imageFetched ? 'Product information fetched from Amazon API.' : FETCH_IMAGE_FAILURE_MESSAGE
      };
    }
  }

  const feedResult = await fetchFromAuthorizedFeed(normalizedUrl, fetchImpl);
  if (feedResult) {
    const imageFetched = Boolean(feedResult.productImage);
    return {
      success: true,
      imageFetched,
      source: feedResult.source,
      marketplace: resolvedMarketplace,
      productUrl: normalizedUrl,
      productTitle: feedResult.productTitle,
      productImage: feedResult.productImage,
      message: imageFetched ? 'Product information fetched from authorized product feed.' : FETCH_IMAGE_FAILURE_MESSAGE
    };
  }

  // Priority 2: Official Affiliate APIs
  if (detectedMarketplace === 'Flipkart') {
    const flipkartResult = await fetchFromFlipkartAffiliateApi(normalizedUrl, fetchImpl);
    if (flipkartResult) {
      const imageFetched = Boolean(flipkartResult.productImage);
      return {
        success: true,
        imageFetched,
        source: flipkartResult.source,
        marketplace: resolvedMarketplace,
        productUrl: normalizedUrl,
        productTitle: flipkartResult.productTitle,
        productImage: flipkartResult.productImage,
        message: imageFetched
          ? 'Product information fetched from Flipkart Affiliate API.'
          : FETCH_IMAGE_FAILURE_MESSAGE
      };
    }
  }

  // Priority 3: Polite, non-evasive OpenGraph/JSON-LD lookup on public pages
  try {
    const { response, finalUrl } = await safeFetchWithRedirects(normalizedUrl, fetchImpl, dnsLookup);
    if (!response.ok) {
      return {
        success: true,
        imageFetched: false,
        source: 'UNAVAILABLE',
        marketplace: resolvedMarketplace,
        productUrl: normalizedUrl,
        productTitle: '',
        productImage: '',
        message: FETCH_IMAGE_FAILURE_MESSAGE
      };
    }

    const contentType = (response.headers?.get?.('content-type') || '').toLowerCase();
    if (contentType && !contentType.includes('text/html') && !contentType.includes('application/xhtml')) {
      return {
        success: true,
        imageFetched: false,
        source: 'UNAVAILABLE',
        marketplace: resolvedMarketplace,
        productUrl: normalizedUrl,
        productTitle: '',
        productImage: '',
        message: FETCH_IMAGE_FAILURE_MESSAGE
      };
    }

    const html = await readBodyLimited(response);
    const extracted = extractMetadataFromHtml(html, finalUrl);

    if (extracted.blocked || !extracted.productImage) {
      return {
        success: true,
        imageFetched: false,
        source: 'UNAVAILABLE',
        marketplace: resolvedMarketplace,
        productUrl: normalizedUrl,
        productTitle: extracted.blocked ? '' : extracted.productTitle,
        productImage: '',
        message: FETCH_IMAGE_FAILURE_MESSAGE
      };
    }

    return {
      success: true,
      imageFetched: true,
      source: 'PUBLIC_METADATA',
      marketplace: resolvedMarketplace,
      productUrl: normalizedUrl,
      productTitle: extracted.productTitle,
      productImage: extracted.productImage,
      message: 'Product information fetched automatically.'
    };
  } catch {
    return {
      success: true,
      imageFetched: false,
      source: 'UNAVAILABLE',
      marketplace: resolvedMarketplace,
      productUrl: normalizedUrl,
      productTitle: '',
      productImage: '',
      message: FETCH_IMAGE_FAILURE_MESSAGE
    };
  }
};

/**
 * Parses, validates, and uploads any manually provided images for externalShoppingLinks.
 */
export const processExternalShoppingLinksInput = async (
  rawLinks,
  externalFiles = [],
  uploadFn
) => {
  if (rawLinks === undefined || rawLinks === null || rawLinks === '') {
    return [];
  }

  let parsed = rawLinks;
  if (typeof rawLinks === 'string') {
    try {
      parsed = JSON.parse(rawLinks);
    } catch {
      const err = new Error('Invalid externalShoppingLinks JSON format.');
      err.statusCode = 400;
      throw err;
    }
  }

  if (!Array.isArray(parsed)) {
    const err = new Error('externalShoppingLinks must be an array.');
    err.statusCode = 400;
    throw err;
  }

  const sanitizedLinks = [];

  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    if (!item || typeof item !== 'object') {
      const err = new Error(`External shopping link at position ${i + 1} is invalid.`);
      err.statusCode = 400;
      throw err;
    }

    const productUrl = typeof item.productUrl === 'string' ? item.productUrl.trim() : '';
    if (!isValidHttpUrl(productUrl)) {
      const err = new Error(
        `External shopping link #${i + 1} requires a valid http:// or https:// URL.`
      );
      err.statusCode = 400;
      throw err;
    }

    let marketplace = typeof item.marketplace === 'string' ? item.marketplace.trim() : '';
    if (!marketplace) {
      marketplace = detectMarketplaceFromUrl(productUrl);
    }
    if (!ALLOWED_MARKETPLACES.includes(marketplace)) {
      const err = new Error(
        `Invalid marketplace "${marketplace}" on external link #${i + 1}. Allowed: ${ALLOWED_MARKETPLACES.join(', ')}.`
      );
      err.statusCode = 400;
      throw err;
    }

    let productImage = typeof item.productImage === 'string' ? item.productImage.trim() : '';
    let productImagePublicId =
      typeof item.productImagePublicId === 'string' ? item.productImagePublicId.trim() : '';

    const uploadIndex =
      item.uploadImageIndex !== undefined && item.uploadImageIndex !== null && item.uploadImageIndex !== ''
        ? parseInt(item.uploadImageIndex, 10)
        : -1;

    if (!Number.isNaN(uploadIndex) && uploadIndex >= 0 && externalFiles[uploadIndex]) {
      const uploadResult = await uploadFn(
        externalFiles[uploadIndex].buffer,
        'aura_fashion/external_links'
      );
      productImage = uploadResult.url;
      productImagePublicId = uploadResult.public_id || '';
    } else if (!isValidExternalImageRef(productImage)) {
      const err = new Error(
        `External shopping link #${i + 1} has an invalid product image reference.`
      );
      err.statusCode = 400;
      throw err;
    }

    sanitizedLinks.push({
      ...(item._id ? { _id: item._id } : {}),
      marketplace,
      productUrl,
      productTitle:
        typeof item.productTitle === 'string' ? item.productTitle.trim().slice(0, 200) : '',
      productImage,
      productImagePublicId,
      customLabel:
        typeof item.customLabel === 'string' ? item.customLabel.trim().slice(0, 60) : '',
      enabled:
        item.enabled !== undefined
          ? item.enabled === true || item.enabled === 'true'
          : true
    });
  }

  return sanitizedLinks;
};
