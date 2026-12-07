import { PaymentMethod } from '../types';

/**
 * Returns local calendar date string YYYY-MM-DD (prevents UTC midnight drift in UTC-3 / Argentina).
 */
export function getLocalDateKey(dateInput?: string | Date): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (Number.isNaN(d.getTime())) return new Date().toLocaleDateString('en-CA');
  return d.toLocaleDateString('en-CA'); // YYYY-MM-DD in local timezone
}

/**
 * Rounds monetary amounts cleanly to 2 decimal places avoiding IEEE-754 drift.
 */
export function roundCurrency(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Generates collision-resistant IDs using crypto.randomUUID when available.
 */
export function generateId(prefix: string): string {
  const uuid =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${uuid}`;
}

/**
 * Translates any PaymentMethod (including 'mixed') to Spanish UI/PDF/Excel labels.
 */
export function formatPaymentMethod(method: PaymentMethod | string): string {
  switch (method) {
    case 'cash':
      return 'Efectivo';
    case 'card':
      return 'Tarjeta';
    case 'transfer':
      return 'Transferencia';
    case 'cheque':
      return 'Cheque';
    case 'current_account':
      return 'Cuenta Corriente';
    case 'mixed':
      return 'Cobro Mixto';
    default:
      return String(method || '-');
  }
}

/**
 * Escapes HTML special characters to prevent Stored XSS in print windows / templates.
 */
export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Prevents CSV / Excel Formula Injection (=, +, -, @, tab, CR) on string cells.
 */
export function sanitizeSpreadsheetString(value: unknown): string {
  const str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

/**
 * Normalizes Argentine phone numbers to international WhatsApp format (549...).
 */
export function normalizeArgentinaWhatsApp(phone: string): string {
  let digits = (phone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  // Remove leading 00 if present
  if (digits.startsWith('00')) digits = digits.slice(2);
  // Already starts with 549
  if (digits.startsWith('549') && digits.length >= 12) return digits;
  // Starts with 54 without 9
  if (digits.startsWith('54') && digits.length >= 11) {
    const rest = digits.slice(2).replace(/^0/, '');
    return `549${rest}`;
  }
  // Local format like 011 15-6789-0123 or 011 4455-6677
  if (digits.startsWith('0')) digits = digits.slice(1);
  // Strip local mobile "15" after 2-4 digit area code when length >= 11
  if (digits.length === 12 && digits.slice(2, 4) === '15') {
    digits = digits.slice(0, 2) + digits.slice(4);
  } else if (digits.length === 12 && digits.slice(3, 5) === '15') {
    digits = digits.slice(0, 3) + digits.slice(5);
  } else if (digits.length === 12 && digits.slice(4, 6) === '15') {
    digits = digits.slice(0, 4) + digits.slice(6);
  }
  return `549${digits}`;
}
