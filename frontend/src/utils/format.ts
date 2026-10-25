/**
 * Formats minor currency units (e.g. paise / cents) into localized decimal strings.
 */
export function formatMoney(
  minorUnits: number = 0,
  currency: string = 'INR',
  locale: string = 'en-IN'
): string {
  const major = (minorUnits || 0) / 100;
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    return `${currency.toUpperCase()} ${major.toFixed(2)}`;
  }
}

/**
 * Formats ISO date string into human readable relative or absolute format.
 */
export function formatDate(isoDate?: string | Date): string {
  if (!isoDate) return '—';
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return '—';

  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const formatDateTime = formatDate;

/**
 * Normalizes phone display for readability.
 */
export function formatPhone(phone?: string): string {
  if (!phone) return '—';
  const clean = phone.replace(/[^\d+]/g, '');
  if (clean.length === 12 && clean.startsWith('91')) {
    return `+91 ${clean.slice(2, 7)} ${clean.slice(7)}`;
  }
  return clean.startsWith('+') ? clean : `+${clean}`;
}
