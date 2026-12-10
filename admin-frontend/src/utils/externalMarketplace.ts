import { ExternalMarketplace, ExternalShoppingLink } from '../types';

export const MARKETPLACE_OPTIONS: ExternalMarketplace[] = [
  'Amazon',
  'Meesho',
  'Flipkart',
  'Myntra',
  'Custom Store'
];

export const FETCH_FAILED_MESSAGE =
  'Product image could not be fetched. Please upload the marketplace product image manually.';

export interface ExternalLinkDraft {
  clientKey: string;
  _id?: string;
  marketplace: ExternalMarketplace;
  productUrl: string;
  productTitle: string;
  productImage: string;
  productImagePublicId?: string;
  customLabel: string;
  enabled: boolean;
  uploadedFile?: File | null;
  uploadedPreviewUrl?: string;
  isEditing: boolean;
  isFetching: boolean;
  fetchStatusMessage?: string;
  fetchStatusType?: 'success' | 'warning' | 'error' | null;
  previewError: boolean;
  urlError?: string;
}

export const isValidHttpUrl = (value: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

export const detectMarketplaceFromUrl = (urlString: string): ExternalMarketplace => {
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

export const getDefaultLabelForMarketplace = (marketplace: ExternalMarketplace): string => {
  switch (marketplace) {
    case 'Amazon':
      return 'Shop on Amazon';
    case 'Meesho':
      return 'Buy on Meesho';
    case 'Flipkart':
      return 'View on Flipkart';
    case 'Myntra':
      return 'Shop on Myntra';
    default:
      return 'Visit Store';
  }
};

export const createClientKey = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `ext-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

export const externalLinksToDrafts = (links?: ExternalShoppingLink[]): ExternalLinkDraft[] => {
  if (!Array.isArray(links) || links.length === 0) return [];
  return links.map((link) => ({
    clientKey: link._id || createClientKey(),
    _id: link._id,
    marketplace: MARKETPLACE_OPTIONS.includes(link.marketplace)
      ? link.marketplace
      : 'Custom Store',
    productUrl: link.productUrl || '',
    productTitle: link.productTitle || '',
    productImage: link.productImage || '',
    productImagePublicId: link.productImagePublicId || '',
    customLabel: link.customLabel || '',
    enabled: link.enabled !== false,
    uploadedFile: null,
    uploadedPreviewUrl: '',
    isEditing: false,
    isFetching: false,
    fetchStatusMessage: '',
    fetchStatusType: null,
    previewError: false,
    urlError: ''
  }));
};
