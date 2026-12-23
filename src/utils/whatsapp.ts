/**
 * Builds a clean https://wa.me URL for Mexican 10-digit numbers (auto-prefixing 52)
 * or international numbers, with a pre-filled Spanish clinical message.
 */
export function buildWhatsAppUrl(phone: string | null | undefined, message: string): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  const normalized = digits.length === 10 ? `52${digits}` : digits;
  const encoded = encodeURIComponent(message);
  return normalized ? `https://wa.me/${normalized}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

export function openWhatsAppChat(phone: string | null | undefined, message: string): void {
  const url = buildWhatsAppUrl(phone, message);
  if (window.podologiaAPI?.openExternalUrl) {
    void window.podologiaAPI.openExternalUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}
