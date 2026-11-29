import React from 'react';
import { PackagePlus, X } from 'lucide-react';
import { Branch, Language, Product } from '../types/pos';
import { formatMMK } from '../utils/formatters';

interface LowStockModalProps {
  isOpen: boolean;
  products: Product[];
  activeBranch: Branch;
  multiBranchEnabled: boolean;
  lang: Language;
  isSnoozed: boolean;
  onClose: () => void;
  onRestock: (product: Product) => void;
  onOpenInventory: () => void;
}

export const LowStockModal: React.FC<LowStockModalProps> = ({
  isOpen,
  products,
  activeBranch,
  multiBranchEnabled,
  lang,
  isSnoozed,
  onClose,
  onRestock,
  onOpenInventory,
}) => {
  if (!isOpen) return null;

  const sortedAlerts = [...products].sort((a, b) => a.stock - b.stock);
  const outCount = sortedAlerts.filter((p) => p.stock <= 0).length;
  const lowCount = sortedAlerts.length - outCount;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-lg rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3.5 bg-[var(--bg-surface-subtle)] shrink-0">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)] truncate">
              {lang === 'mm'
                ? '⚠️ လက်ကျန်နည်း / ပြတ်နေသော ပစ္စည်းများ'
                : '⚠️ Low & Out-of-Stock Items'}
            </h2>
            <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
              {multiBranchEnabled ? `${activeBranch.code} · ` : ''}
              {lang === 'mm'
                ? `ပစ္စည်းပြတ်: ${outCount} · လက်ကျန်နည်း: ${lowCount}`
                : `Out of stock: ${outCount} · Low stock: ${lowCount}`}
              {isSnoozed &&
                (lang === 'mm'
                  ? ' · မှိတ်တုတ်သတိပေးချက် ၁၀ မိနစ် ခေတ္တရပ်ထားသည်'
                  : ' · Blinking paused for 10 mins')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={lang === 'mm' ? 'ပိတ်မည်' : 'Close'}
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-surface-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {sortedAlerts.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--text-muted)]">
              {lang === 'mm'
                ? 'လက်ကျန်နည်းနေသော ပစ္စည်း မရှိပါ'
                : 'All products are well stocked'}
            </div>
          ) : (
            sortedAlerts.map((product) => {
              const isOut = product.stock <= 0;
              return (
                <div
                  key={product.id}
                  className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 ${
                    isOut
                      ? 'border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30'
                      : 'border-amber-200 dark:border-amber-900/70 bg-amber-50/70 dark:bg-amber-950/25'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold ${
                          isOut
                            ? 'bg-red-600 text-white'
                            : 'bg-amber-500 text-slate-950'
                        }`}
                      >
                        <span aria-hidden="true">{isOut ? '🔴' : '⚠️'}</span>
                        <span>
                          {isOut
                            ? lang === 'mm'
                              ? 'ပစ္စည်း ပြတ်'
                              : 'Out of Stock'
                            : lang === 'mm'
                            ? `လက်ကျန်နည်း: ${product.stock}`
                            : `Low: ${product.stock}`}
                        </span>
                      </span>
                      <span className="font-mono-num text-[11px] text-[var(--text-muted)]">
                        {product.sku}
                      </span>
                    </div>
                    <div className="mt-1 text-sm font-semibold text-[var(--text-primary)] truncate">
                      {lang === 'mm' ? product.nameMm : product.nameEn}
                    </div>
                    <div className="text-xs text-[var(--text-muted)] font-mono-num">
                      {formatMMK(product.sellPrice, lang)} ·{' '}
                      {lang === 'mm' ? `အနည်းဆုံး: ${product.minStock}` : `Min: ${product.minStock}`}{' '}
                      {lang === 'mm' ? product.unitMm : product.unitEn}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onRestock(product);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent-soft-border)] bg-[var(--accent-soft)] px-3 py-2 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--accent-soft-hover)] cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <PackagePlus className="w-3.5 h-3.5" />
                    <span>{lang === 'mm' ? 'စတော့ဖြည့်' : 'Restock'}</span>
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] px-5 py-3.5 bg-[var(--bg-surface-subtle)] shrink-0">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenInventory();
            }}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--accent-text)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
          >
            {lang === 'mm' ? 'ကုန်ပစ္စည်းစာရင်းသို့ သွားမည်' : 'Go to Inventory'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-[var(--text-primary)] px-4 py-2 text-xs font-semibold text-[var(--bg-surface)] hover:opacity-90 cursor-pointer"
          >
            {lang === 'mm' ? 'ပိတ်မည်' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
};
