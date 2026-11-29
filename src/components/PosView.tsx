import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  ShoppingCart,
  Store,
  Trash2,
  CreditCard,
  Banknote,
  ScanBarcode,
  RotateCcw,
  X,
} from 'lucide-react';
import { SaleStockChange } from '../db/firestoreSync';
import { CATEGORY_LABELS, PAYMENT_LABELS, UI_TEXT, t } from '../i18n/translations';
import { Branch, CartItem, Language, PaymentMethod, Product, ProductCategory } from '../types/pos';
import { formatMMK, playSelectFeedback } from '../utils/formatters';
import { BarcodeScannerModal } from './BarcodeScannerModal';

interface PosViewProps {
  products: Product[];
  storeName?: string;
  activeBranch?: Branch;
  multiBranchEnabled?: boolean;
  lowStockAlertCount?: number;
  outOfStockAlertCount?: number;
  shouldBlinkLowStock?: boolean;
  onOpenLowStockModal?: () => void;
  lang: Language;
  canApplyDiscount?: boolean;
  onCompleteSale: (params: {
    cart: CartItem[];
    discount: number;
    paymentMethod: PaymentMethod;
    amountPaid: number;
  }) => Promise<SaleStockChange[] | void>;
  onOpenReversal?: () => void;
}

const CATEGORIES: Array<ProductCategory | 'all'> = [
  'all',
  'beverages',
  'snacks',
  'groceries',
  'dairy_chilled',
  'personal_care',
  'household',
];

const KYAT_BILLS = [1000, 5000, 10000, 20000];

export const PosView: React.FC<PosViewProps> = ({
  products,
  storeName,
  activeBranch,
  multiBranchEnabled = true,
  lowStockAlertCount = 0,
  outOfStockAlertCount = 0,
  shouldBlinkLowStock = false,
  onOpenLowStockModal,
  lang,
  canApplyDiscount = true,
  onCompleteSale,
  onOpenReversal,
}) => {
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<ProductCategory | 'all'>('all');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [discountInput, setDiscountInput] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [pulsingProductId, setPulsingProductId] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const pulseTimerRef = useRef<number | null>(null);

  const triggerCardPulse = (productId: string) => {
    setPulsingProductId(productId);
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
    }
    pulseTimerRef.current = window.setTimeout(() => {
      setPulsingProductId((prev) => (prev === productId ? null : prev));
      pulseTimerRef.current = null;
    }, 160);
  };

  const showToast = (msg: string, kind: 'ok' | 'err' = 'ok', durationMs = 2200) => {
    setToast({ msg, kind });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev?.msg === msg ? null : prev));
      toastTimerRef.current = null;
    }, durationMs);
  };

  const addProductToCart = (product: Product): boolean => {
    if (product.stock <= 0) {
      playSelectFeedback('error');
      showToast(
        `${lang === 'mm' ? product.nameMm : product.nameEn} — ${t(UI_TEXT.pos.outOfStock, lang)}`,
        'err'
      );
      return false;
    }

    const existing = cart.find((c) => c.productId === product.id);
    if (existing && existing.qty >= product.stock) {
      playSelectFeedback('error');
      showToast(t(UI_TEXT.pos.stockLimitReached, lang), 'err');
      return false;
    }

    playSelectFeedback('scan');
    triggerCardPulse(product.id);

    setCart((prev) => {
      const idx = prev.findIndex((c) => c.productId === product.id);
      if (idx >= 0) {
        if (prev[idx].qty >= product.stock) {
          return prev;
        }
        const copy = [...prev];
        copy[idx] = { ...copy[idx], qty: copy[idx].qty + 1, maxStock: product.stock };
        return copy;
      }
      return [
        ...prev,
        {
          productId: product.id,
          sku: product.sku,
          nameMm: product.nameMm,
          nameEn: product.nameEn,
          unitMm: product.unitMm,
          unitEn: product.unitEn,
          costPrice: product.costPrice,
          unitPrice: product.sellPrice,
          qty: 1,
          maxStock: product.stock,
        },
      ];
    });

    return true;
  };

  const handleBarcodeLookup = (rawCode: string): boolean => {
    const code = rawCode.trim().toLowerCase();
    if (!code) return false;
    const match = products.find((p) => p.sku.toLowerCase() === code);
    if (!match) {
      playSelectFeedback('error');
      showToast(`${t(UI_TEXT.pos.barcodeNotFound, lang)}: ${rawCode}`, 'err');
      return false;
    }
    const ok = addProductToCart(match);
    if (ok) {
      showToast(`+1 ${lang === 'mm' ? match.nameMm : match.nameEn}`, 'ok');
    }
    return ok;
  };

  useEffect(() => {
    let buffer = '';
    let lastKeyTime = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (scannerOpen) return;
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');

      if (isInput) return;

      const now = Date.now();
      if (now - lastKeyTime > 80) {
        buffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter' && buffer.length >= 4) {
        e.preventDefault();
        handleBarcodeLookup(buffer);
        buffer = '';
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'all' && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.nameMm.toLowerCase().includes(q) ||
        p.nameEn.toLowerCase().includes(q) ||
        p.sku.toLowerCase().includes(q)
      );
    });
  }, [products, selectedCategory, search]);

  const totalCartQty = useMemo(
    () => cart.reduce((sum, item) => sum + item.qty, 0),
    [cart]
  );
  const subtotal = useMemo(
    () => cart.reduce((sum, item) => sum + item.unitPrice * item.qty, 0),
    [cart]
  );
  const discount = canApplyDiscount
    ? Math.min(Math.max(0, Number(discountInput) || 0), subtotal)
    : 0;
  const total = subtotal - discount;
  const cashReceived = Number(cashReceivedInput) || 0;
  const changeDue = paymentMethod === 'cash' ? Math.max(0, cashReceived - total) : 0;
  const isCashShort = paymentMethod === 'cash' && cashReceived < total;

  const updateCartQty = (productId: string, nextQty: number) => {
    const targetItem = cart.find((item) => item.productId === productId);
    if (!targetItem) return;
    if (nextQty > targetItem.maxStock) {
      playSelectFeedback('error');
      showToast(t(UI_TEXT.pos.stockLimitReached, lang), 'err');
      return;
    }
    playSelectFeedback('scan');
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.productId !== productId) return item;
          if (nextQty <= 0) return null;
          if (nextQty > item.maxStock) return item;
          return { ...item, qty: nextQty };
        })
        .filter((x): x is CartItem => x !== null)
    );
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && search.trim()) {
      e.preventDefault();
      const exactSku = products.find((p) => p.sku.toLowerCase() === search.trim().toLowerCase());
      if (exactSku) {
        addProductToCart(exactSku);
        setSearch('');
      } else if (filteredProducts.length === 1) {
        addProductToCart(filteredProducts[0]);
        setSearch('');
      } else {
        playSelectFeedback('error');
        showToast(t(UI_TEXT.pos.barcodeNotFound, lang), 'err');
      }
    }
  };

  const handleCheckout = async () => {
    if (cart.length === 0 || submitting) return;
    if (paymentMethod === 'cash' && cashReceived < total) {
      playSelectFeedback('error');
      showToast(t(UI_TEXT.pos.insufficientCash, lang), 'err');
      return;
    }

    setSubmitting(true);
    try {
      const changes = await onCompleteSale({
        cart,
        discount,
        paymentMethod,
        amountPaid: paymentMethod === 'cash' ? cashReceived : total,
      });
      playSelectFeedback('success');
      if (Array.isArray(changes) && changes.length > 0) {
        const msg =
          changes.length === 1
            ? `Sale အောင်မြင်ပါသည်, လက်ကျန်: ${changes[0].prevStock} -> ${changes[0].nextStock}`
            : `Sale အောင်မြင်ပါသည်, လက်ကျန်: ${changes
                .map(
                  (c) =>
                    `${lang === 'mm' ? c.nameMm : c.nameEn}: ${c.prevStock} -> ${c.nextStock}`
                )
                .join(', ')}`;
        showToast(msg, 'ok', 6000);
      } else {
        showToast('Sale အောင်မြင်ပါသည်', 'ok', 4000);
      }
      setCart([]);
      setDiscountInput('');
      setCashReceivedInput('');
      setCheckoutModalOpen(false);
      searchInputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col min-h-[calc(100vh-8.5rem)] pb-24 lg:pb-0">
      {/* Sticky Top Menu Bar: always visible when scrolling on phone & laptop */}
      <div className="sticky top-0 z-30 -mx-4 sm:-mx-6 -mt-5 px-4 sm:px-6 py-2.5 mb-4 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 backdrop-blur-sm shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2.5 max-w-[1440px] mx-auto">
          {/* Left: Shop Name + Branch */}
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent-soft-border)] flex items-center justify-center shrink-0">
              <Store className="w-4 h-4 text-[var(--accent-text)]" />
            </div>
            <div className="min-w-0">
              <div className="text-xs sm:text-sm font-bold text-[var(--text-primary)] truncate">
                {storeName || (lang === 'mm' ? 'မင်္ဂလာမတ် POS' : 'Mingalar Mart POS')}
              </div>
              {activeBranch && (
                <div className="text-[11px] font-medium text-[var(--text-muted)] truncate">
                  <span className="font-mono-num font-semibold text-[var(--accent-text)]">
                    {activeBranch.code}
                  </span>
                  {multiBranchEnabled && (
                    <span className="hidden sm:inline">
                      {' · '}
                      {lang === 'mm' ? activeBranch.nameMm : activeBranch.nameEn}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right: Low-stock alert + Cart count + Total + Big Checkout Button */}
          <div className="flex items-center gap-2 sm:gap-3 ml-auto flex-wrap justify-end">
            {lowStockAlertCount > 0 && onOpenLowStockModal && (
              <button
                type="button"
                onClick={onOpenLowStockModal}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold cursor-pointer whitespace-nowrap ${
                  outOfStockAlertCount > 0
                    ? `border-red-300 dark:border-red-700 bg-red-100 dark:bg-red-950/70 text-red-700 dark:text-red-300 ${
                        shouldBlinkLowStock ? 'low-stock-blink low-stock-blink--out' : ''
                      }`
                    : `border-amber-300 dark:border-amber-700 bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-300 ${
                        shouldBlinkLowStock ? 'low-stock-blink' : ''
                      }`
                }`}
              >
                <span aria-hidden="true">{outOfStockAlertCount > 0 ? '🔴' : '⚠️'}</span>
                <span>
                  {lang === 'mm'
                    ? `လက်ကျန်နည်း/ကုန် ${lowStockAlertCount}`
                    : `Alerts: ${lowStockAlertCount}`}
                </span>
              </button>
            )}
            <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2.5 py-1.5 text-xs">
              <div className="relative shrink-0">
                <ShoppingCart className="w-4 h-4 text-[var(--accent-text)]" />
                {totalCartQty > 0 && (
                  <span className="absolute -top-2 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-emerald-600 text-white text-[10px] font-bold font-mono-num flex items-center justify-center leading-none">
                    {totalCartQty}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2.5">
                <span className="font-medium text-[var(--text-secondary)] whitespace-nowrap">
                  {lang === 'mm' ? `အရောင်းစာရင်း: ${totalCartQty}` : `Cart: ${totalCartQty}`}
                </span>
                <span aria-hidden="true" className="text-[var(--border-strong)]">|</span>
                <span className="font-mono-num font-bold text-[var(--text-primary)] whitespace-nowrap">
                  {lang === 'mm'
                    ? `စုစုပေါင်း: ${formatMMK(total, lang)}`
                    : `Total: ${formatMMK(total, lang)}`}
                </span>
              </div>
            </div>

            <button
              type="button"
              disabled={totalCartQty === 0}
              onClick={() => setCheckoutModalOpen(true)}
              className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 sm:px-5 py-2.5 text-sm font-bold transition-all whitespace-nowrap shrink-0 ${
                totalCartQty > 0
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-md shadow-emerald-600/25 cursor-pointer animate-bounce hover:animate-none'
                  : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
              }`}
            >
              <ShoppingBag className="w-4 h-4" />
              <span>{lang === 'mm' ? 'ငွေရှင်းမည်' : 'Checkout'}</span>
            </button>
          </div>
        </div>
      </div>

      <div className="flex flex-col lg:flex-row gap-5 flex-1 pt-1">
        {/* Left: Catalog & Barcode Search */}
        <div className="flex-1 flex flex-col min-w-0">
        <div className="flex flex-col sm:flex-row gap-2.5 mb-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder={t(UI_TEXT.pos.searchPlaceholder, lang)}
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] pl-10 pr-4 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-primary)] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setScannerOpen(true)}
            className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Camera className="w-4 h-4 text-[var(--accent-text)]" />
            <span>{lang === 'mm' ? 'Barcode စကန်' : 'Scan Barcode'}</span>
          </button>
          {onOpenReversal && (
            <button
              type="button"
              onClick={onOpenReversal}
              className="flex items-center justify-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-sm font-medium text-[var(--text-secondary)] hover:border-red-200 dark:hover:border-red-900 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-700 dark:hover:text-red-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-4 h-4 text-red-600 dark:text-red-400" />
              <span>{lang === 'mm' ? 'အရောင်းပြန်အမ်း' : 'Sale Reversal'}</span>
            </button>
          )}
        </div>

        {/* Toast Feedback */}
        {toast && (
          <div
            className={`mb-3 rounded-lg border px-3.5 py-2 text-xs font-medium flex items-center justify-between ${
              toast.kind === 'ok'
                ? 'bg-[var(--accent-soft)] border-[var(--accent-soft-border)] text-[var(--accent-text)]'
                : 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300'
            }`}
          >
            <span>{toast.msg}</span>
            <ScanBarcode className="w-3.5 h-3.5 shrink-0" />
          </div>
        )}

        {/* Category Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-2 mb-3">
          {CATEGORIES.map((cat) => {
            const active = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]'
                    : 'bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-muted)]'
                }`}
              >
                {CATEGORY_LABELS[cat][lang]}
              </button>
            );
          })}
        </div>

        {/* Product Grid */}
        {filteredProducts.length === 0 ? (
          <div className="flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col items-center justify-center p-8 text-center">
            <p className="text-sm font-medium text-[var(--text-secondary)]">
              {lang === 'mm' ? 'ကိုက်ညီသော ကုန်ပစ္စည်း မတွေ့ပါ' : 'No matching products found'}
            </p>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setSelectedCategory('all');
              }}
              className="mt-3 rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
            >
              {lang === 'mm' ? 'အားလုံးပြန်ကြည့်မည်' : 'Reset Filters'}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3 content-start">
            {filteredProducts.map((product) => {
              const outOfStock = product.stock <= 0;
              const lowStock = !outOfStock && (product.stock <= 5 || product.stock <= product.minStock);
              const inCartQty = cart.find((c) => c.productId === product.id)?.qty ?? 0;
              const isPulsing = pulsingProductId === product.id;

              return (
                <button
                  key={product.id}
                  type="button"
                  disabled={outOfStock}
                  onClick={() => addProductToCart(product)}
                  className={`relative text-left rounded-xl border p-3.5 transition-all duration-100 flex flex-col justify-between min-h-[124px] cursor-pointer active:scale-[0.96] ${
                    isPulsing ? 'scale-[0.97] ring-2 ring-[var(--accent-primary)]/40' : ''
                  } ${
                    outOfStock
                      ? 'border-red-200/80 dark:border-red-900/50 bg-[var(--bg-surface-muted)] opacity-60 grayscale-[35%] cursor-not-allowed'
                      : inCartQty > 0
                      ? 'border-[var(--accent-primary)] bg-[var(--accent-soft)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface-subtle)]'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11px] text-[var(--text-muted)] truncate">
                          {CATEGORY_LABELS[product.category][lang]}
                        </span>
                        {inCartQty > 0 && (
                          <span className="font-mono-num text-[11px] font-bold text-[var(--accent-text)] shrink-0">
                            ×{inCartQty}
                          </span>
                        )}
                      </div>
                      {outOfStock ? (
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border border-red-300 dark:border-red-700 bg-red-100 dark:bg-red-950/80 px-1.5 py-0.5 text-[10px] font-bold text-red-700 dark:text-red-300 whitespace-nowrap shrink-0 ${
                            shouldBlinkLowStock ? 'low-stock-blink low-stock-blink--out' : ''
                          }`}
                        >
                          <span aria-hidden="true">🔴</span>
                          <span>{lang === 'mm' ? 'ပစ္စည်းကုန်' : 'Out'}</span>
                        </span>
                      ) : (
                        lowStock && (
                          <span
                            className={`inline-flex items-center gap-1 rounded-md border border-amber-300 dark:border-amber-700 bg-amber-100 dark:bg-amber-950/75 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300 whitespace-nowrap shrink-0 ${
                              shouldBlinkLowStock ? 'low-stock-blink' : ''
                            }`}
                          >
                            <span aria-hidden="true">⚠️</span>
                            <span className="font-mono-num">
                              {lang === 'mm' ? `လက်ကျန်နည်း: ${product.stock}` : `Low: ${product.stock}`}
                            </span>
                          </span>
                        )
                      )}
                    </div>
                    <h3 className="mt-1.5 text-sm font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">
                      {lang === 'mm' ? product.nameMm : product.nameEn}
                    </h3>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)] truncate font-mono-num">
                      {product.sku}
                    </p>
                  </div>

                  <div className="mt-3 pt-2 border-t border-[var(--border-subtle)] flex items-baseline justify-between gap-2">
                    <span className="font-mono-num text-sm font-bold text-[var(--text-primary)]">
                      {formatMMK(product.sellPrice, lang)}
                    </span>
                    <span
                      className={`font-mono-num text-[11px] font-medium whitespace-nowrap ${
                        outOfStock
                          ? 'text-red-600 dark:text-red-400'
                          : lowStock
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {outOfStock
                        ? t(UI_TEXT.pos.outOfStock, lang)
                        : `${t(UI_TEXT.pos.inStock, lang)}: ${product.stock}`}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Right: Current Order & Checkout */}
      <div className="w-full lg:w-[390px] xl:w-[420px] shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex flex-col">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3.5">
          <div className="flex items-center gap-2">
            <ShoppingBag className="w-4 h-4 text-[var(--accent-text)]" />
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              {t(UI_TEXT.pos.cartTitle, lang)}
            </h2>
            <span className="font-mono-num text-xs text-[var(--text-muted)]">
              · {cart.reduce((a, b) => a + b.qty, 0)}
            </span>
          </div>
          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setCart([]);
                setDiscountInput('');
                setCashReceivedInput('');
              }}
              className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
            >
              {t(UI_TEXT.pos.clearCart, lang)}
            </button>
          )}
        </div>

        {/* Cart Items */}
        <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)] px-4 min-h-[200px] max-h-[340px] lg:max-h-none">
          {cart.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center py-10 text-center">
              <p className="text-sm font-medium text-[var(--text-secondary)]">
                {t(UI_TEXT.pos.emptyCartTitle, lang)}
              </p>
              <p className="mt-1 text-xs text-[var(--text-muted)] max-w-[240px]">
                {t(UI_TEXT.pos.emptyCartSub, lang)}
              </p>
            </div>
          ) : (
            cart.map((item) => (
              <div key={item.productId} className="py-3 flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-[var(--text-primary)] leading-snug">
                    {lang === 'mm' ? item.nameMm : item.nameEn}
                  </div>
                  <div className="mt-0.5 text-xs text-[var(--text-muted)] font-mono-num">
                    {formatMMK(item.unitPrice, lang)} / {lang === 'mm' ? item.unitMm : item.unitEn}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => updateCartQty(item.productId, item.qty - 1)}
                    aria-label="Decrease quantity"
                    className="w-7 h-7 rounded-md border border-[var(--border-subtle)] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <span className="w-7 text-center font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                    {item.qty}
                  </span>
                  <button
                    type="button"
                    onClick={() => updateCartQty(item.productId, item.qty + 1)}
                    aria-label="Increase quantity"
                    className="w-7 h-7 rounded-md border border-[var(--border-subtle)] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="text-right shrink-0 w-24">
                  <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                    {(item.unitPrice * item.qty).toLocaleString('en-US')}
                  </div>
                  <button
                    type="button"
                    onClick={() => updateCartQty(item.productId, 0)}
                    aria-label="Remove item"
                    className="mt-0.5 inline-flex items-center text-[11px] text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Totals & Payment Footer */}
        <div className="border-t border-[var(--border-subtle)] p-4 space-y-3 bg-[var(--bg-surface-subtle)] rounded-b-xl">
          <div className="space-y-1.5 text-sm">
            <div className="flex items-center justify-between text-[var(--text-secondary)]">
              <span>{t(UI_TEXT.pos.subtotal, lang)}</span>
              <span className="font-mono-num">{formatMMK(subtotal, lang)}</span>
            </div>
            {canApplyDiscount && (
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="discount-input" className="text-[var(--text-secondary)]">
                  {t(UI_TEXT.pos.discount, lang)} (Ks)
                </label>
                <input
                  id="discount-input"
                  type="number"
                  min="0"
                  value={discountInput}
                  onChange={(e) => setDiscountInput(e.target.value)}
                  placeholder="0"
                  className="w-28 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-2.5 py-1 text-right text-sm font-mono-num focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>
            )}
            <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)] text-base font-bold text-[var(--text-primary)]">
              <span>{t(UI_TEXT.pos.total, lang)}</span>
              <span className="font-mono-num text-lg text-[var(--accent-text)]">
                {formatMMK(total, lang)}
              </span>
            </div>
          </div>

          {/* Payment Method Selector */}
          <div>
            <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">
              {t(UI_TEXT.pos.paymentMethod, lang)}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {(['cash', 'kbzpay', 'wavepay', 'aya_pay'] as PaymentMethod[]).map((method) => {
                const active = paymentMethod === method;
                return (
                  <button
                    key={method}
                    type="button"
                    onClick={() => setPaymentMethod(method)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                    }`}
                  >
                    {method === 'cash' ? (
                      <Banknote className="w-3.5 h-3.5" />
                    ) : (
                      <CreditCard className="w-3.5 h-3.5" />
                    )}
                    <span className="truncate">{PAYMENT_LABELS[method][lang]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Cash Tendered + Quick Banknotes */}
          {paymentMethod === 'cash' && (
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="cash-received" className="text-xs font-medium text-[var(--text-secondary)]">
                  {t(UI_TEXT.pos.amountReceived, lang)}
                </label>
                <input
                  id="cash-received"
                  type="number"
                  min="0"
                  value={cashReceivedInput}
                  onChange={(e) => setCashReceivedInput(e.target.value)}
                  placeholder={String(total)}
                  className="w-36 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-1.5 text-right text-sm font-mono-num font-semibold focus:border-[var(--accent-primary)] focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setCashReceivedInput(String(total))}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                >
                  {t(UI_TEXT.pos.exactAmount, lang)}
                </button>
                {KYAT_BILLS.map((bill) => (
                  <button
                    key={bill}
                    type="button"
                    onClick={() => setCashReceivedInput(String(bill))}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-mono-num text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                  >
                    {bill.toLocaleString('en-US')}
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between text-xs pt-1">
                <span className="text-[var(--text-secondary)]">{t(UI_TEXT.pos.changeDue, lang)}</span>
                <span
                  className={`font-mono-num font-bold ${
                    isCashShort && cashReceivedInput !== ''
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-[var(--text-primary)]'
                  }`}
                >
                  {formatMMK(changeDue, lang)}
                </span>
              </div>
            </div>
          )}

          <button
            type="button"
            disabled={cart.length === 0 || submitting || (paymentMethod === 'cash' && cashReceived < total)}
            onClick={handleCheckout}
            className="w-full rounded-lg bg-[var(--accent-primary)] px-4 py-3 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] disabled:bg-[var(--bg-surface-muted)] disabled:text-[var(--text-muted)] disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            {t(UI_TEXT.pos.checkoutBtn, lang)}
          </button>
        </div>
      </div>
      </div>

      {/* Mobile Floating Bottom-Right Checkout Circle */}
      <button
        type="button"
        disabled={totalCartQty === 0}
        onClick={() => setCheckoutModalOpen(true)}
        aria-label={lang === 'mm' ? 'ငွေရှင်းမည်' : 'Open checkout'}
        className={`fixed bottom-5 right-4 z-40 lg:hidden w-[76px] h-[76px] rounded-full flex flex-col items-center justify-center p-1.5 shadow-xl transition-all ${
          totalCartQty > 0
            ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/35 cursor-pointer active:scale-95'
            : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-[var(--border-subtle)] cursor-not-allowed'
        }`}
      >
        <span
          className={`absolute -top-1 -right-1 min-w-[24px] h-6 px-1.5 rounded-full text-xs font-bold font-mono-num flex items-center justify-center shadow ${
            totalCartQty > 0
              ? 'bg-amber-400 text-slate-950'
              : 'bg-slate-300 dark:bg-slate-700 text-slate-600 dark:text-slate-300'
          }`}
        >
          {totalCartQty}
        </span>
        <ShoppingCart className="w-5 h-5 mb-0.5 shrink-0" />
        <span className="font-mono-num text-[10px] font-bold leading-tight max-w-full truncate px-1">
          {total > 0 ? total.toLocaleString('en-US') : '0'} {lang === 'mm' ? 'ကျပ်' : 'Ks'}
        </span>
      </button>

      {/* Checkout Modal Popup (Synced 1:1 with bottom checkout section) */}
      {checkoutModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5 bg-[var(--bg-surface-subtle)] shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <ShoppingBag className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)] truncate">
                    {lang === 'mm' ? 'ငွေရှင်းရန်' : 'Checkout'}
                  </h2>
                  {activeBranch && (
                    <p className="text-[11px] text-[var(--text-muted)] font-mono-num">
                      {activeBranch.code} · {totalCartQty} {lang === 'mm' ? 'ခု' : 'items'}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCheckoutModalOpen(false)}
                aria-label={t(UI_TEXT.modals.close, lang)}
                className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
              {/* Selected Items List */}
              {cart.length === 0 ? (
                <div className="py-8 text-center text-sm text-[var(--text-muted)]">
                  {t(UI_TEXT.pos.emptyCartTitle, lang)}
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3.5">
                  {cart.map((item) => (
                    <div key={item.productId} className="py-2.5 flex items-center justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-[var(--text-primary)] leading-snug truncate">
                          {lang === 'mm' ? item.nameMm : item.nameEn}
                        </div>
                        <div className="text-xs text-[var(--text-muted)] font-mono-num">
                          {formatMMK(item.unitPrice, lang)} / {lang === 'mm' ? item.unitMm : item.unitEn}
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.productId, item.qty - 1)}
                          aria-label="Decrease quantity"
                          className="w-7 h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-7 text-center font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                          {item.qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.productId, item.qty + 1)}
                          aria-label="Increase quantity"
                          className="w-7 h-7 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="text-right shrink-0 w-20">
                        <div className="font-mono-num text-sm font-semibold text-[var(--text-primary)]">
                          {(item.unitPrice * item.qty).toLocaleString('en-US')}
                        </div>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.productId, 0)}
                          aria-label="Remove item"
                          className="inline-flex items-center text-[11px] text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Totals: Subtotal, Discount (Ks), Net Total */}
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 space-y-2 text-sm">
                <div className="flex items-center justify-between text-[var(--text-secondary)]">
                  <span>{t(UI_TEXT.pos.subtotal, lang)}</span>
                  <span className="font-mono-num font-medium">{formatMMK(subtotal, lang)}</span>
                </div>
                {canApplyDiscount && (
                  <div className="flex items-center justify-between gap-3">
                    <label htmlFor="modal-discount-input" className="text-[var(--text-secondary)]">
                      {t(UI_TEXT.pos.discount, lang)} (Ks)
                    </label>
                    <input
                      id="modal-discount-input"
                      type="number"
                      min="0"
                      value={discountInput}
                      onChange={(e) => setDiscountInput(e.target.value)}
                      placeholder="0"
                      className="w-32 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-2.5 py-1.5 text-right text-sm font-mono-num focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>
                )}
                <div className="flex items-center justify-between pt-2 border-t border-[var(--border-subtle)] text-base font-bold text-[var(--text-primary)]">
                  <span>{t(UI_TEXT.pos.total, lang)}</span>
                  <span className="font-mono-num text-lg text-emerald-600 dark:text-emerald-400">
                    {formatMMK(total, lang)}
                  </span>
                </div>
              </div>

              {/* Payment Method */}
              <div>
                <div className="text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                  {t(UI_TEXT.pos.paymentMethod, lang)}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['cash', 'kbzpay', 'wavepay', 'aya_pay'] as PaymentMethod[]).map((method) => {
                    const active = paymentMethod === method;
                    return (
                      <button
                        key={method}
                        type="button"
                        onClick={() => setPaymentMethod(method)}
                        className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2.5 text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)]'
                        }`}
                      >
                        {method === 'cash' ? (
                          <Banknote className="w-3.5 h-3.5" />
                        ) : (
                          <CreditCard className="w-3.5 h-3.5" />
                        )}
                        <span className="truncate">{PAYMENT_LABELS[method][lang]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Cash Received & Change Due */}
              {paymentMethod === 'cash' && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="modal-cash-received"
                      className="text-xs font-medium text-[var(--text-secondary)]"
                    >
                      {t(UI_TEXT.pos.amountReceived, lang)}
                    </label>
                    <input
                      id="modal-cash-received"
                      type="number"
                      min="0"
                      value={cashReceivedInput}
                      onChange={(e) => setCashReceivedInput(e.target.value)}
                      placeholder={String(total)}
                      className="w-36 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-1.5 text-right text-sm font-mono-num font-semibold focus:border-[var(--accent-primary)] focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCashReceivedInput(String(total))}
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                    >
                      {t(UI_TEXT.pos.exactAmount, lang)}
                    </button>
                    {KYAT_BILLS.map((bill) => (
                      <button
                        key={bill}
                        type="button"
                        onClick={() => setCashReceivedInput(String(bill))}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[11px] font-mono-num text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
                      >
                        {bill.toLocaleString('en-US')}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center justify-between text-sm pt-1 border-t border-[var(--border-subtle)]">
                    <span className="text-[var(--text-secondary)]">{t(UI_TEXT.pos.changeDue, lang)}</span>
                    <span
                      className={`font-mono-num font-bold ${
                        isCashShort && cashReceivedInput !== ''
                          ? 'text-red-600 dark:text-red-400'
                          : 'text-[var(--text-primary)]'
                      }`}
                    >
                      {formatMMK(changeDue, lang)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer: Cancel + Big Checkout Button */}
            <div className="flex items-center gap-2.5 border-t border-[var(--border-subtle)] px-5 py-3.5 bg-[var(--bg-surface-subtle)] shrink-0">
              <button
                type="button"
                onClick={() => setCheckoutModalOpen(false)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] transition-colors cursor-pointer whitespace-nowrap"
              >
                {t(UI_TEXT.modals.cancel, lang)}
              </button>
              <button
                type="button"
                disabled={
                  cart.length === 0 || submitting || (paymentMethod === 'cash' && cashReceived < total)
                }
                onClick={handleCheckout}
                className="flex-1 rounded-xl bg-emerald-600 px-4 py-3 text-sm font-bold text-white hover:bg-emerald-700 disabled:bg-[var(--bg-surface-muted)] disabled:text-[var(--text-muted)] disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {submitting
                  ? lang === 'mm'
                    ? 'လုပ်ဆောင်နေပါသည်...'
                    : 'Processing...'
                  : t(UI_TEXT.pos.checkoutBtn, lang)}
              </button>
            </div>
          </div>
        </div>
      )}

      <BarcodeScannerModal
        isOpen={scannerOpen}
        products={products}
        lang={lang}
        onClose={() => setScannerOpen(false)}
        onDetected={handleBarcodeLookup}
      />
    </div>
  );
};
