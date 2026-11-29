import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Delete,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { DEFAULT_USER_LIMITS } from '../data/seedData';
import { Language, StoreSettings, UserFunctionLimits, UserRole } from '../types/pos';
import { playSelectFeedback } from '../utils/formatters';
import {
  generatePinSalt,
  hashPin,
  isValidPinFormat,
  normalizeUserLimits,
  verifyPin,
} from '../utils/pinCrypto';

export type PinModalMode = 'setup' | 'unlock' | 'elevate';

export const USER_LIMIT_ITEMS: Array<{
  key: keyof UserFunctionLimits;
  labelMm: string;
  labelEn: string;
  descMm: string;
  descEn: string;
}> = [
  {
    key: 'allowBranchChange',
    labelMm: 'ဆိုင်ခွဲ ပြောင်းလဲခြင်း (Branch Change)',
    labelEn: 'Branch Change & Management',
    descMm: 'ဆိုင်ခွဲပြောင်းရန်နှင့် ဆိုင်ခွဲအသစ်ထည့်/ပြင်ရန်',
    descEn: 'Switch active store branches or edit branch list',
  },
  {
    key: 'allowSalesReport',
    labelMm: 'အရောင်းအစီရင်ခံစာ (Sales Report)',
    labelEn: 'Sales Report & Profit Dashboard',
    descMm: 'နေ့စဉ်/လစဉ် အရောင်းနှင့် အမြတ်စာရင်းကြည့်ရန်',
    descEn: 'View revenue, gross profit, margins, and invoice history',
  },
  {
    key: 'allowSaleReversal',
    labelMm: 'အရောင်းပြန်အမ်း/ပယ်ဖျက်ခြင်း (Sale Reversal)',
    labelEn: 'Sale Reversal & Refunds',
    descMm: 'ရောင်းပြီးသား ဘောင်ချာများကို ပြန်အမ်း/ပယ်ဖျက်ရန်',
    descEn: 'Void invoices or issue partial item refunds',
  },
  {
    key: 'allowDiscount',
    labelMm: 'လျှော့စျေးပေးခြင်း (Discount)',
    labelEn: 'Apply Cart Discounts',
    descMm: 'POS ငွေရှင်းရာတွင် လျှော့စျေး (Ks) ထည့်သွင်းရန်',
    descEn: 'Enter manual discount amounts at checkout',
  },
  {
    key: 'allowInventoryEdit',
    labelMm: 'ကုန်ပစ္စည်း ထည့်/ပြင်/ဖျက် (Inventory Edit)',
    labelEn: 'Add, Edit & Delete Products / CSV',
    descMm: 'ပစ္စည်းအသစ်ထည့်ရန်၊ စျေးနှုန်းပြင်ရန်၊ ဖျက်ရန်နှင့် CSV တင်ရန်',
    descEn: 'Create, edit, delete SKUs and import CSV catalog',
  },
  {
    key: 'allowRestock',
    labelMm: 'စတော့ဖြည့်ခြင်းနှင့် ဆိုင်ခွဲလွှဲခြင်း (Restock)',
    labelEn: 'Restock & Branch Transfers',
    descMm: 'လက်ကျန်ဖြည့်တင်းရန်၊ ညှိနှိုင်းရန်နှင့် ဆိုင်ခွဲစတော့လွှဲရန်',
    descEn: 'Adjust inventory stock and transfer across branches',
  },
  {
    key: 'allowStockLedger',
    labelMm: 'စတော့မှတ်တမ်း (Stock Ledger)',
    labelEn: 'Stock Ledger History',
    descMm: 'အဝင်အထွက် စတော့မှတ်တမ်းစာရင်း ကြည့်ရှုရန်',
    descEn: 'View stock movement audit ledger',
  },
  {
    key: 'allowSettings',
    labelMm: 'ဆက်တင်နှင့် Sync/Backup (Settings)',
    labelEn: 'Settings, Cloud Sync & Backup',
    descMm: 'ဆိုင်အချက်အလက်၊ Sync နှင့် Backup များ စီမံရန်',
    descEn: 'Access Settings, Firestore sync, and backup tools',
  },
];

interface PinLockModalProps {
  isOpen: boolean;
  mode: PinModalMode;
  settings: StoreSettings;
  branchLabel?: string;
  lang: Language;
  promptReason?: string | null;
  onChangeLang: (next: Language) => void;
  onUnlockSuccess: (role: UserRole) => void;
  onCompleteSetup: (payload: {
    pinEnabled: boolean;
    pinSalt?: string;
    adminPinHash?: string;
    userPinHash?: string | null;
    userLimits: UserFunctionLimits;
  }) => Promise<void>;
  onClose?: () => void;
}

const MAX_ATTEMPTS = 5;
const LOCKOUT_SECONDS = 15;

export const PinLockModal: React.FC<PinLockModalProps> = ({
  isOpen,
  mode,
  settings,
  branchLabel,
  lang,
  promptReason,
  onChangeLang,
  onUnlockSuccess,
  onCompleteSetup,
  onClose,
}) => {
  // Unlock / Elevate state
  const [pinEntry, setPinEntry] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutUntil, setLockoutUntil] = useState<number | null>(null);
  const [cooldownLeft, setCooldownLeft] = useState(0);

  // First-run setup state
  const [adminPin, setAdminPin] = useState('');
  const [adminPinConfirm, setAdminPinConfirm] = useState('');
  const [userPin, setUserPin] = useState('');
  const [userPinConfirm, setUserPinConfirm] = useState('');
  const [showPins, setShowPins] = useState(false);
  const [setupLimits, setSetupLimits] = useState<UserFunctionLimits>(() =>
    normalizeUserLimits(settings.userLimits ?? DEFAULT_USER_LIMITS)
  );
  const [savingSetup, setSavingSetup] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setPinEntry('');
      setErrorMsg(null);
      setVerifying(false);
    }
  }, [isOpen, mode]);

  useEffect(() => {
    if (!lockoutUntil) {
      setCooldownLeft(0);
      return;
    }
    const tick = () => {
      const rem = Math.ceil((lockoutUntil - Date.now()) / 1000);
      if (rem <= 0) {
        setLockoutUntil(null);
        setCooldownLeft(0);
        setFailedAttempts(0);
        setErrorMsg(null);
      } else {
        setCooldownLeft(rem);
      }
    };
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [lockoutUntil]);

  const handleSubmitPin = useCallback(
    async (candidateOverride?: string) => {
      const candidate = (candidateOverride ?? pinEntry).trim();
      if (verifying) return;
      if (lockoutUntil && lockoutUntil > Date.now()) {
        return;
      }
      if (!isValidPinFormat(candidate)) {
        setErrorMsg(
          lang === 'mm'
            ? 'PIN နံပါတ် ၄ လုံးမှ ၈ လုံးအတွင်း ထည့်သွင်းပါ'
            : 'Please enter a 4 to 8 digit PIN'
        );
        return;
      }

      setVerifying(true);
      setErrorMsg(null);
      try {
        const isAdmin = await verifyPin(candidate, settings.pinSalt, settings.adminPinHash);
        if (isAdmin) {
          playSelectFeedback('success');
          setFailedAttempts(0);
          setPinEntry('');
          onUnlockSuccess('admin');
          return;
        }

        if (mode === 'unlock' && settings.userPinHash) {
          const isStaff = await verifyPin(candidate, settings.pinSalt, settings.userPinHash);
          if (isStaff) {
            playSelectFeedback('success');
            setFailedAttempts(0);
            setPinEntry('');
            onUnlockSuccess('user');
            return;
          }
        }

        playSelectFeedback('error');
        const nextFailed = failedAttempts + 1;
        setFailedAttempts(nextFailed);
        setPinEntry('');
        if (nextFailed >= MAX_ATTEMPTS) {
          setLockoutUntil(Date.now() + LOCKOUT_SECONDS * 1000);
          setErrorMsg(
            lang === 'mm'
              ? `PIN မှားယွင်းမှု များလွန်းပါသည် — ${LOCKOUT_SECONDS} စက္ကန့် စောင့်ပေးပါ`
              : `Too many wrong PIN attempts — wait ${LOCKOUT_SECONDS}s`
          );
        } else if (mode === 'elevate') {
          setErrorMsg(
            lang === 'mm'
              ? 'Admin PIN မမှန်ကန်ပါ — Admin PIN ထည့်သွင်းပေးပါ'
              : 'Incorrect Admin PIN'
          );
        } else {
          setErrorMsg(
            lang === 'mm'
              ? 'PIN နံပါတ် မှားယွင်းနေပါသည်'
              : 'Incorrect PIN'
          );
        }
      } finally {
        setVerifying(false);
      }
    },
    [
      pinEntry,
      verifying,
      lockoutUntil,
      lang,
      settings.pinSalt,
      settings.adminPinHash,
      settings.userPinHash,
      mode,
      failedAttempts,
      onUnlockSuccess,
    ]
  );

  // Keyboard support for keypad modes ('unlock' and 'elevate')
  useEffect(() => {
    if (!isOpen || mode === 'setup') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (/^\d$/.test(e.key)) {
        e.preventDefault();
        if (lockoutUntil && lockoutUntil > Date.now()) return;
        playSelectFeedback('scan');
        setErrorMsg(null);
        setPinEntry((prev) => (prev.length < 8 ? prev + e.key : prev));
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setPinEntry((prev) => prev.slice(0, -1));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        void handleSubmitPin();
      } else if (e.key === 'Escape' && mode === 'elevate' && onClose) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, mode, lockoutUntil, handleSubmitPin, onClose]);

  if (!isOpen) return null;

  const handleDigit = (digit: string) => {
    if (verifying || (lockoutUntil && lockoutUntil > Date.now())) return;
    playSelectFeedback('scan');
    setErrorMsg(null);
    setPinEntry((prev) => (prev.length < 8 ? prev + digit : prev));
  };

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingSetup) return;
    setErrorMsg(null);

    if (!isValidPinFormat(adminPin)) {
      setErrorMsg(
        lang === 'mm'
          ? 'Admin PIN သည် ဂဏန်း ၄ လုံးမှ ၈ လုံးအတွင်း ဖြစ်ရပါမည်'
          : 'Admin PIN must be 4 to 8 digits'
      );
      return;
    }
    if (adminPin !== adminPinConfirm) {
      setErrorMsg(
        lang === 'mm'
          ? 'Admin PIN နှစ်ခု မတူညီပါ'
          : 'Admin PIN confirmation does not match'
      );
      return;
    }
    const cleanUserPin = userPin.trim();
    if (cleanUserPin) {
      if (!isValidPinFormat(cleanUserPin)) {
        setErrorMsg(
          lang === 'mm'
            ? 'User PIN သည် ဂဏန်း ၄ လုံးမှ ၈ လုံးအတွင်း ဖြစ်ရပါမည်'
            : 'User PIN must be 4 to 8 digits'
        );
        return;
      }
      if (cleanUserPin !== userPinConfirm.trim()) {
        setErrorMsg(
          lang === 'mm'
            ? 'User PIN နှစ်ခု မတူညီပါ'
            : 'User PIN confirmation does not match'
        );
        return;
      }
      if (cleanUserPin === adminPin.trim()) {
        setErrorMsg(
          lang === 'mm'
            ? 'Admin PIN နှင့် User PIN မတူညီအောင် သီးခြားထားပေးပါ'
            : 'User PIN must be different from Admin PIN'
        );
        return;
      }
    }

    setSavingSetup(true);
    try {
      const salt = generatePinSalt();
      const adminHash = await hashPin(adminPin, salt);
      const userHash = cleanUserPin ? await hashPin(cleanUserPin, salt) : null;
      await onCompleteSetup({
        pinEnabled: true,
        pinSalt: salt,
        adminPinHash: adminHash,
        userPinHash: userHash,
        userLimits: setupLimits,
      });
      playSelectFeedback('success');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : lang === 'mm'
          ? 'PIN သိမ်းဆည်းရာတွင် အမှားဖြစ်ပွားပါသည်'
          : 'Failed to save PIN configuration'
      );
    } finally {
      setSavingSetup(false);
    }
  };

  const handleSkipSetup = async () => {
    if (savingSetup) return;
    setSavingSetup(true);
    try {
      await onCompleteSetup({
        pinEnabled: false,
        userLimits: setupLimits,
      });
    } finally {
      setSavingSetup(false);
    }
  };

  if (mode === 'setup') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-3 sm:p-5 overflow-y-auto">
        <div className="w-full max-w-xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden my-auto max-h-[94vh] flex flex-col">
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-5 py-4 shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5 text-[var(--accent-text)]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base font-bold text-[var(--text-primary)] truncate">
                  {lang === 'mm'
                    ? 'Admin PIN နှင့် ဝန်ထမ်း PIN သတ်မှတ်ရန်'
                    : 'Set Up Admin & Staff User PINs'}
                </h2>
                <p className="text-xs text-[var(--text-muted)] truncate">
                  {lang === 'mm' ? settings.storeNameMm : settings.storeNameEn}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onChangeLang(lang === 'mm' ? 'en' : 'mm')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer shrink-0"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{lang === 'mm' ? 'EN' : 'မြန်မာ'}</span>
            </button>
          </div>

          <form onSubmit={handleSetupSubmit} className="flex-1 overflow-y-auto p-5 space-y-5">
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              {lang === 'mm'
                ? 'Admin PIN ဖြင့် ဆိုင်ခွဲပြောင်းခြင်း၊ အရောင်းစာရင်းကြည့်ခြင်းနှင့် စနစ်ဆက်တင်အားလုံးကို စီမံနိုင်ပြီး User PIN ဖြင့် ဝင်ရောက်သူများအတွက် လုပ်ဆောင်ခွင့်များကို ကန့်သတ်ထားနိုင်ပါသည်။'
                : 'Admin PIN has full control and manages Staff User permissions. Staff User PIN locks restricted functions like Branch Change, Sales Reports, and Settings.'}
            </p>

            {errorMsg && (
              <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:text-red-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Admin PIN */}
              <div className="rounded-xl border border-[var(--accent-soft-border)] bg-[var(--accent-soft)]/40 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--accent-text)] flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {lang === 'mm' ? 'Admin PIN (မဖြစ်မနေ)' : 'Admin PIN (Required)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowPins((v) => !v)}
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    {showPins ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <input
                  type={showPins ? 'text' : 'password'}
                  inputMode="numeric"
                  pattern="\d{4,8}"
                  maxLength={8}
                  value={adminPin}
                  onChange={(e) => setAdminPin(e.target.value.replace(/\D/g, ''))}
                  placeholder={lang === 'mm' ? 'ဂဏန်း ၄-၈ လုံး' : '4-8 digits'}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm font-mono-num focus:border-[var(--accent-primary)] focus:outline-none"
                  required
                />
                <input
                  type={showPins ? 'text' : 'password'}
                  inputMode="numeric"
                  pattern="\d{4,8}"
                  maxLength={8}
                  value={adminPinConfirm}
                  onChange={(e) => setAdminPinConfirm(e.target.value.replace(/\D/g, ''))}
                  placeholder={lang === 'mm' ? 'Admin PIN ထပ်မံအတည်ပြုပါ' : 'Confirm Admin PIN'}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm font-mono-num focus:border-[var(--accent-primary)] focus:outline-none"
                  required
                />
              </div>

              {/* Staff / User PIN */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <UserCheck className="w-3.5 h-3.5 text-[var(--text-secondary)]" />
                    {lang === 'mm' ? 'User / ဝန်ထမ်း PIN' : 'User / Staff PIN'}
                  </span>
                </div>
                <input
                  type={showPins ? 'text' : 'password'}
                  inputMode="numeric"
                  maxLength={8}
                  value={userPin}
                  onChange={(e) => setUserPin(e.target.value.replace(/\D/g, ''))}
                  placeholder={lang === 'mm' ? 'ဂဏန်း ၄-၈ လုံး (ရွေးချယ်နိုင်)' : '4-8 digits (optional)'}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm font-mono-num focus:border-[var(--accent-primary)] focus:outline-none"
                />
                <input
                  type={showPins ? 'text' : 'password'}
                  inputMode="numeric"
                  maxLength={8}
                  value={userPinConfirm}
                  onChange={(e) => setUserPinConfirm(e.target.value.replace(/\D/g, ''))}
                  placeholder={lang === 'mm' ? 'User PIN ထပ်မံအတည်ပြုပါ' : 'Confirm User PIN'}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm font-mono-num focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            </div>

            {/* User Function Limits Preview/Toggle */}
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-[var(--text-primary)]">
                  {lang === 'mm'
                    ? 'User PIN အတွက် ခွင့်ပြုမည့် လုပ်ဆောင်ချက်များ'
                    : 'Allowed Functions for Staff User PIN'}
                </span>
                <span className="text-[11px] text-[var(--text-muted)]">
                  {lang === 'mm' ? 'POS အရောင်းကို အမြဲသုံးနိုင်သည်' : 'POS Checkout is always enabled'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {USER_LIMIT_ITEMS.map((item) => {
                  const checked = setupLimits[item.key];
                  return (
                    <label
                      key={item.key}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 cursor-pointer"
                    >
                      <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                        {lang === 'mm' ? item.labelMm : item.labelEn}
                      </span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) =>
                          setSetupLimits((prev) => ({ ...prev, [item.key]: e.target.checked }))
                        }
                        className="w-4 h-4 accent-emerald-600 cursor-pointer shrink-0"
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                disabled={savingSetup}
                onClick={handleSkipSetup}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
              >
                {lang === 'mm' ? 'နောက်မှ PIN သတ်မှတ်မည်' : 'Skip PIN Setup for Now'}
              </button>
              <button
                type="submit"
                disabled={savingSetup}
                className="rounded-xl bg-emerald-600 hover:bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-60 cursor-pointer"
              >
                {savingSetup
                  ? lang === 'mm'
                    ? 'သိမ်းဆည်းနေပါသည်...'
                    : 'Saving...'
                  : lang === 'mm'
                  ? 'PIN သတ်မှတ်ပြီး စတင်မည်'
                  : 'Save PINs & Start'}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  const isLockedOut = Boolean(lockoutUntil && lockoutUntil > Date.now());
  const isElevate = mode === 'elevate';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-sm rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden my-auto">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center shrink-0">
              {isElevate ? (
                <KeyRound className="w-4 h-4 text-[var(--accent-text)]" />
              ) : (
                <Lock className="w-4 h-4 text-[var(--accent-text)]" />
              )}
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[var(--text-primary)] truncate">
                {isElevate
                  ? lang === 'mm'
                    ? 'Admin PIN ထည့်သွင်းပါ'
                    : 'Admin PIN Required'
                  : lang === 'mm'
                  ? settings.storeNameMm
                  : settings.storeNameEn}
              </h2>
              <p className="text-[11px] text-[var(--text-muted)] truncate">
                {isElevate
                  ? promptReason ||
                    (lang === 'mm'
                      ? 'ကန့်သတ်ထားသော လုပ်ဆောင်ချက်အတွက် Admin PIN လိုအပ်ပါသည်'
                      : 'Enter Admin PIN to access restricted function')
                  : branchLabel ||
                    (lang === 'mm'
                      ? 'Admin PIN သို့မဟုတ် User PIN ထည့်ပါ'
                      : 'Enter Admin PIN or Staff User PIN')}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => onChangeLang(lang === 'mm' ? 'en' : 'mm')}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
            >
              {lang === 'mm' ? 'EN' : 'MM'}
            </button>
            {isElevate && onClose && (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Body: PIN dots + Numeric Keypad */}
        <div className="p-5 space-y-4">
          {!isElevate && settings.userPinHash && (
            <div className="text-center text-xs font-medium text-[var(--text-secondary)]">
              {lang === 'mm'
                ? 'Admin PIN (အပြည့်သုံးခွင့်) သို့မဟုတ် User PIN (ကန့်သတ်ခွင့်)'
                : 'Enter Admin PIN (Full Access) or Staff User PIN'}
            </div>
          )}

          {/* PIN Dots Display */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] py-3.5 px-4 flex items-center justify-center gap-3 min-h-[54px]">
            {pinEntry.length === 0 ? (
              <span className="text-xs text-[var(--text-muted)]">
                {lang === 'mm' ? 'PIN ၄-၈ လုံး နှိပ်ပါ' : 'Enter 4–8 digit PIN'}
              </span>
            ) : (
              Array.from({ length: pinEntry.length }).map((_, i) => (
                <span
                  key={i}
                  className="w-3.5 h-3.5 rounded-full bg-[var(--accent-primary)] transition-transform"
                />
              ))
            )}
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/50 px-3 py-2 text-xs font-medium text-red-700 dark:text-red-300 text-center">
              {isLockedOut && cooldownLeft > 0
                ? lang === 'mm'
                  ? `ခေတ္တစောင့်ပါ (${cooldownLeft}s)`
                  : `Please wait (${cooldownLeft}s)`
                : errorMsg}
            </div>
          )}

          {/* Numeric Keypad */}
          <div className="grid grid-cols-3 gap-2.5">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
              <button
                key={digit}
                type="button"
                disabled={verifying || isLockedOut}
                onClick={() => handleDigit(digit)}
                className="h-12 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] hover:bg-[var(--bg-surface-muted)] active:scale-95 text-lg font-bold font-mono-num text-[var(--text-primary)] transition-all cursor-pointer disabled:opacity-50"
              >
                {digit}
              </button>
            ))}
            <button
              type="button"
              disabled={verifying || isLockedOut}
              onClick={() => {
                setPinEntry('');
                setErrorMsg(null);
              }}
              className="h-12 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-muted)] text-xs font-semibold text-[var(--text-muted)] cursor-pointer disabled:opacity-50"
            >
              {lang === 'mm' ? 'ရှင်း' : 'Clear'}
            </button>
            <button
              type="button"
              disabled={verifying || isLockedOut}
              onClick={() => handleDigit('0')}
              className="h-12 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] hover:bg-[var(--bg-surface-muted)] active:scale-95 text-lg font-bold font-mono-num text-[var(--text-primary)] transition-all cursor-pointer disabled:opacity-50"
            >
              0
            </button>
            <button
              type="button"
              disabled={verifying || isLockedOut || pinEntry.length === 0}
              onClick={() => setPinEntry((prev) => prev.slice(0, -1))}
              aria-label="Backspace"
              className="h-12 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-muted)] flex items-center justify-center text-[var(--text-secondary)] cursor-pointer disabled:opacity-40"
            >
              <Delete className="w-5 h-5" />
            </button>
          </div>

          <button
            type="button"
            disabled={verifying || isLockedOut || pinEntry.length < 4}
            onClick={() => void handleSubmitPin()}
            className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 py-3 text-sm font-bold text-white disabled:bg-[var(--bg-surface-muted)] disabled:text-[var(--text-muted)] disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {verifying
              ? lang === 'mm'
                ? 'စစ်ဆေးနေပါသည်...'
                : 'Verifying...'
              : isElevate
              ? lang === 'mm'
                ? 'Admin အဖြစ် ဝင်မည်'
                : 'Unlock Admin Access'
              : lang === 'mm'
              ? 'ဖွင့်မည် (Unlock)'
              : 'Unlock POS'}
          </button>
        </div>
      </div>
    </div>
  );
};
