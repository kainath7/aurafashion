import api from '../services/api';

/**
 * Downloads an admin-protected binary endpoint (PDF/XLSX) with the Bearer token attached.
 */
export const downloadAuthenticatedFile = async (
  endpoint: string,
  filename: string,
  openInline: boolean = false
): Promise<void> => {
  const response = await api.get(endpoint, { responseType: 'blob' });
  const rawContentType = response.headers?.['content-type'];
  const contentType =
    typeof rawContentType === 'string' && rawContentType.trim()
      ? rawContentType
      : 'application/octet-stream';
  const blob = new Blob([response.data], { type: contentType });
  const blobUrl = URL.createObjectURL(blob);

  if (openInline) {
    const win = window.open(blobUrl, '_blank', 'noopener,noreferrer');
    if (win) {
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      return;
    }
  }

  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10000);
};
