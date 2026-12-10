import React, { useState } from 'react';
import { ArrowRight, ExternalLink, ShoppingBag, Store } from 'lucide-react';
import { ExternalMarketplace, ExternalShoppingLink } from '../types';
import { getImageUrl } from '../utils/imageUrl';

interface ExternalShoppingOptionsProps {
  links?: ExternalShoppingLink[];
  productName: string;
}

const isSafeHttpUrl = (value?: string): boolean => {
  if (!value || typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

const getDefaultButtonLabel = (marketplace: ExternalMarketplace): string => {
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
      return 'Shop at Store';
  }
};

interface MarketplaceBrandMeta {
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
  fallbackGradient: string;
  buttonHover: string;
}

const MARKETPLACE_STYLES: Record<ExternalMarketplace, MarketplaceBrandMeta> = {
  Amazon: {
    badgeBg: 'bg-amber-50',
    badgeText: 'text-amber-950',
    badgeBorder: 'border-amber-200',
    fallbackGradient: 'from-amber-50 via-stone-50 to-orange-50',
    buttonHover: 'group-hover:bg-[#FF9900] group-hover:text-stone-950'
  },
  Meesho: {
    badgeBg: 'bg-fuchsia-50',
    badgeText: 'text-fuchsia-950',
    badgeBorder: 'border-fuchsia-200',
    fallbackGradient: 'from-fuchsia-50 via-pink-50 to-stone-50',
    buttonHover: 'group-hover:bg-[#9F2089] group-hover:text-white'
  },
  Flipkart: {
    badgeBg: 'bg-blue-50',
    badgeText: 'text-blue-950',
    badgeBorder: 'border-blue-200',
    fallbackGradient: 'from-blue-50 via-sky-50 to-amber-50/40',
    buttonHover: 'group-hover:bg-[#2874F0] group-hover:text-white'
  },
  Myntra: {
    badgeBg: 'bg-rose-50',
    badgeText: 'text-rose-950',
    badgeBorder: 'border-rose-200',
    fallbackGradient: 'from-rose-50 via-pink-50 to-amber-50/40',
    buttonHover: 'group-hover:bg-[#FF3F6C] group-hover:text-white'
  },
  'Custom Store': {
    badgeBg: 'bg-[#FAF5F5]',
    badgeText: 'text-[#832729]',
    badgeBorder: 'border-[#EBD5D6]',
    fallbackGradient: 'from-[#FAF5F5] via-stone-50 to-amber-50/30',
    buttonHover: 'group-hover:bg-[#832729] group-hover:text-white'
  }
};

const MarketplaceLogoMark: React.FC<{ marketplace: ExternalMarketplace }> = ({ marketplace }) => {
  switch (marketplace) {
    case 'Amazon':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#232F3E" />
          <path
            d="M6.5 14.5c3.2 2.2 7.8 2.2 11-.2"
            stroke="#FF9900"
            strokeWidth="2"
            strokeLinecap="round"
            fill="none"
          />
          <path
            d="M15.8 12.6l2.1 1.4-1.3 2.1"
            stroke="#FF9900"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <text
            x="12"
            y="11.5"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="8.5"
            fontWeight="700"
            fontFamily="sans-serif"
          >
            a
          </text>
        </svg>
      );
    case 'Meesho':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#9F2089" />
          <path
            d="M6.5 16V8.5l2.7 4.2L12 8.5l2.8 4.2 2.7-4.2V16"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
      );
    case 'Flipkart':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#2874F0" />
          <path
            d="M9 17.5V7.5h6.2M9 12.3h4.8"
            stroke="#FFE500"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
      );
    case 'Myntra':
      return (
        <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#FF3F6C" />
          <path
            d="M6.5 16V8.5l3 4.5 2.5-3.8 2.5 3.8 3-4.5V16"
            stroke="#FFFFFF"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </svg>
      );
    default:
      return <Store className="w-4 h-4 text-[#832729] shrink-0" aria-hidden="true" />;
  }
};

interface ExternalLinkCardProps {
  link: ExternalShoppingLink;
  productName: string;
  isSingle: boolean;
}

const ExternalLinkCard: React.FC<ExternalLinkCardProps> = ({ link, productName, isSingle }) => {
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);

  const marketplace = MARKETPLACE_STYLES[link.marketplace]
    ? link.marketplace
    : 'Custom Store';
  const styles = MARKETPLACE_STYLES[marketplace];

  const hasImageRef = Boolean(link.productImage && link.productImage.trim());
  const resolvedImageSrc = hasImageRef ? getImageUrl(link.productImage) : '';
  const imageError = Boolean(resolvedImageSrc) && failedImageSrc === resolvedImageSrc;
  const showImage = Boolean(resolvedImageSrc) && !imageError;

  const ctaLabel = link.customLabel?.trim() || getDefaultButtonLabel(marketplace);
  const displayTitle = link.productTitle?.trim() || '';

  return (
    <a
      href={link.productUrl.trim()}
      target="_blank"
      rel="noopener noreferrer"
      className="group block rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#832729]"
    >
      <article
        className={`h-full rounded-xl border border-stone-200 bg-white overflow-hidden shadow-sm hover:border-[#832729]/45 hover:shadow-md hover:-translate-y-0.5 transition-all duration-300 motion-reduce:transition-none motion-reduce:transform-none flex ${
          isSingle ? 'flex-col sm:flex-row sm:items-stretch' : 'flex-col'
        }`}
      >
        {/* Marketplace Product Image (Never shows a broken image) */}
        <div
          className={`relative overflow-hidden bg-stone-50 shrink-0 ${
            isSingle
              ? 'w-full aspect-[16/10] sm:w-36 sm:aspect-square border-b sm:border-b-0 sm:border-r border-stone-100'
              : 'w-full aspect-[4/3] border-b border-stone-100'
          }`}
        >
          {showImage ? (
            <img
              src={resolvedImageSrc}
              alt={displayTitle || `${productName} on ${marketplace}`}
              loading="lazy"
              onError={() => setFailedImageSrc(resolvedImageSrc)}
              className="w-full h-full object-cover object-center group-hover:scale-105 transition-transform duration-500 motion-reduce:transition-none motion-reduce:transform-none"
            />
          ) : (
            <div
              className={`w-full h-full bg-gradient-to-br ${styles.fallbackGradient} flex flex-col items-center justify-center p-4 text-center gap-2`}
            >
              <div className="w-10 h-10 rounded-full bg-white/90 border border-stone-200/80 shadow-sm flex items-center justify-center">
                <ShoppingBag className="w-4 h-4 text-[#832729]" aria-hidden="true" />
              </div>
              <span className="text-[11px] font-semibold text-stone-600">
                {marketplace}
              </span>
            </div>
          )}

          {/* Subtle external indicator chip */}
          <span
            aria-hidden="true"
            className="absolute top-2.5 right-2.5 inline-flex items-center justify-center w-6 h-6 rounded-full bg-white/90 backdrop-blur-sm border border-stone-200/80 text-stone-600 group-hover:text-[#832729] shadow-sm"
          >
            <ExternalLink className="w-3 h-3" />
          </span>
        </div>

        {/* Card Content */}
        <div className="p-3.5 sm:p-4 flex flex-col flex-1 justify-between gap-3 min-w-0">
          <div className="space-y-1.5 min-w-0">
            {/* Marketplace Logo + Availability Label */}
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold border ${styles.badgeBg} ${styles.badgeText} ${styles.badgeBorder}`}
              >
                <MarketplaceLogoMark marketplace={marketplace} />
                <span>Available on {marketplace}</span>
              </span>
            </div>

            {/* Optional External Product Title */}
            {displayTitle && (
              <h3 className="text-xs sm:text-sm font-semibold text-stone-800 leading-snug line-clamp-2 break-words pt-0.5">
                {displayTitle}
              </h3>
            )}
          </div>

          {/* Clear Shopping CTA Button */}
          <div className="pt-1">
            <span
              className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-stone-900 text-white text-xs font-bold tracking-wide transition-colors duration-200 shadow-sm ${styles.buttonHover}`}
            >
              <span>{ctaLabel}</span>
              <ArrowRight
                className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transform-none"
                aria-hidden="true"
              />
              <ExternalLink className="w-3 h-3 opacity-80" aria-hidden="true" />
              <span className="sr-only"> (opens in a new tab)</span>
            </span>
          </div>
        </div>
      </article>
    </a>
  );
};

export const ExternalShoppingOptions: React.FC<ExternalShoppingOptionsProps> = ({
  links,
  productName
}) => {
  const visibleLinks = Array.isArray(links)
    ? links.filter((link) => link && link.enabled !== false && isSafeHttpUrl(link.productUrl))
    : [];

  // Render nothing at all if no enabled valid external shopping links exist
  if (visibleLinks.length === 0) {
    return null;
  }

  const isSingle = visibleLinks.length === 1;

  return (
    <div
      className="rounded-2xl border border-stone-200 bg-[#FCFBF9] p-4 sm:p-5 shadow-xs space-y-4"
      aria-labelledby="external-shopping-heading"
    >
      <div className="border-b border-stone-200/80 pb-3">
        <span className="text-[10px] font-bold uppercase tracking-widest text-[#832729] block mb-1">
          External Shopping Options
        </span>
        <h2
          id="external-shopping-heading"
          className="font-serif text-lg sm:text-xl font-bold text-stone-900"
        >
          Shop this product elsewhere
        </h2>
        <p className="text-xs text-stone-500 mt-0.5">
          Explore this garment on partner marketplaces in a new tab.
        </p>
      </div>

      <div
        className={
          isSingle
            ? 'grid grid-cols-1 gap-3.5'
            : 'grid grid-cols-1 sm:grid-cols-2 gap-3.5'
        }
      >
        {visibleLinks.map((link, idx) => (
          <ExternalLinkCard
            key={link._id || `${link.marketplace}-${link.productUrl}-${idx}`}
            link={link}
            productName={productName}
            isSingle={isSingle}
          />
        ))}
      </div>
    </div>
  );
};
