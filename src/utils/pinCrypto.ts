import { DEFAULT_USER_LIMITS } from '../data/seedData';
import { StoreSettings, UserFunctionLimits } from '../types/pos';

const PIN_PATTERN = /^\d{4,8}$/;
const PBKDF2_ITERATIONS = 100_000;

export const ADMIN_FULL_LIMITS: UserFunctionLimits = {
  allowBranchChange: true,
  allowSalesReport: true,
  allowSaleReversal: true,
  allowDiscount: true,
  allowInventoryEdit: true,
  allowRestock: true,
  allowStockLedger: true,
  allowSettings: true,
};

export function isValidPinFormat(pin: string): boolean {
  return PIN_PATTERN.test(pin.trim());
}

export function generatePinSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function bytesToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function hashPin(pin: string, salt: string): Promise<string> {
  const cleanPin = pin.trim();
  const encoder = new TextEncoder();
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      encoder.encode(cleanPin),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derived = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: encoder.encode(`mingalar-mart-pos:${salt}`),
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    return bytesToHex(derived);
  }
  throw new Error('Web Crypto API is required to hash PINs securely.');
}

export async function verifyPin(
  pin: string,
  salt: string | null | undefined,
  expectedHash: string | null | undefined
): Promise<boolean> {
  if (!salt || !expectedHash) return false;
  if (!isValidPinFormat(pin)) return false;
  const computed = await hashPin(pin, salt);
  return constantTimeEqual(computed, expectedHash);
}

export function normalizeUserLimits(
  limits?: Partial<UserFunctionLimits> | null
): UserFunctionLimits {
  return {
    allowBranchChange: Boolean(limits?.allowBranchChange ?? DEFAULT_USER_LIMITS.allowBranchChange),
    allowSalesReport: Boolean(limits?.allowSalesReport ?? DEFAULT_USER_LIMITS.allowSalesReport),
    allowSaleReversal: Boolean(limits?.allowSaleReversal ?? DEFAULT_USER_LIMITS.allowSaleReversal),
    allowDiscount: Boolean(limits?.allowDiscount ?? DEFAULT_USER_LIMITS.allowDiscount),
    allowInventoryEdit: Boolean(limits?.allowInventoryEdit ?? DEFAULT_USER_LIMITS.allowInventoryEdit),
    allowRestock: Boolean(limits?.allowRestock ?? DEFAULT_USER_LIMITS.allowRestock),
    allowStockLedger: Boolean(limits?.allowStockLedger ?? DEFAULT_USER_LIMITS.allowStockLedger),
    allowSettings: Boolean(limits?.allowSettings ?? DEFAULT_USER_LIMITS.allowSettings),
  };
}

export function isPinConfigured(settings: StoreSettings): boolean {
  return Boolean(settings.adminPinHash && settings.pinSalt);
}

export function isPinLockActive(settings: StoreSettings): boolean {
  return settings.pinEnabled !== false && isPinConfigured(settings);
}
