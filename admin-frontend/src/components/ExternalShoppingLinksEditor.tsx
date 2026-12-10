import React from 'react';
import {
  Plus,
  Trash2,
  ExternalLink,
  RefreshCw,
  Upload,
  ImageOff,
  Check,
  Edit3,
  AlertCircle,
  Store,
  X
} from 'lucide-react';
import api from '../services/api';
import { ExternalMarketplace } from '../types';
import { getImageUrl } from '../utils/imageUrl';
import {
  MARKETPLACE_OPTIONS,
  FETCH_FAILED_MESSAGE,
  ExternalLinkDraft,
  isValidHttpUrl,
  detectMarketplaceFromUrl,
  getDefaultLabelForMarketplace,
  createClientKey
} from '../utils/externalMarketplace';

interface ExternalShoppingLinksEditorProps {
  links: ExternalLinkDraft[];
  onChange: React.Dispatch<React.SetStateAction<ExternalLinkDraft[]>>;
}

const MARKETPLACE_BADGE_STYLES: Record<ExternalMarketplace, string> = {
  Amazon: 'bg-amber-50 text-amber-900 border-amber-200',
  Meesho: 'bg-fuchsia-50 text-fuchsia-900 border-fuchsia-200',
  Flipkart: 'bg-blue-50 text-blue-900 border-blue-200',
  Myntra: 'bg-rose-50 text-rose-900 border-rose-200',
  'Custom Store': 'bg-slate-100 text-slate-800 border-slate-200'
};

export const ExternalShoppingLinksEditor: React.FC<ExternalShoppingLinksEditorProps> = ({
  links,
  onChange
}) => {
  const updateLink = (
    clientKey: string,
    updater: (current: ExternalLinkDraft) => ExternalLinkDraft
  ) => {
    onChange((prev) =>
      prev.map((item) => (item.clientKey === clientKey ? updater(item) : item))
    );
  };

  const handleAddLink = () => {
    const newDraft: ExternalLinkDraft = {
      clientKey: createClientKey(),
      marketplace: 'Amazon',
      productUrl: '',
      productTitle: '',
      productImage: '',
      productImagePublicId: '',
      customLabel: '',
      enabled: true,
      uploadedFile: null,
      uploadedPreviewUrl: '',
      isEditing: true,
      isFetching: false,
      fetchStatusMessage: '',
      fetchStatusType: null,
      previewError: false,
      urlError: ''
    };
    onChange((prev) => [...prev, newDraft]);
  };

  const handleDeleteLink = (clientKey: string) => {
    onChange((prev) => {
      const target = prev.find((l) => l.clientKey === clientKey);
      if (target?.uploadedPreviewUrl) {
        URL.revokeObjectURL(target.uploadedPreviewUrl);
      }
      return prev.filter((l) => l.clientKey !== clientKey);
    });
  };

  const handleFetchMetadata = async (clientKey: string, overrideUrl?: string) => {
    const target = links.find((l) => l.clientKey === clientKey);
    const rawUrl = (overrideUrl !== undefined ? overrideUrl : target?.productUrl || '').trim();

    if (!isValidHttpUrl(rawUrl)) {
      updateLink(clientKey, (curr) => ({
        ...curr,
        urlError: 'Please enter a valid http:// or https:// marketplace URL.',
        isFetching: false
      }));
      return;
    }

    const detected = detectMarketplaceFromUrl(rawUrl);

    updateLink(clientKey, (curr) => ({
      ...curr,
      marketplace: detected !== 'Custom Store' ? detected : curr.marketplace,
      urlError: '',
      isFetching: true,
      fetchStatusMessage: 'Attempting to fetch marketplace product details...',
      fetchStatusType: null
    }));

    try {
      const res = await api.post('/products/external-metadata', {
        productUrl: rawUrl,
        marketplace: detected !== 'Custom Store' ? detected : target?.marketplace
      });

      const data = res.data || {};
      const resolvedMarketplace = MARKETPLACE_OPTIONS.includes(data.marketplace)
        ? (data.marketplace as ExternalMarketplace)
        : detected;

      updateLink(clientKey, (curr) => {
        const hasManualUpload = Boolean(curr.uploadedFile);
        const fetchedImage =
          data.imageFetched && typeof data.productImage === 'string'
            ? data.productImage.trim()
            : '';

        const nextTitle =
          typeof data.productTitle === 'string' && data.productTitle.trim() && !curr.productTitle.trim()
            ? data.productTitle.trim()
            : curr.productTitle;

        if (hasManualUpload) {
          return {
            ...curr,
            marketplace: resolvedMarketplace,
            productUrl: data.productUrl || rawUrl,
            productTitle: nextTitle,
            isFetching: false,
            fetchStatusType: 'success',
            fetchStatusMessage: nextTitle
              ? 'Product title updated; keeping your manually uploaded image.'
              : 'Keeping your manually uploaded product image.'
          };
        }

        if (fetchedImage) {
          return {
            ...curr,
            marketplace: resolvedMarketplace,
            productUrl: data.productUrl || rawUrl,
            productTitle: nextTitle,
            productImage: fetchedImage,
            productImagePublicId: '',
            previewError: false,
            isFetching: false,
            fetchStatusType: 'success',
            fetchStatusMessage: data.message || 'Product details fetched automatically.'
          };
        }

        return {
          ...curr,
          marketplace: resolvedMarketplace,
          productUrl: data.productUrl || rawUrl,
          productTitle: nextTitle,
          productImage: '',
          productImagePublicId: '',
          previewError: false,
          isFetching: false,
          fetchStatusType: 'warning',
          fetchStatusMessage: FETCH_FAILED_MESSAGE
        };
      });
    } catch {
      updateLink(clientKey, (curr) => ({
        ...curr,
        isFetching: false,
        fetchStatusType: 'warning',
        fetchStatusMessage: curr.uploadedFile
          ? 'Automatic metadata fetch unavailable; keeping your uploaded image.'
          : FETCH_FAILED_MESSAGE
      }));
    }
  };

  const handleManualImageUpload = (
    clientKey: string,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      updateLink(clientKey, (curr) => ({
        ...curr,
        fetchStatusType: 'error',
        fetchStatusMessage: 'Only image files (JPEG, PNG, WEBP) are allowed.'
      }));
      return;
    }

    if (file.size > 10 * 1024 * 1024) {
      updateLink(clientKey, (curr) => ({
        ...curr,
        fetchStatusType: 'error',
        fetchStatusMessage: 'Uploaded image must be 10MB or smaller.'
      }));
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    updateLink(clientKey, (curr) => {
      if (curr.uploadedPreviewUrl) {
        URL.revokeObjectURL(curr.uploadedPreviewUrl);
      }
      return {
        ...curr,
        uploadedFile: file,
        uploadedPreviewUrl: previewUrl,
        previewError: false,
        fetchStatusType: 'success',
        fetchStatusMessage: 'Manual marketplace image uploaded and ready to save.'
      };
    });
  };

  const handleRemoveImage = (clientKey: string) => {
    updateLink(clientKey, (curr) => {
      if (curr.uploadedPreviewUrl) {
        URL.revokeObjectURL(curr.uploadedPreviewUrl);
      }
      return {
        ...curr,
        uploadedFile: null,
        uploadedPreviewUrl: '',
        productImage: '',
        productImagePublicId: '',
        previewError: false,
        fetchStatusMessage: '',
        fetchStatusType: null
      };
    });
  };

  const handlePreviewImageError = (clientKey: string) => {
    updateLink(clientKey, (curr) => ({
      ...curr,
      previewError: true,
      fetchStatusType: 'warning',
      fetchStatusMessage: FETCH_FAILED_MESSAGE
    }));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-1 border-b">
        <div>
          <h3 className="font-bold text-slate-800 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
            <Store className="w-3.5 h-3.5 text-[#832729]" />
            4. External Shopping Links (Optional)
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Link this garment to Amazon, Meesho, Flipkart, Myntra, or another store. Leave empty if sold exclusively on Aura Fashion.
          </p>
        </div>

        <button
          type="button"
          onClick={handleAddLink}
          className="px-3 py-1.5 bg-slate-900 hover:bg-[#832729] text-white rounded-lg text-[11px] font-bold uppercase tracking-wider flex items-center gap-1.5 transition-colors self-start sm:self-auto shrink-0"
        >
          <Plus className="w-3.5 h-3.5" /> Add External Link
        </button>
      </div>

      {links.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-4 text-center space-y-1.5">
          <p className="text-xs font-semibold text-slate-700">
            No external shopping links added
          </p>
          <p className="text-[11px] text-slate-500">
            Optional — you can save this product without external marketplace links, and nothing will appear on the product page.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {links.map((link, index) => {
            const activePreviewSrc = link.uploadedPreviewUrl
              ? link.uploadedPreviewUrl
              : link.productImage.trim()
              ? getImageUrl(link.productImage)
              : '';

            const marketplaceId = `ext-marketplace-${link.clientKey}`;
            const urlId = `ext-url-${link.clientKey}`;
            const labelId = `ext-label-${link.clientKey}`;
            const titleId = `ext-title-${link.clientKey}`;
            const imageFallbackId = `ext-img-url-${link.clientKey}`;
            const uploadId = `ext-img-upload-${link.clientKey}`;
            const switchId = `ext-enabled-${link.clientKey}`;

            const effectiveLabel =
              link.customLabel.trim() || getDefaultLabelForMarketplace(link.marketplace);

            return (
              <div
                key={link.clientKey}
                className={`rounded-xl border transition-colors ${
                  link.enabled
                    ? 'border-slate-200 bg-white shadow-xs'
                    : 'border-slate-200 bg-slate-50/80 opacity-85'
                }`}
              >
                {/* Link Header Bar */}
                <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-b border-slate-100">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                        MARKETPLACE_BADGE_STYLES[link.marketplace]
                      }`}
                    >
                      {link.marketplace}
                    </span>
                    <span className="font-bold text-slate-800 truncate">
                      {link.productTitle.trim() || effectiveLabel}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                        link.enabled
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {link.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {/* Accessible Switch Control */}
                    <label
                      htmlFor={switchId}
                      className="inline-flex items-center gap-2 cursor-pointer select-none"
                    >
                      <span className="text-[11px] font-semibold text-slate-600">
                        {link.enabled ? 'Visible' : 'Hidden'}
                      </span>
                      <span className="relative inline-flex items-center">
                        <input
                          id={switchId}
                          type="checkbox"
                          role="switch"
                          aria-checked={link.enabled}
                          checked={link.enabled}
                          onChange={(e) =>
                            updateLink(link.clientKey, (curr) => ({
                              ...curr,
                              enabled: e.target.checked
                            }))
                          }
                          className="sr-only peer"
                        />
                        <span className="w-9 h-5 bg-slate-300 rounded-full transition-colors peer-checked:bg-[#832729] peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#832729]" />
                        <span className="absolute left-0.5 top-0.5 w-4 h-4 bg-white rounded-full shadow-xs transition-transform peer-checked:translate-x-4" />
                      </span>
                    </label>

                    <button
                      type="button"
                      onClick={() =>
                        updateLink(link.clientKey, (curr) => ({
                          ...curr,
                          isEditing: !curr.isEditing
                        }))
                      }
                      className="px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold text-[11px] flex items-center gap-1"
                    >
                      {link.isEditing ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600" /> Done
                        </>
                      ) : (
                        <>
                          <Edit3 className="w-3.5 h-3.5" /> Edit
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => handleDeleteLink(link.clientKey)}
                      aria-label={`Delete ${link.marketplace} link #${index + 1}`}
                      className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50 transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Collapsed Summary View */}
                {!link.isEditing ? (
                  <div className="p-3.5 flex items-center gap-3.5">
                    <div className="w-16 h-16 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden shrink-0 flex items-center justify-center">
                      {activePreviewSrc && !link.previewError ? (
                        <img
                          src={activePreviewSrc}
                          alt={`${link.marketplace} preview`}
                          onError={() => handlePreviewImageError(link.clientKey)}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageOff className="w-5 h-5 text-slate-400" aria-hidden="true" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-xs font-bold text-slate-800 truncate">
                        Button: {effectiveLabel}
                      </p>
                      {link.productTitle && (
                        <p className="text-[11px] text-slate-600 truncate">
                          Title: {link.productTitle}
                        </p>
                      )}
                      <p className="text-[11px] text-slate-400 truncate flex items-center gap-1">
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                        {link.productUrl || 'No URL entered yet — click Edit to configure'}
                      </p>
                      {link.urlError && (
                        <p className="text-[11px] text-rose-600 font-semibold">{link.urlError}</p>
                      )}
                    </div>
                  </div>
                ) : (
                  /* Expanded Edit View */
                  <div className="p-4 space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label
                          htmlFor={marketplaceId}
                          className="font-bold text-slate-700 block mb-1"
                        >
                          Marketplace *
                        </label>
                        <select
                          id={marketplaceId}
                          value={link.marketplace}
                          onChange={(e) =>
                            updateLink(link.clientKey, (curr) => ({
                              ...curr,
                              marketplace: e.target.value as ExternalMarketplace
                            }))
                          }
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-xs font-semibold"
                        >
                          {MARKETPLACE_OPTIONS.map((mp) => (
                            <option key={mp} value={mp}>
                              {mp}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="sm:col-span-2">
                        <label
                          htmlFor={urlId}
                          className="font-bold text-slate-700 block mb-1"
                        >
                          External Product URL *
                        </label>
                        <div className="flex gap-2">
                          <input
                            id={urlId}
                            type="url"
                            value={link.productUrl}
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            aria-invalid={Boolean(link.urlError)}
                            aria-describedby={link.urlError ? `${urlId}-err` : undefined}
                            onChange={(e) => {
                              const nextUrl = e.target.value;
                              updateLink(link.clientKey, (curr) => ({
                                ...curr,
                                productUrl: nextUrl,
                                urlError: ''
                              }));
                            }}
                            onBlur={(e) => {
                              const val = e.target.value.trim();
                              if (val && !isValidHttpUrl(val)) {
                                updateLink(link.clientKey, (curr) => ({
                                  ...curr,
                                  urlError:
                                    'Please enter a valid http:// or https:// product URL.'
                                }));
                              }
                            }}
                            onPaste={(e) => {
                              const inputEl = e.currentTarget;
                              setTimeout(() => {
                                const pastedVal = inputEl.value.trim();
                                if (isValidHttpUrl(pastedVal)) {
                                  handleFetchMetadata(link.clientKey, pastedVal);
                                }
                              }, 0);
                            }}
                            placeholder="https://www.amazon.in/dp/... or Meesho/Flipkart/Myntra URL"
                            className={`flex-1 px-3 py-2 border rounded-lg text-xs ${
                              link.urlError ? 'border-rose-500 bg-rose-50/40' : 'border-slate-300'
                            }`}
                          />
                          <button
                            type="button"
                            disabled={link.isFetching || !link.productUrl.trim()}
                            onClick={() => handleFetchMetadata(link.clientKey)}
                            className="px-3 py-2 border border-slate-300 hover:border-[#832729] hover:text-[#832729] rounded-lg font-bold text-[11px] flex items-center gap-1.5 bg-slate-50 disabled:opacity-50 shrink-0"
                          >
                            <RefreshCw
                              className={`w-3.5 h-3.5 ${link.isFetching ? 'animate-spin' : ''}`}
                              aria-hidden="true"
                            />
                            {link.isFetching ? 'Fetching...' : 'Fetch Info'}
                          </button>
                        </div>
                        {link.urlError && (
                          <p id={`${urlId}-err`} className="text-[11px] text-rose-600 mt-1 font-medium">
                            {link.urlError}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label
                          htmlFor={labelId}
                          className="font-bold text-slate-700 block mb-1"
                        >
                          Custom Button Label (Optional)
                        </label>
                        <input
                          id={labelId}
                          type="text"
                          maxLength={60}
                          value={link.customLabel}
                          onChange={(e) =>
                            updateLink(link.clientKey, (curr) => ({
                              ...curr,
                              customLabel: e.target.value
                            }))
                          }
                          placeholder={`e.g. ${getDefaultLabelForMarketplace(link.marketplace)}`}
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor={titleId}
                          className="font-bold text-slate-700 block mb-1"
                        >
                          Marketplace Product Title (Optional)
                        </label>
                        <input
                          id={titleId}
                          type="text"
                          maxLength={200}
                          value={link.productTitle}
                          onChange={(e) =>
                            updateLink(link.clientKey, (curr) => ({
                              ...curr,
                              productTitle: e.target.value
                            }))
                          }
                          placeholder="Auto-filled when available or enter manually"
                          className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                        />
                      </div>
                    </div>

                    {/* Fetch Status Banner */}
                    {link.fetchStatusMessage && (
                      <div
                        role="status"
                        aria-live="polite"
                        className={`p-2.5 rounded-lg text-[11px] flex items-start gap-2 border ${
                          link.fetchStatusType === 'success'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : link.fetchStatusType === 'error'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : 'bg-amber-50 text-amber-900 border-amber-200'
                        }`}
                      >
                        <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                        <span>{link.fetchStatusMessage}</span>
                      </div>
                    )}

                    {/* Marketplace Image Preview + Manual Upload / URL Fallback */}
                    <div className="flex flex-col sm:flex-row gap-4 items-start bg-slate-50 p-3 rounded-xl border border-slate-200">
                      {/* Preview Box (never displays a broken image) */}
                      <div className="w-24 h-24 rounded-lg border border-slate-200 bg-white overflow-hidden shrink-0 flex flex-col items-center justify-center relative">
                        {activePreviewSrc && !link.previewError ? (
                          <>
                            <img
                              src={activePreviewSrc}
                              alt={`${link.marketplace} product preview`}
                              onError={() => handlePreviewImageError(link.clientKey)}
                              className="w-full h-full object-cover"
                            />
                            <button
                              type="button"
                              onClick={() => handleRemoveImage(link.clientKey)}
                              aria-label="Remove marketplace image"
                              className="absolute top-1 right-1 bg-rose-600 hover:bg-rose-700 text-white rounded-full p-0.5 shadow-xs"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </>
                        ) : (
                          <div className="text-center p-2 text-slate-400 space-y-1">
                            <ImageOff className="w-5 h-5 mx-auto" aria-hidden="true" />
                            <span className="block text-[9px] leading-tight">No preview</span>
                          </div>
                        )}
                      </div>

                      <div className="flex-1 w-full space-y-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <label
                            htmlFor={uploadId}
                            className="cursor-pointer px-3 py-1.5 bg-white border border-slate-300 hover:border-[#832729] rounded-lg font-semibold text-slate-700 text-[11px] inline-flex items-center gap-1.5 shadow-sm"
                          >
                            <Upload className="w-3.5 h-3.5 text-[#832729]" aria-hidden="true" />
                            <span>
                              {link.uploadedFile ? 'Replace Uploaded Image' : 'Upload Marketplace Image'}
                            </span>
                            <input
                              id={uploadId}
                              type="file"
                              accept="image/*"
                              onChange={(e) => handleManualImageUpload(link.clientKey, e)}
                              className="sr-only"
                            />
                          </label>

                          {link.uploadedFile && (
                            <span className="text-[11px] text-emerald-700 font-semibold truncate max-w-[180px]">
                              {link.uploadedFile.name}
                            </span>
                          )}
                        </div>

                        <div>
                          <label
                            htmlFor={imageFallbackId}
                            className="text-[11px] font-semibold text-slate-600 block mb-1"
                          >
                            Or paste marketplace image URL (fallback)
                          </label>
                          <input
                            id={imageFallbackId}
                            type="url"
                            value={link.uploadedFile ? '' : link.productImage}
                            disabled={Boolean(link.uploadedFile)}
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            onChange={(e) => {
                              const val = e.target.value;
                              updateLink(link.clientKey, (curr) => ({
                                ...curr,
                                productImage: val,
                                productImagePublicId: '',
                                previewError: false,
                                fetchStatusMessage: '',
                                fetchStatusType: null
                              }));
                            }}
                            placeholder={
                              link.uploadedFile
                                ? 'Using manually uploaded file (click X on preview to switch)'
                                : 'https://... (optional fallback image URL)'
                            }
                            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-[11px] disabled:bg-slate-100 disabled:text-slate-400"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
