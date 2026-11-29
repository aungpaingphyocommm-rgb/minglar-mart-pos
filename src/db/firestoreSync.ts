import {
  CollectionReference,
  DocumentData,
  DocumentReference,
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { SEED_MOVEMENTS, SEED_PRODUCTS, SEED_SALES } from '../data/seedData';
import { DEFAULT_SHOP_ID, OperationType, auth, db, handleFirestoreError } from '../firebase';
import {
  Branch,
  Product,
  Sale,
  StockMovement,
  StoreSettings,
  UserFunctionLimits,
} from '../types/pos';
import { FullStoreSnapshot } from './offlineDb';

export interface FirestoreSyncMetadata {
  fromCache: boolean;
  hasPendingWrites: boolean;
  branchesLoaded: boolean;
  productsLoaded: boolean;
  salesLoaded: boolean;
}

const SEED_PRODUCT_ID_SET = new Set(SEED_PRODUCTS.map((p) => p.id));
const SEED_SALE_ID_SET = new Set(SEED_SALES.map((s) => s.id));
const SEED_MOVEMENT_ID_SET = new Set(SEED_MOVEMENTS.map((m) => m.id));

type SyncCollectionName = 'branches' | 'products' | 'sales' | 'movements' | 'settings';

const knownIds: Record<SyncCollectionName, Set<string>> = {
  branches: new Set<string>(),
  products: new Set<string>(),
  sales: new Set<string>(),
  movements: new Set<string>(),
  settings: new Set<string>(),
};

export function resetKnownFirestoreIds() {
  knownIds.branches.clear();
  knownIds.products.clear();
  knownIds.sales.clear();
  knownIds.movements.clear();
  knownIds.settings.clear();
}

export function toFirestoreDocId(_shopId: string, entityId: string): string {
  return entityId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

function resolveFirestoreDocId(
  _col: SyncCollectionName,
  _shopId: string,
  entityId: string
): string {
  return toFirestoreDocId('', entityId);
}

function clampStr(val: string | undefined, maxLen: number): string {
  return (val ?? '').slice(0, maxLen);
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

function getInfoOwnerId(existingOwnerId?: string): string | undefined {
  const candidate = existingOwnerId || auth?.currentUser?.uid;
  return candidate ? clampStr(candidate, 128) : undefined;
}

function buildBranchCreatePayload(shopId: string, branch: Branch) {
  const nowIso = new Date().toISOString();
  return stripUndefined({
    id: clampStr(branch.id, 128),
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    ownerId: getInfoOwnerId(branch.ownerId),
    code: clampStr(branch.code, 32) || 'BR',
    nameMm: clampStr(branch.nameMm, 120) || 'Branch',
    nameEn: clampStr(branch.nameEn, 120) || 'Branch',
    phone: clampStr(branch.phone, 40),
    addressMm: clampStr(branch.addressMm, 300),
    addressEn: clampStr(branch.addressEn, 300),
    isMain: Boolean(branch.isMain),
    createdAt: clampStr(branch.createdAt || nowIso, 64),
    updatedAt: clampStr(branch.updatedAt || nowIso, 64),
    serverCreatedAt: serverTimestamp(),
    serverUpdatedAt: serverTimestamp(),
  });
}

function buildBranchUpdatePayload(branch: Branch, shopId = DEFAULT_SHOP_ID) {
  return stripUndefined({
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    code: clampStr(branch.code, 32) || 'BR',
    nameMm: clampStr(branch.nameMm, 120) || 'Branch',
    nameEn: clampStr(branch.nameEn, 120) || 'Branch',
    phone: clampStr(branch.phone, 40),
    addressMm: clampStr(branch.addressMm, 300),
    addressEn: clampStr(branch.addressEn, 300),
    isMain: Boolean(branch.isMain),
    updatedAt: clampStr(branch.updatedAt || new Date().toISOString(), 64),
    serverUpdatedAt: serverTimestamp(),
  });
}

function buildProductCreatePayload(shopId: string, product: Product, fallbackBranchId = 'branch-1') {
  const nowIso = new Date().toISOString();
  return stripUndefined({
    id: clampStr(product.id, 128),
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    ownerId: getInfoOwnerId(product.ownerId),
    branchId: clampStr(product.branchId || fallbackBranchId, 128),
    sku: clampStr(product.sku, 64) || 'SKU',
    nameMm: clampStr(product.nameMm, 160) || 'Product',
    nameEn: clampStr(product.nameEn, 160) || 'Product',
    category: product.category,
    costPrice: Math.max(0, Number(product.costPrice) || 0),
    sellPrice: Math.max(0, Number(product.sellPrice) || 0),
    stock: Math.max(0, Number(product.stock) || 0),
    branchStocks: product.branchStocks ?? undefined,
    minStock: Math.max(0, Number(product.minStock) || 0),
    unitMm: clampStr(product.unitMm, 32) || 'ခု',
    unitEn: clampStr(product.unitEn, 32) || 'pcs',
    updatedAt: clampStr(product.updatedAt || nowIso, 64),
    serverCreatedAt: serverTimestamp(),
    serverUpdatedAt: serverTimestamp(),
  });
}

function buildProductUpdatePayload(
  product: Product,
  shopId = DEFAULT_SHOP_ID,
  fallbackBranchId = 'branch-1'
) {
  return stripUndefined({
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    branchId: clampStr(product.branchId || fallbackBranchId, 128),
    sku: clampStr(product.sku, 64) || 'SKU',
    nameMm: clampStr(product.nameMm, 160) || 'Product',
    nameEn: clampStr(product.nameEn, 160) || 'Product',
    category: product.category,
    costPrice: Math.max(0, Number(product.costPrice) || 0),
    sellPrice: Math.max(0, Number(product.sellPrice) || 0),
    stock: Math.max(0, Number(product.stock) || 0),
    branchStocks: product.branchStocks ?? undefined,
    minStock: Math.max(0, Number(product.minStock) || 0),
    unitMm: clampStr(product.unitMm, 32) || 'ခု',
    unitEn: clampStr(product.unitEn, 32) || 'pcs',
    updatedAt: clampStr(product.updatedAt || new Date().toISOString(), 64),
    serverUpdatedAt: serverTimestamp(),
  });
}

function buildSaleCreatePayload(shopId: string, sale: Sale, fallbackBranchId = 'branch-1') {
  const nowIso = new Date().toISOString();
  return stripUndefined({
    id: clampStr(sale.id, 128),
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    ownerId: getInfoOwnerId(sale.ownerId),
    invoiceNo: clampStr(sale.invoiceNo, 64),
    branchId: clampStr(sale.branchId || fallbackBranchId, 128),
    branchNameMm: sale.branchNameMm ? clampStr(sale.branchNameMm, 120) : undefined,
    branchNameEn: sale.branchNameEn ? clampStr(sale.branchNameEn, 120) : undefined,
    items: sale.items.slice(0, 100).map((item) => ({
      productId: clampStr(item.productId, 128),
      sku: clampStr(item.sku, 64),
      nameMm: clampStr(item.nameMm, 160),
      nameEn: clampStr(item.nameEn, 160),
      unitMm: clampStr(item.unitMm, 32),
      unitEn: clampStr(item.unitEn, 32),
      qty: Number(item.qty) || 0,
      unitPrice: Number(item.unitPrice) || 0,
      costPrice: Number(item.costPrice) || 0,
      subtotal: Number(item.subtotal) || 0,
    })),
    subtotal: Number(sale.subtotal) || 0,
    discount: Number(sale.discount) || 0,
    total: Number(sale.total) || 0,
    profit: Number(sale.profit) || 0,
    paymentMethod: sale.paymentMethod,
    amountPaid: Number(sale.amountPaid) || 0,
    changeGiven: Math.max(0, Number(sale.changeGiven) || 0),
    status: sale.status,
    synced: Boolean(sale.synced),
    note: sale.note ? clampStr(sale.note, 300) : undefined,
    reversalReason: sale.reversalReason ? clampStr(sale.reversalReason, 300) : undefined,
    reversedAt: sale.reversedAt ? clampStr(sale.reversedAt, 64) : undefined,
    reversedItems: sale.reversedItems ?? undefined,
    reversalOfInvoiceNo: sale.reversalOfInvoiceNo
      ? clampStr(sale.reversalOfInvoiceNo, 64)
      : undefined,
    createdAt: clampStr(sale.createdAt || nowIso, 64),
    updatedAt: clampStr(sale.updatedAt || sale.createdAt || nowIso, 64),
    serverCreatedAt: serverTimestamp(),
    serverUpdatedAt: serverTimestamp(),
  });
}

function buildMovementCreatePayload(
  shopId: string,
  mov: StockMovement,
  fallbackBranchId = 'branch-1'
) {
  const created = clampStr(mov.createdAt || new Date().toISOString(), 64);
  return stripUndefined({
    id: clampStr(mov.id, 128),
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    ownerId: getInfoOwnerId(mov.ownerId),
    productId: clampStr(mov.productId, 128),
    sku: clampStr(mov.sku, 64),
    productNameMm: clampStr(mov.productNameMm, 160),
    productNameEn: clampStr(mov.productNameEn, 160),
    branchId: clampStr(mov.branchId || fallbackBranchId, 128),
    branchNameMm: mov.branchNameMm ? clampStr(mov.branchNameMm, 120) : undefined,
    branchNameEn: mov.branchNameEn ? clampStr(mov.branchNameEn, 120) : undefined,
    type: mov.type,
    delta: Number(mov.delta) || 0,
    previousStock: Math.max(0, Number(mov.previousStock) || 0),
    newStock: Math.max(0, Number(mov.newStock) || 0),
    reason: clampStr(mov.reason, 300),
    synced: Boolean(mov.synced),
    createdAt: created,
    updatedAt: clampStr(mov.updatedAt || created, 64),
    serverCreatedAt: serverTimestamp(),
  });
}

function sanitizeUserLimits(
  limits?: Partial<UserFunctionLimits> | null
): UserFunctionLimits | undefined {
  if (!limits || typeof limits !== 'object') return undefined;
  return {
    allowBranchChange: Boolean(limits.allowBranchChange),
    allowSalesReport: Boolean(limits.allowSalesReport),
    allowSaleReversal: Boolean(limits.allowSaleReversal),
    allowDiscount: Boolean(limits.allowDiscount),
    allowInventoryEdit: Boolean(limits.allowInventoryEdit),
    allowRestock: Boolean(limits.allowRestock),
    allowStockLedger: Boolean(limits.allowStockLedger),
    allowSettings: Boolean(limits.allowSettings),
  };
}

function buildSettingsCreatePayload(shopId: string, settings: StoreSettings) {
  const nowIso = new Date().toISOString();
  return stripUndefined({
    id: clampStr(settings.id || 'default', 128),
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    ownerId: getInfoOwnerId(settings.ownerId),
    storeNameMm: clampStr(settings.storeNameMm, 120),
    storeNameEn: clampStr(settings.storeNameEn, 120),
    phone: clampStr(settings.phone, 40),
    addressMm: clampStr(settings.addressMm, 300),
    addressEn: clampStr(settings.addressEn, 300),
    receiptFooterMm: clampStr(settings.receiptFooterMm, 200),
    receiptFooterEn: clampStr(settings.receiptFooterEn, 200),
    defaultLanguage: settings.defaultLanguage,
    theme: settings.theme ?? 'light',
    activeBranchId: settings.activeBranchId
      ? clampStr(settings.activeBranchId, 128)
      : undefined,
    multiBranchEnabled: settings.multiBranchEnabled ?? true,
    lastSyncedAt: settings.lastSyncedAt ?? null,
    pinEnabled: settings.pinEnabled !== undefined ? Boolean(settings.pinEnabled) : undefined,
    pinSalt:
      settings.pinSalt === null
        ? null
        : settings.pinSalt
        ? clampStr(settings.pinSalt, 64)
        : undefined,
    adminPinHash:
      settings.adminPinHash === null
        ? null
        : settings.adminPinHash
        ? clampStr(settings.adminPinHash, 128)
        : undefined,
    userPinHash:
      settings.userPinHash === null
        ? null
        : settings.userPinHash
        ? clampStr(settings.userPinHash, 128)
        : undefined,
    userLimits: sanitizeUserLimits(settings.userLimits),
    updatedAt: clampStr(settings.updatedAt || nowIso, 64),
    serverCreatedAt: serverTimestamp(),
    serverUpdatedAt: serverTimestamp(),
  });
}

function buildSettingsUpdatePayload(settings: StoreSettings, shopId = DEFAULT_SHOP_ID) {
  return stripUndefined({
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    storeNameMm: clampStr(settings.storeNameMm, 120),
    storeNameEn: clampStr(settings.storeNameEn, 120),
    phone: clampStr(settings.phone, 40),
    addressMm: clampStr(settings.addressMm, 300),
    addressEn: clampStr(settings.addressEn, 300),
    receiptFooterMm: clampStr(settings.receiptFooterMm, 200),
    receiptFooterEn: clampStr(settings.receiptFooterEn, 200),
    defaultLanguage: settings.defaultLanguage,
    theme: settings.theme ?? 'light',
    activeBranchId: settings.activeBranchId
      ? clampStr(settings.activeBranchId, 128)
      : undefined,
    multiBranchEnabled: settings.multiBranchEnabled ?? true,
    lastSyncedAt: settings.lastSyncedAt ?? null,
    pinEnabled: settings.pinEnabled !== undefined ? Boolean(settings.pinEnabled) : undefined,
    pinSalt:
      settings.pinSalt === null
        ? null
        : settings.pinSalt
        ? clampStr(settings.pinSalt, 64)
        : undefined,
    adminPinHash:
      settings.adminPinHash === null
        ? null
        : settings.adminPinHash
        ? clampStr(settings.adminPinHash, 128)
        : undefined,
    userPinHash:
      settings.userPinHash === null
        ? null
        : settings.userPinHash
        ? clampStr(settings.userPinHash, 128)
        : undefined,
    userLimits: sanitizeUserLimits(settings.userLimits),
    updatedAt: clampStr(settings.updatedAt || new Date().toISOString(), 64),
    serverUpdatedAt: serverTimestamp(),
  });
}

function cleanFirestoreDoc<T>(raw: Record<string, unknown>, fallbackDocId?: string): T {
  const copy = { ...raw };
  if (!copy.id && fallbackDocId) {
    copy.id = fallbackDocId;
  }
  delete copy.serverCreatedAt;
  delete copy.serverUpdatedAt;
  if (copy.createdAt instanceof Timestamp) {
    copy.createdAt = copy.createdAt.toDate().toISOString();
  }
  if (copy.updatedAt instanceof Timestamp) {
    copy.updatedAt = copy.updatedAt.toDate().toISOString();
  }
  return copy as T;
}

function dedupeAndTrackDocs<
  T extends { id: string; shopId?: string; updatedAt?: string; createdAt?: string; branchStocks?: Record<string, number>; status?: string; branchId?: string; stock?: number }
>(
  col: SyncCollectionName,
  rawDocs: Array<{ firestoreId: string; data: T }>
): T[] {
  const groups = new Map<string, Array<{ firestoreId: string; data: T }>>();
  for (const entry of rawDocs) {
    const entityId = toFirestoreDocId('', entry.data.id || entry.firestoreId);
    const list = groups.get(entityId);
    if (list) {
      list.push(entry);
    } else {
      groups.set(entityId, [entry]);
    }
  }

  const result: T[] = [];
  for (const [entityId, entries] of groups.entries()) {
    const sorted = [...entries].sort((a, b) => {
      const aTs = a.data.updatedAt ?? a.data.createdAt ?? '';
      const bTs = b.data.updatedAt ?? b.data.createdAt ?? '';
      if (aTs !== bTs) return aTs.localeCompare(bTs);
      const aCanon = a.firestoreId === entityId ? 1 : 0;
      const bCanon = b.firestoreId === entityId ? 1 : 0;
      if (aCanon !== bCanon) return aCanon - bCanon;
      const aShop = a.data.shopId === DEFAULT_SHOP_ID ? 1 : 0;
      const bShop = b.data.shopId === DEFAULT_SHOP_ID ? 1 : 0;
      return aShop - bShop;
    });

    let winner = sorted[sorted.length - 1].data;

    if (col === 'products' && sorted.length > 1) {
      const mergedBranchStocks: Record<string, number> = {};
      for (const item of sorted) {
        if (item.data.branchStocks && typeof item.data.branchStocks === 'object') {
          for (const [bId, qty] of Object.entries(item.data.branchStocks)) {
            const num = Number(qty);
            if (!Number.isNaN(num) && num >= 0) {
              mergedBranchStocks[bId] = num;
            }
          }
        }
      }
      if (Object.keys(mergedBranchStocks).length > 0) {
        const bId = winner.branchId || 'branch-1';
        winner = {
          ...winner,
          branchStocks: mergedBranchStocks,
          stock: mergedBranchStocks[bId] ?? winner.stock ?? 0,
        };
      }
    } else if (col === 'sales' && sorted.length > 1) {
      const voidedEntry = [...sorted].reverse().find((e) => e.data.status === 'voided');
      if (voidedEntry) {
        winner = voidedEntry.data;
      }
    }

    result.push({ ...winner, id: entityId });
  }
  return result;
}

export function subscribeToStoreCollections(params: {
  shopId: string;
  branchId: string;
  onBranches: (
    branches: Branch[],
    meta: { fromCache: boolean; hasPendingWrites: boolean; cloudHasData: boolean }
  ) => void;
  onProducts: (
    products: Product[],
    meta: {
      fromCache: boolean;
      hasPendingWrites: boolean;
      cloudHasData: boolean;
      productsCount: number;
    }
  ) => void;
  onSales: (
    sales: Sale[],
    meta: { fromCache: boolean; hasPendingWrites: boolean; cloudHasData: boolean }
  ) => void;
  onMovements: (
    movements: StockMovement[],
    meta: { fromCache: boolean; cloudHasData: boolean }
  ) => void;
  onSettings: (settings: StoreSettings | null, meta?: { fromCache: boolean }) => void;
  onInitialEmptyCloud?: () => void;
  onError: (err: Error) => void;
}): () => void {
  const {
    shopId,
    onBranches,
    onProducts,
    onSales,
    onMovements,
    onSettings,
    onInitialEmptyCloud,
    onError,
  } = params;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;

  if (!db) {
    return () => {};
  }
  const firestore = db;

  let unsubscribed = false;
  let checkedBootstrap = false;
  let initialBranchesEmpty: boolean | null = null;
  let initialProductsEmpty: boolean | null = null;
  let initialBranchesFromCache = true;
  let initialProductsFromCache = true;
  let cloudHasData = false;

  const maybeTriggerBootstrap = () => {
    if (initialBranchesEmpty === false || initialProductsEmpty === false) {
      cloudHasData = true;
    }
    if (
      checkedBootstrap ||
      initialBranchesEmpty === null ||
      initialProductsEmpty === null ||
      initialBranchesFromCache ||
      initialProductsFromCache
    ) {
      return;
    }
    checkedBootstrap = true;
    if (initialBranchesEmpty && initialProductsEmpty && onInitialEmptyCloud) {
      onInitialEmptyCloud();
    }
  };

  const branchesCol = collection(firestore, 'branches');
  const unsubBranches = onSnapshot(
    branchesCol,
    { includeMetadataChanges: true },
    (snap) => {
      if (unsubscribed) return;
      knownIds.branches = new Set(snap.docs.map((d) => d.id));
      initialBranchesEmpty = snap.empty;
      initialBranchesFromCache = snap.metadata.fromCache;
      if (!snap.empty) {
        cloudHasData = true;
      }
      const rawList = snap.docs.map((d) => ({
        firestoreId: d.id,
        data: cleanFirestoreDoc<Branch>(d.data({ serverTimestamps: 'estimate' }), d.id),
      }));
      const list = dedupeAndTrackDocs('branches', rawList).sort((a, b) =>
        a.isMain === b.isMain ? a.code.localeCompare(b.code) : a.isMain ? -1 : 1
      );
      maybeTriggerBootstrap();
      onBranches(list, {
        fromCache: snap.metadata.fromCache,
        hasPendingWrites: snap.metadata.hasPendingWrites,
        cloudHasData,
      });
    },
    (error) => {
      if (unsubscribed) return;
      try {
        handleFirestoreError(error, OperationType.GET, 'branches');
      } catch (e) {
        onError(e instanceof Error ? e : new Error(String(e)));
      }
    }
  );

  const productsCol = collection(firestore, 'products');
  const unsubProducts = onSnapshot(
    productsCol,
    { includeMetadataChanges: true },
    (snap) => {
      if (unsubscribed) return;
      knownIds.products = new Set(snap.docs.map((d) => d.id));
      initialProductsEmpty = snap.empty;
      initialProductsFromCache = snap.metadata.fromCache;
      if (!snap.empty) {
        cloudHasData = true;
      }
      const rawList = snap.docs.map((d) => ({
        firestoreId: d.id,
        data: cleanFirestoreDoc<Product>(d.data({ serverTimestamps: 'estimate' }), d.id),
      }));
      const list = dedupeAndTrackDocs('products', rawList).sort((a, b) =>
        a.nameEn.localeCompare(b.nameEn)
      );
      maybeTriggerBootstrap();
      onProducts(list, {
        fromCache: snap.metadata.fromCache,
        hasPendingWrites: snap.metadata.hasPendingWrites,
        cloudHasData,
        productsCount: snap.size,
      });
    },
    (error) => {
      if (unsubscribed) return;
      try {
        handleFirestoreError(error, OperationType.GET, 'products');
      } catch (e) {
        onError(e instanceof Error ? e : new Error(String(e)));
      }
    }
  );

  const salesCol = collection(firestore, 'sales');
  const unsubSales = onSnapshot(
    salesCol,
    { includeMetadataChanges: true },
    (snap) => {
      if (unsubscribed) return;
      knownIds.sales = new Set(snap.docs.map((d) => d.id));
      if (!snap.empty) {
        cloudHasData = true;
      }
      const rawList = snap.docs.map((d) => ({
        firestoreId: d.id,
        data: cleanFirestoreDoc<Sale>(d.data({ serverTimestamps: 'estimate' }), d.id),
      }));
      const list = dedupeAndTrackDocs('sales', rawList).sort((a, b) =>
        (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
      );
      onSales(list, {
        fromCache: snap.metadata.fromCache,
        hasPendingWrites: snap.metadata.hasPendingWrites,
        cloudHasData,
      });
    },
    (error) => {
      if (unsubscribed) return;
      try {
        handleFirestoreError(error, OperationType.GET, 'sales');
      } catch (e) {
        onError(e instanceof Error ? e : new Error(String(e)));
      }
    }
  );

  const movementsCol = collection(firestore, 'movements');
  const unsubMovements = onSnapshot(
    movementsCol,
    { includeMetadataChanges: true },
    (snap) => {
      if (unsubscribed) return;
      knownIds.movements = new Set(snap.docs.map((d) => d.id));
      if (!snap.empty) {
        cloudHasData = true;
      }
      const rawList = snap.docs.map((d) => ({
        firestoreId: d.id,
        data: cleanFirestoreDoc<StockMovement>(d.data({ serverTimestamps: 'estimate' }), d.id),
      }));
      const list = dedupeAndTrackDocs('movements', rawList).sort((a, b) =>
        (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
      );
      onMovements(list, { fromCache: snap.metadata.fromCache, cloudHasData });
    },
    (error) => {
      if (unsubscribed) return;
      try {
        handleFirestoreError(error, OperationType.GET, 'movements');
      } catch (e) {
        onError(e instanceof Error ? e : new Error(String(e)));
      }
    }
  );

  const settingsCol = collection(firestore, 'settings');
  const unsubSettings = onSnapshot(
    settingsCol,
    { includeMetadataChanges: true },
    (snap) => {
      if (unsubscribed) return;
      knownIds.settings = new Set(snap.docs.map((d) => d.id));
      if (snap.empty) {
        onSettings(null, { fromCache: snap.metadata.fromCache });
      } else {
        cloudHasData = true;
        const rawList = snap.docs.map((d) => ({
          firestoreId: d.id,
          data: cleanFirestoreDoc<StoreSettings>(d.data({ serverTimestamps: 'estimate' }), d.id),
        }));
        const list = dedupeAndTrackDocs('settings', rawList);
        const preferred =
          list.find((s) => s.shopId === effectiveShopId) ?? list[0];
        onSettings(preferred ?? null, { fromCache: snap.metadata.fromCache });
      }
    },
    (error) => {
      if (unsubscribed) return;
      try {
        handleFirestoreError(error, OperationType.GET, 'settings');
      } catch (e) {
        onError(e instanceof Error ? e : new Error(String(e)));
      }
    }
  );

  return () => {
    unsubscribed = true;
    unsubBranches();
    unsubProducts();
    unsubSales();
    unsubMovements();
    unsubSettings();
  };
}

function reportWriteError(
  error: unknown,
  op: OperationType,
  path: string,
  onError?: (err: Error) => void
) {
  try {
    handleFirestoreError(error, op, path);
  } catch (e) {
    const err = e instanceof Error ? e : new Error(String(e));
    if (onError) onError(err);
  }
}

export async function pushSnapshotToFirestoreAsync(
  shopId: string,
  branchId: string,
  snapshot: FullStoreSnapshot,
  isOffline = false,
  onError?: (err: Error) => void
): Promise<void> {
  if (!db) {
    throw new Error('Firebase is not configured (missing VITE_FIREBASE_CONFIG).');
  }
  const firestore = db;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const mainBranchId =
    snapshot.branches.find((b) => b.isMain)?.id ?? snapshot.branches[0]?.id ?? branchId;

  try {
    if (!isOffline) {
      const [bSnap, pSnap, sSnap, mSnap, stSnap] = await Promise.all([
        getDocs(collection(firestore, 'branches')),
        getDocs(collection(firestore, 'products')),
        getDocs(collection(firestore, 'sales')),
        getDocs(collection(firestore, 'movements')),
        getDocs(collection(firestore, 'settings')),
      ]);
      knownIds.branches = new Set(bSnap.docs.map((d) => d.id));
      knownIds.products = new Set(pSnap.docs.map((d) => d.id));
      knownIds.sales = new Set(sSnap.docs.map((d) => d.id));
      knownIds.movements = new Set(mSnap.docs.map((d) => d.id));
      knownIds.settings = new Set(stSnap.docs.map((d) => d.id));
      dedupeAndTrackDocs(
        'branches',
        bSnap.docs.map((d) => ({
          firestoreId: d.id,
          data: cleanFirestoreDoc<Branch>(d.data(), d.id),
        }))
      );
      dedupeAndTrackDocs(
        'products',
        pSnap.docs.map((d) => ({
          firestoreId: d.id,
          data: cleanFirestoreDoc<Product>(d.data(), d.id),
        }))
      );
      dedupeAndTrackDocs(
        'sales',
        sSnap.docs.map((d) => ({
          firestoreId: d.id,
          data: cleanFirestoreDoc<Sale>(d.data(), d.id),
        }))
      );
      dedupeAndTrackDocs(
        'movements',
        mSnap.docs.map((d) => ({
          firestoreId: d.id,
          data: cleanFirestoreDoc<StockMovement>(d.data(), d.id),
        }))
      );
      dedupeAndTrackDocs(
        'settings',
        stSnap.docs.map((d) => ({
          firestoreId: d.id,
          data: cleanFirestoreDoc<StoreSettings>(d.data(), d.id),
        }))
      );
    }

    // 1. Branches & Settings first (ensures branch docs exist before sales validation)
    const headerBatch = writeBatch(firestore);
    let headerOps = 0;

    for (const branch of snapshot.branches) {
      const docId = resolveFirestoreDocId('branches', effectiveShopId, branch.id);
      const ref = doc(firestore, 'branches', docId);
      if (knownIds.branches.has(docId)) {
        headerBatch.set(ref, buildBranchUpdatePayload(branch, effectiveShopId), { merge: true });
      } else {
        headerBatch.set(ref, buildBranchCreatePayload(effectiveShopId, branch), { merge: true });
        knownIds.branches.add(docId);
      }
      headerOps++;
    }

    const settingsEntityId = snapshot.settings.id || 'default';
    const settingsDocId = resolveFirestoreDocId('settings', effectiveShopId, settingsEntityId);
    const settingsRef = doc(firestore, 'settings', settingsDocId);
    const syncedSettings: StoreSettings = {
      ...snapshot.settings,
      shopId: effectiveShopId,
      lastSyncedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (knownIds.settings.has(settingsDocId)) {
      headerBatch.set(settingsRef, buildSettingsUpdatePayload(syncedSettings, effectiveShopId), {
        merge: true,
      });
    } else {
      headerBatch.set(settingsRef, buildSettingsCreatePayload(effectiveShopId, syncedSettings), {
        merge: true,
      });
      knownIds.settings.add(settingsDocId);
    }
    headerOps++;

    if (headerOps > 0) {
      if (isOffline) {
        void headerBatch.commit().catch((err) =>
          reportWriteError(err, OperationType.WRITE, 'batch', onError)
        );
      } else {
        await headerBatch.commit();
      }
    }

    // 2. Chunk shop products, sales, and movements in batches of <= 400
    const ops: Array<(b: ReturnType<typeof writeBatch>) => void> = [];

    for (const product of snapshot.products) {
      const prodBranchId = product.branchId || mainBranchId;
      const normalizedProd: Product = {
        ...product,
        shopId: effectiveShopId,
        branchId: prodBranchId,
        updatedAt: product.updatedAt || new Date().toISOString(),
      };
      const docId = resolveFirestoreDocId('products', effectiveShopId, normalizedProd.id);
      const ref = doc(firestore, 'products', docId);
      if (knownIds.products.has(docId)) {
        ops.push((b) =>
          b.set(ref, buildProductUpdatePayload(normalizedProd, effectiveShopId, prodBranchId), {
            merge: true,
          })
        );
      } else {
        knownIds.products.add(docId);
        ops.push((b) =>
          b.set(ref, buildProductCreatePayload(effectiveShopId, normalizedProd, prodBranchId), {
            merge: true,
          })
        );
      }
    }

    for (const sale of snapshot.sales) {
      const saleBranchId = sale.branchId || mainBranchId;
      const normalizedSale: Sale = {
        ...sale,
        shopId: effectiveShopId,
        branchId: saleBranchId,
        synced: true,
        updatedAt: sale.updatedAt || new Date().toISOString(),
      };
      const docId = resolveFirestoreDocId('sales', effectiveShopId, normalizedSale.id);
      const ref = doc(firestore, 'sales', docId);
      if (!knownIds.sales.has(docId)) {
        knownIds.sales.add(docId);
        ops.push((b) =>
          b.set(ref, buildSaleCreatePayload(effectiveShopId, normalizedSale, saleBranchId), {
            merge: true,
          })
        );
      } else if (normalizedSale.status !== 'voided') {
        ops.push((b) =>
          b.set(
            ref,
            stripUndefined({
              shopId: effectiveShopId,
              branchId: clampStr(saleBranchId, 128),
              status: normalizedSale.status,
              reversedItems: normalizedSale.reversedItems ?? undefined,
              reversalReason: normalizedSale.reversalReason
                ? clampStr(normalizedSale.reversalReason, 300)
                : undefined,
              reversedAt: normalizedSale.reversedAt
                ? clampStr(normalizedSale.reversedAt, 64)
                : undefined,
              synced: true,
              updatedAt: clampStr(normalizedSale.updatedAt, 64),
              serverUpdatedAt: serverTimestamp(),
            }),
            { merge: true }
          )
        );
      }
    }

    for (const mov of snapshot.movements) {
      const movBranchId = mov.branchId || mainBranchId;
      const docId = resolveFirestoreDocId('movements', effectiveShopId, mov.id);
      if (!knownIds.movements.has(docId)) {
        knownIds.movements.add(docId);
        const ref = doc(firestore, 'movements', docId);
        ops.push((b) =>
          b.set(
            ref,
            buildMovementCreatePayload(
              effectiveShopId,
              { ...mov, shopId: effectiveShopId, branchId: movBranchId, synced: true },
              movBranchId
            )
          )
        );
      }
    }

    for (let i = 0; i < ops.length; i += 400) {
      const chunk = ops.slice(i, i + 400);
      const b = writeBatch(firestore);
      chunk.forEach((apply) => apply(b));
      if (isOffline) {
        void b.commit().catch((err) =>
          reportWriteError(err, OperationType.WRITE, 'batch', onError)
        );
      } else {
        await b.commit();
      }
    }
  } catch (err) {
    reportWriteError(err, OperationType.WRITE, 'batch', onError);
    throw err;
  }
}

function isNotFoundFirestoreError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: string }).code)
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return code === 'not-found' || msg.includes('no document to update');
}

function isPermissionDeniedError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: string }).code)
      : '';
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return code === 'permission-denied' || msg.includes('missing or insufficient permissions');
}

async function upsertDocResilient(params: {
  ref: DocumentReference<DocumentData>;
  knownSet: Set<string>;
  docId: string;
  createPayload: Record<string, unknown>;
  updatePayload: Record<string, unknown>;
  path: string;
  onError?: (err: Error) => void;
}): Promise<void> {
  const { ref, knownSet, docId, createPayload, updatePayload, path, onError } = params;
  try {
    if (knownSet.has(docId)) {
      try {
        await setDoc(ref, updatePayload, { merge: true });
        return;
      } catch (err) {
        if (isPermissionDeniedError(err) || isNotFoundFirestoreError(err)) {
          const snap = await getDoc(ref).catch(() => null);
          if (!snap || !snap.exists()) {
            knownSet.delete(docId);
            await setDoc(ref, createPayload, { merge: true });
            knownSet.add(docId);
            return;
          }
        }
        throw err;
      }
    }

    const existingSnap = await getDoc(ref).catch(() => null);
    if (existingSnap && existingSnap.exists()) {
      knownSet.add(docId);
      await setDoc(ref, updatePayload, { merge: true });
    } else {
      await setDoc(ref, createPayload, { merge: true });
      knownSet.add(docId);
    }
  } catch (err) {
    reportWriteError(err, OperationType.WRITE, path, onError);
  }
}

export async function ensureSettingsDocExists(
  shopId: string,
  settings: StoreSettings
): Promise<void> {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const settingsDocId = toFirestoreDocId(effectiveShopId, settings.id || 'default');
  const ref = doc(db, 'settings', settingsDocId);
  try {
    const snap = await getDoc(ref).catch(() => null);
    if (!snap || !snap.exists()) {
      await setDoc(
        ref,
        buildSettingsCreatePayload(effectiveShopId, {
          ...settings,
          id: 'default',
          shopId: effectiveShopId,
          updatedAt: settings.updatedAt || new Date().toISOString(),
        }),
        { merge: true }
      );
      knownIds.settings.add(settingsDocId);
    }
  } catch {
    // Silently ignore if offline; settings will be created on next online sync or sale
  }
}

function buildSaleUpdatePayload(sale: Sale, shopId = DEFAULT_SHOP_ID) {
  return stripUndefined({
    shopId: clampStr(shopId || DEFAULT_SHOP_ID, 128),
    branchId: sale.branchId ? clampStr(sale.branchId, 128) : undefined,
    status: sale.status,
    reversedItems: sale.reversedItems ?? undefined,
    reversalReason: sale.reversalReason ? clampStr(sale.reversalReason, 300) : undefined,
    reversedAt: sale.reversedAt ? clampStr(sale.reversedAt, 64) : undefined,
    synced: true,
    updatedAt: clampStr(sale.updatedAt || new Date().toISOString(), 64),
    serverUpdatedAt: serverTimestamp(),
  });
}

async function fetchCollectionPreferServer<T>(
  colRef: CollectionReference<DocumentData>,
  isOffline: boolean
): Promise<{ docs: Array<{ id: string; data: T }> }> {
  const snap = isOffline
    ? await getDocs(colRef)
    : await getDocsFromServer(colRef).catch(() => getDocs(colRef));
  return {
    docs: snap.docs.map((d) => ({
      id: d.id,
      data: cleanFirestoreDoc<T>(
        d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>,
        d.id
      ),
    })),
  };
}

export interface DedupResult {
  found: number;
  cleaned: number;
  productsTotal: number;
}

export async function dedupFirestoreCollections(
  shopId: string = DEFAULT_SHOP_ID,
  mainBranchId = 'branch-1',
  onError?: (err: Error) => void
): Promise<DedupResult> {
  if (!db) {
    return { found: 0, cleaned: 0, productsTotal: 0 };
  }
  const firestore = db;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  // Branches & settings first so any subsequent writes have canonical parents
  const collectionsToDedup: SyncCollectionName[] = [
    'branches',
    'settings',
    'products',
    'sales',
    'movements',
  ];

  let totalFound = 0;
  let totalCleaned = 0;
  let productsTotal = 0;

  for (const colName of collectionsToDedup) {
    try {
      const snap = await getDocsFromServer(collection(firestore, colName)).catch(() =>
        getDocs(collection(firestore, colName))
      );

      interface DocEntry {
        firestoreId: string;
        ref: DocumentReference<DocumentData>;
        raw: Record<string, unknown>;
        clean: Record<string, unknown>;
      }

      const groups = new Map<string, DocEntry[]>();
      for (const d of snap.docs) {
        const raw = d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>;
        const clean = cleanFirestoreDoc<Record<string, unknown>>(raw, d.id);
        const rawEntityId =
          colName === 'settings'
            ? 'default'
            : typeof clean.id === 'string' && clean.id.trim()
            ? clean.id.trim()
            : d.id;
        const canonicalId = toFirestoreDocId(effectiveShopId, rawEntityId);
        const list = groups.get(canonicalId);
        const entry: DocEntry = { firestoreId: d.id, ref: d.ref, raw, clean };
        if (list) {
          list.push(entry);
        } else {
          groups.set(canonicalId, [entry]);
        }
      }

      const writeOps: Array<(b: ReturnType<typeof writeBatch>) => void> = [];
      const deleteOps: Array<(b: ReturnType<typeof writeBatch>) => void> = [];
      let colDeleted = 0;

      for (const [canonicalId, entries] of groups.entries()) {
        const sorted = [...entries].sort((a, b) => {
          const aTs = String(a.clean.updatedAt ?? a.clean.createdAt ?? '');
          const bTs = String(b.clean.updatedAt ?? b.clean.createdAt ?? '');
          if (aTs !== bTs) return aTs.localeCompare(bTs);
          const aShop = a.clean.shopId === effectiveShopId ? 1 : 0;
          const bShop = b.clean.shopId === effectiveShopId ? 1 : 0;
          if (aShop !== bShop) return aShop - bShop;
          const aCanon = a.firestoreId === canonicalId ? 1 : 0;
          const bCanon = b.firestoreId === canonicalId ? 1 : 0;
          return aCanon - bCanon;
        });

        let winner = sorted[sorted.length - 1];
        if (colName === 'sales' && sorted.length > 1) {
          const voidedEntry = [...sorted].reverse().find((e) => e.clean.status === 'voided');
          if (voidedEntry) {
            winner = voidedEntry;
          }
        }

        const nonCanonicalDocs = sorted.filter((e) => e.firestoreId !== canonicalId);
        const canonicalEntry = sorted.find((e) => e.firestoreId === canonicalId);
        const hasMultiple = sorted.length > 1;
        const hasDuplicatesOrOldIds = hasMultiple || nonCanonicalDocs.length > 0;

        if (hasDuplicatesOrOldIds) {
          totalFound += Math.max(nonCanonicalDocs.length, sorted.length - 1);
        }

        const winnerShopId =
          typeof winner.raw.shopId === 'string' ? winner.raw.shopId.trim() : '';
        const winnerBranchId =
          typeof winner.raw.branchId === 'string' && winner.raw.branchId.trim()
            ? winner.raw.branchId.trim()
            : mainBranchId;
        const needsBackfill =
          !winnerShopId ||
          ((colName === 'products' || colName === 'sales' || colName === 'movements') &&
            (typeof winner.raw.branchId !== 'string' || !winner.raw.branchId.trim()));

        if (hasDuplicatesOrOldIds || needsBackfill || !canonicalEntry) {
          const canonicalRef = doc(firestore, colName, canonicalId);
          const nowIso = new Date().toISOString();

          if (colName === 'products') {
            const mergedBranchStocks: Record<string, number> = {};
            for (const item of sorted) {
              const bs = item.clean.branchStocks as Record<string, unknown> | undefined;
              if (bs && typeof bs === 'object') {
                for (const [bKey, bVal] of Object.entries(bs)) {
                  const num = Number(bVal);
                  if (!Number.isNaN(num) && num >= 0) {
                    mergedBranchStocks[bKey] = num;
                  }
                }
              }
            }
            const baseProd = winner.clean as unknown as Product;
            const resolvedBranchStocks =
              Object.keys(mergedBranchStocks).length > 0
                ? mergedBranchStocks
                : { [winnerBranchId]: Math.max(0, Number(baseProd.stock) || 0) };
            const normalizedProd: Product = {
              ...baseProd,
              id: canonicalId,
              shopId: effectiveShopId,
              branchId: winnerBranchId,
              branchStocks: resolvedBranchStocks,
              stock:
                resolvedBranchStocks[winnerBranchId] ?? Math.max(0, Number(baseProd.stock) || 0),
              updatedAt: baseProd.updatedAt || nowIso,
            };

            if (!canonicalEntry) {
              knownIds.products.add(canonicalId);
              writeOps.push((b) =>
                b.set(
                  canonicalRef,
                  buildProductCreatePayload(effectiveShopId, normalizedProd, winnerBranchId),
                  { merge: true }
                )
              );
            } else {
              writeOps.push((b) =>
                b.set(
                  canonicalRef,
                  buildProductUpdatePayload(normalizedProd, effectiveShopId, winnerBranchId),
                  { merge: true }
                )
              );
            }
          } else if (colName === 'branches') {
            const baseBranch = winner.clean as unknown as Branch;
            const normalizedBranch: Branch = {
              ...baseBranch,
              id: canonicalId,
              shopId: effectiveShopId,
              updatedAt: baseBranch.updatedAt || baseBranch.createdAt || nowIso,
            };
            if (!canonicalEntry) {
              knownIds.branches.add(canonicalId);
              writeOps.push((b) =>
                b.set(canonicalRef, buildBranchCreatePayload(effectiveShopId, normalizedBranch), {
                  merge: true,
                })
              );
            } else {
              writeOps.push((b) =>
                b.set(canonicalRef, buildBranchUpdatePayload(normalizedBranch, effectiveShopId), {
                  merge: true,
                })
              );
            }
          } else if (colName === 'sales') {
            const baseSale = winner.clean as unknown as Sale;
            const normalizedSale: Sale = {
              ...baseSale,
              id: canonicalId,
              shopId: effectiveShopId,
              branchId: winnerBranchId,
              synced: true,
              updatedAt: baseSale.updatedAt || baseSale.createdAt || nowIso,
            };
            if (!canonicalEntry) {
              knownIds.sales.add(canonicalId);
              writeOps.push((b) =>
                b.set(
                  canonicalRef,
                  buildSaleCreatePayload(effectiveShopId, normalizedSale, winnerBranchId),
                  { merge: true }
                )
              );
            } else if (canonicalEntry.raw.status !== 'voided') {
              writeOps.push((b) =>
                b.set(canonicalRef, buildSaleUpdatePayload(normalizedSale, effectiveShopId), {
                  merge: true,
                })
              );
            }
          } else if (colName === 'movements') {
            const baseMov = winner.clean as unknown as StockMovement;
            const normalizedMov: StockMovement = {
              ...baseMov,
              id: canonicalId,
              shopId: effectiveShopId,
              branchId: winnerBranchId,
              synced: true,
              updatedAt: baseMov.updatedAt || baseMov.createdAt || nowIso,
            };
            if (!canonicalEntry) {
              knownIds.movements.add(canonicalId);
              writeOps.push((b) =>
                b.set(
                  canonicalRef,
                  buildMovementCreatePayload(effectiveShopId, normalizedMov, winnerBranchId),
                  { merge: true }
                )
              );
            } else if (
              typeof canonicalEntry.raw.shopId !== 'string' ||
              !canonicalEntry.raw.shopId.trim()
            ) {
              writeOps.push((b) =>
                b.set(
                  canonicalRef,
                  {
                    shopId: effectiveShopId,
                    branchId: winnerBranchId,
                    updatedAt: normalizedMov.updatedAt || nowIso,
                  },
                  { merge: true }
                )
              );
            }
          } else if (colName === 'settings') {
            const baseSettings = winner.clean as unknown as StoreSettings;
            const normalizedSettings: StoreSettings = {
              ...baseSettings,
              id: 'default',
              shopId: effectiveShopId,
              updatedAt: baseSettings.updatedAt || nowIso,
            };
            if (!canonicalEntry) {
              knownIds.settings.add(canonicalId);
              writeOps.push((b) =>
                b.set(canonicalRef, buildSettingsCreatePayload(effectiveShopId, normalizedSettings), {
                  merge: true,
                })
              );
            } else {
              writeOps.push((b) =>
                b.set(
                  canonicalRef,
                  buildSettingsUpdatePayload(normalizedSettings, effectiveShopId),
                  { merge: true }
                )
              );
            }
          }

          for (const oldDoc of nonCanonicalDocs) {
            knownIds[colName].delete(oldDoc.firestoreId);
            deleteOps.push((b) => b.delete(oldDoc.ref));
            colDeleted++;
          }
        }
      }

      // Commit canonical writes BEFORE deleting old prefixed documents
      for (let i = 0; i < writeOps.length; i += 400) {
        const batch = writeBatch(firestore);
        writeOps.slice(i, i + 400).forEach((apply) => apply(batch));
        await batch.commit();
      }

      for (let i = 0; i < deleteOps.length; i += 400) {
        const chunk = deleteOps.slice(i, i + 400);
        const batch = writeBatch(firestore);
        chunk.forEach((apply) => apply(batch));
        await batch.commit();
        totalCleaned += chunk.length;
      }

      if (colName === 'products') {
        productsTotal = Math.max(groups.size, snap.docs.length - colDeleted);
      }
    } catch (err) {
      reportWriteError(err, OperationType.WRITE, colName, onError);
    }
  }

  return { found: totalFound, cleaned: totalCleaned, productsTotal };
}

export async function migrateMissingShopIdInFirestore(
  mainBranchId = 'branch-1'
): Promise<number> {
  const res = await dedupFirestoreCollections(DEFAULT_SHOP_ID, mainBranchId);
  return res.cleaned;
}

export interface SaleStockChange {
  productId: string;
  nameMm: string;
  nameEn: string;
  prevStock: number;
  nextStock: number;
}

export interface SaleTransactionResult {
  stockChanges: SaleStockChange[];
}

export async function commitSaleTransactionToFirestore(params: {
  shopId: string;
  branchId: string;
  sale: Sale;
  movements: StockMovement[];
  productsSnapshot: Product[];
  settingsSnapshot: StoreSettings;
  onError?: (err: Error) => void;
}): Promise<SaleTransactionResult> {
  if (!db) {
    return { stockChanges: [] };
  }
  const firestore = db;
  const {
    shopId,
    branchId,
    sale,
    movements,
    productsSnapshot,
    settingsSnapshot,
    onError,
  } = params;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;

  const qtyByProductId = new Map<string, number>();
  for (const item of sale.items) {
    qtyByProductId.set(item.productId, (qtyByProductId.get(item.productId) ?? 0) + item.qty);
  }
  const productIds = Array.from(qtyByProductId.keys());
  const nowIso = sale.updatedAt || sale.createdAt || new Date().toISOString();

  try {
    const stockChanges = await runTransaction(firestore, async (transaction) => {
      // All reads must happen before any writes inside a Firestore transaction
      const prodRefs = productIds.map((pid) =>
        doc(firestore, 'products', toFirestoreDocId(effectiveShopId, pid))
      );
      const settingsDocId = toFirestoreDocId(effectiveShopId, settingsSnapshot.id || 'default');
      const settingsRef = doc(firestore, 'settings', settingsDocId);

      const [prodSnaps, settingsSnap] = await Promise.all([
        Promise.all(prodRefs.map((ref) => transaction.get(ref))),
        transaction.get(settingsRef),
      ]);

      const changes: SaleStockChange[] = [];

      // Silently create settings doc if missing; never block the sale
      if (!settingsSnap.exists()) {
        transaction.set(
          settingsRef,
          buildSettingsCreatePayload(effectiveShopId, {
            ...settingsSnapshot,
            id: 'default',
            shopId: effectiveShopId,
            updatedAt: nowIso,
          }),
          { merge: true }
        );
        knownIds.settings.add(settingsDocId);
      }

      for (let i = 0; i < productIds.length; i++) {
        const pid = productIds[i];
        const prodRef = prodRefs[i];
        const prodSnap = prodSnaps[i];
        const soldQty = qtyByProductId.get(pid) ?? 0;
        const cleanProdDocId = toFirestoreDocId(effectiveShopId, pid);
        const saleItem = sale.items.find((it) => it.productId === pid);
        const localProd = productsSnapshot.find((p) => p.id === pid);

        if (prodSnap.exists()) {
          const raw = prodSnap.data() as Record<string, unknown>;
          const rawMap =
            (raw.branchStocks as Record<string, number> | undefined) ?? {
              [branchId]: Number(raw.stock) || 0,
            };
          const prevStock = Math.max(0, Number(rawMap[branchId] ?? raw.stock ?? 0));
          const nextStock = Math.max(0, prevStock - soldQty);
          const nextBranchStocks = { ...rawMap, [branchId]: nextStock };

          const updateData: Record<string, unknown> = {
            stock: nextStock,
            branchStocks: nextBranchStocks,
            updatedAt: nowIso,
            serverUpdatedAt: serverTimestamp(),
          };
          if (raw.shopId !== effectiveShopId) {
            updateData.shopId = effectiveShopId;
          }
          if (typeof raw.branchId !== 'string' || !raw.branchId.trim()) {
            updateData.branchId = branchId;
          }
          transaction.set(prodRef, updateData, { merge: true });
          knownIds.products.add(cleanProdDocId);
          changes.push({
            productId: pid,
            nameMm: String(raw.nameMm ?? saleItem?.nameMm ?? localProd?.nameMm ?? pid),
            nameEn: String(raw.nameEn ?? saleItem?.nameEn ?? localProd?.nameEn ?? pid),
            prevStock,
            nextStock,
          });
        } else if (localProd) {
          const currentMap = localProd.branchStocks ?? { [branchId]: localProd.stock };
          const prevStock = Math.max(0, Number(currentMap[branchId] ?? localProd.stock ?? 0));
          const nextStock = Math.max(0, prevStock - soldQty);
          const nextProd: Product = {
            ...localProd,
            shopId: effectiveShopId,
            branchId: localProd.branchId || branchId,
            stock: nextStock,
            branchStocks: { ...currentMap, [branchId]: nextStock },
            updatedAt: nowIso,
          };
          transaction.set(
            prodRef,
            buildProductCreatePayload(effectiveShopId, nextProd, branchId),
            { merge: true }
          );
          knownIds.products.add(cleanProdDocId);
          changes.push({
            productId: pid,
            nameMm: localProd.nameMm,
            nameEn: localProd.nameEn,
            prevStock,
            nextStock,
          });
        }
      }

      const saleDocId = toFirestoreDocId(effectiveShopId, sale.id);
      const saleRef = doc(firestore, 'sales', saleDocId);
      const normalizedSale: Sale = {
        ...sale,
        shopId: effectiveShopId,
        branchId: sale.branchId || branchId,
        synced: true,
        updatedAt: nowIso,
      };
      transaction.set(saleRef, buildSaleCreatePayload(effectiveShopId, normalizedSale, branchId), {
        merge: true,
      });
      knownIds.sales.add(saleDocId);

      for (const mov of movements) {
        const movDocId = toFirestoreDocId(effectiveShopId, mov.id);
        const movRef = doc(firestore, 'movements', movDocId);
        transaction.set(
          movRef,
          buildMovementCreatePayload(
            effectiveShopId,
            { ...mov, shopId: effectiveShopId, branchId: mov.branchId || branchId, synced: true },
            branchId
          ),
          { merge: true }
        );
        knownIds.movements.add(movDocId);
      }

      return changes;
    });

    return { stockChanges };
  } catch (err) {
    reportWriteError(err, OperationType.WRITE, `sales/${sale.id}`, onError);
    throw err;
  }
}

export interface ReconciledFirestoreResult {
  branches: Branch[];
  products: Product[];
  sales: Sale[];
  movements: StockMovement[];
  settings: StoreSettings | null;
  productsCount: number;
}

export async function reconcileAndSyncFirestore(params: {
  shopId: string;
  branchId: string;
  localSnapshot: FullStoreSnapshot;
  isOffline?: boolean;
  onError?: (err: Error) => void;
}): Promise<ReconciledFirestoreResult> {
  if (!db) {
    throw new Error('Firebase is not configured (missing VITE_FIREBASE_CONFIG).');
  }
  const firestore = db;
  const effectiveShopId = params.shopId || DEFAULT_SHOP_ID;
  const { branchId, localSnapshot, isOffline = false, onError } = params;
  const mainBranchId =
    localSnapshot.branches.find((b) => b.isMain)?.id ??
    localSnapshot.branches[0]?.id ??
    branchId;

  try {
    const [bRes, pRes, sRes, mRes, stRes] = await Promise.all([
      fetchCollectionPreferServer<Branch>(collection(firestore, 'branches'), isOffline),
      fetchCollectionPreferServer<Product>(collection(firestore, 'products'), isOffline),
      fetchCollectionPreferServer<Sale>(collection(firestore, 'sales'), isOffline),
      fetchCollectionPreferServer<StockMovement>(collection(firestore, 'movements'), isOffline),
      fetchCollectionPreferServer<StoreSettings>(collection(firestore, 'settings'), isOffline),
    ]);

    knownIds.branches = new Set(bRes.docs.map((d) => d.id));
    knownIds.products = new Set(pRes.docs.map((d) => d.id));
    knownIds.sales = new Set(sRes.docs.map((d) => d.id));
    knownIds.movements = new Set(mRes.docs.map((d) => d.id));
    knownIds.settings = new Set(stRes.docs.map((d) => d.id));

    const dedupedBranches = dedupeAndTrackDocs(
      'branches',
      bRes.docs.map((d) => ({ firestoreId: d.id, data: d.data }))
    );
    const dedupedProducts = dedupeAndTrackDocs(
      'products',
      pRes.docs.map((d) => ({ firestoreId: d.id, data: d.data }))
    );
    const dedupedSales = dedupeAndTrackDocs(
      'sales',
      sRes.docs.map((d) => ({ firestoreId: d.id, data: d.data }))
    );
    const dedupedMovements = dedupeAndTrackDocs(
      'movements',
      mRes.docs.map((d) => ({ firestoreId: d.id, data: d.data }))
    );
    const dedupedSettings = dedupeAndTrackDocs(
      'settings',
      stRes.docs.map((d) => ({ firestoreId: d.id, data: d.data }))
    );

    const remoteBranchMap = new Map(dedupedBranches.map((d) => [d.id, d]));
    const remoteProdMap = new Map(dedupedProducts.map((d) => [d.id, d]));
    const remoteSaleMap = new Map(dedupedSales.map((d) => [d.id, d]));
    const remoteMovMap = new Map(dedupedMovements.map((d) => [d.id, d]));
    const remoteSettings =
      dedupedSettings.find((s) => s.shopId === effectiveShopId) ?? dedupedSettings[0] ?? null;

    const headerBatch = writeBatch(firestore);
    let headerOps = 0;
    const mergedBranches = new Map<string, Branch>(remoteBranchMap);

    for (const branch of localSnapshot.branches) {
      const normalizedBranch: Branch = {
        ...branch,
        shopId: effectiveShopId,
        updatedAt: branch.updatedAt || branch.createdAt || new Date().toISOString(),
      };
      const docId = resolveFirestoreDocId('branches', effectiveShopId, normalizedBranch.id);
      const ref = doc(firestore, 'branches', docId);
      const remote = remoteBranchMap.get(normalizedBranch.id);

      if (!remote) {
        if (bRes.docs.length === 0 || !normalizedBranch.isMain) {
          headerBatch.set(ref, buildBranchCreatePayload(effectiveShopId, normalizedBranch), {
            merge: true,
          });
          knownIds.branches.add(docId);
          mergedBranches.set(normalizedBranch.id, normalizedBranch);
          headerOps++;
        }
      } else if ((normalizedBranch.updatedAt ?? '') > (remote.updatedAt ?? '')) {
        headerBatch.set(ref, buildBranchUpdatePayload(normalizedBranch, effectiveShopId), {
          merge: true,
        });
        mergedBranches.set(normalizedBranch.id, normalizedBranch);
        headerOps++;
      }
    }

    const settingsEntityId = localSnapshot.settings.id || 'default';
    const settingsDocId = resolveFirestoreDocId('settings', effectiveShopId, settingsEntityId);
    const settingsRef = doc(firestore, 'settings', settingsDocId);
    const syncedAtIso = new Date().toISOString();
    const baseSettings: StoreSettings = {
      ...(remoteSettings ?? localSnapshot.settings),
      ...localSnapshot.settings,
      ...(remoteSettings?.adminPinHash && !localSnapshot.settings.adminPinHash
        ? {
            pinEnabled: remoteSettings.pinEnabled,
            pinSalt: remoteSettings.pinSalt,
            adminPinHash: remoteSettings.adminPinHash,
            userPinHash: remoteSettings.userPinHash,
            userLimits: remoteSettings.userLimits,
          }
        : {}),
      shopId: effectiveShopId,
      lastSyncedAt: syncedAtIso,
      updatedAt: syncedAtIso,
    };

    if (!remoteSettings || !knownIds.settings.has(settingsDocId)) {
      headerBatch.set(settingsRef, buildSettingsCreatePayload(effectiveShopId, baseSettings), {
        merge: true,
      });
      knownIds.settings.add(settingsDocId);
      headerOps++;
    } else if ((localSnapshot.settings.updatedAt ?? '') >= (remoteSettings.updatedAt ?? '')) {
      headerBatch.set(settingsRef, buildSettingsUpdatePayload(baseSettings, effectiveShopId), {
        merge: true,
      });
      headerOps++;
    }

    if (headerOps > 0) {
      await headerBatch.commit();
    }

    const ops: Array<(b: ReturnType<typeof writeBatch>) => void> = [];
    const mergedProducts = new Map<string, Product>(remoteProdMap);
    const cloudHasProducts = pRes.docs.length > 0;

    for (const product of localSnapshot.products) {
      const prodBranchId = product.branchId || mainBranchId;
      const normalizedProd: Product = {
        ...product,
        shopId: effectiveShopId,
        branchId: prodBranchId,
        updatedAt: product.updatedAt || new Date().toISOString(),
      };
      const docId = resolveFirestoreDocId('products', effectiveShopId, normalizedProd.id);
      const ref = doc(firestore, 'products', docId);
      const remote = remoteProdMap.get(normalizedProd.id);

      if (!remote) {
        // Avoid resurrecting default sample rows if another device already cleared/customized this shop in Firestore
        const isUneditedSeed = SEED_PRODUCT_ID_SET.has(normalizedProd.id);
        if (!cloudHasProducts || !isUneditedSeed) {
          knownIds.products.add(docId);
          ops.push((b) =>
            b.set(ref, buildProductCreatePayload(effectiveShopId, normalizedProd, prodBranchId), {
              merge: true,
            })
          );
          mergedProducts.set(normalizedProd.id, normalizedProd);
        }
      } else if ((normalizedProd.updatedAt ?? '') > (remote.updatedAt ?? '')) {
        ops.push((b) =>
          b.set(ref, buildProductUpdatePayload(normalizedProd, effectiveShopId, prodBranchId), {
            merge: true,
          })
        );
        mergedProducts.set(normalizedProd.id, normalizedProd);
      }
    }

    const mergedSales = new Map<string, Sale>(remoteSaleMap);
    const cloudHasSales = sRes.docs.length > 0;
    for (const sale of localSnapshot.sales) {
      const saleBranchId = sale.branchId || mainBranchId;
      const normalizedSale: Sale = {
        ...sale,
        shopId: effectiveShopId,
        branchId: saleBranchId,
        synced: true,
        updatedAt: sale.updatedAt || sale.createdAt || new Date().toISOString(),
      };
      const docId = resolveFirestoreDocId('sales', effectiveShopId, normalizedSale.id);
      const ref = doc(firestore, 'sales', docId);
      const remote = remoteSaleMap.get(normalizedSale.id);

      if (!remote) {
        if (!cloudHasSales || !SEED_SALE_ID_SET.has(normalizedSale.id) || !sale.synced) {
          knownIds.sales.add(docId);
          ops.push((b) =>
            b.set(ref, buildSaleCreatePayload(effectiveShopId, normalizedSale, saleBranchId), {
              merge: true,
            })
          );
          mergedSales.set(normalizedSale.id, normalizedSale);
        }
      } else if (
        remote.status !== 'voided' &&
        (normalizedSale.updatedAt ?? '') > (remote.updatedAt ?? remote.createdAt ?? '')
      ) {
        ops.push((b) =>
          b.set(ref, buildSaleUpdatePayload(normalizedSale, effectiveShopId), { merge: true })
        );
        mergedSales.set(normalizedSale.id, normalizedSale);
      }
    }

    const mergedMovements = new Map<string, StockMovement>(remoteMovMap);
    const cloudHasMovements = mRes.docs.length > 0;
    for (const mov of localSnapshot.movements) {
      const movBranchId = mov.branchId || mainBranchId;
      const docId = resolveFirestoreDocId('movements', effectiveShopId, mov.id);
      const normalizedMov: StockMovement = {
        ...mov,
        shopId: effectiveShopId,
        branchId: movBranchId,
        synced: true,
        updatedAt: mov.updatedAt || mov.createdAt || new Date().toISOString(),
      };
      if (!remoteMovMap.has(mov.id)) {
        if (!cloudHasMovements || !SEED_MOVEMENT_ID_SET.has(mov.id) || !mov.synced) {
          knownIds.movements.add(docId);
          const ref = doc(firestore, 'movements', docId);
          ops.push((b) =>
            b.set(ref, buildMovementCreatePayload(effectiveShopId, normalizedMov, movBranchId))
          );
          mergedMovements.set(mov.id, normalizedMov);
        }
      }
    }

    for (let i = 0; i < ops.length; i += 400) {
      const chunk = ops.slice(i, i + 400);
      const b = writeBatch(firestore);
      chunk.forEach((apply) => apply(b));
      await b.commit();
    }

    const finalBranches = Array.from(mergedBranches.values()).sort((a, b) =>
      a.isMain === b.isMain ? a.code.localeCompare(b.code) : a.isMain ? -1 : 1
    );
    const finalProducts = Array.from(mergedProducts.values()).sort((a, b) =>
      a.nameEn.localeCompare(b.nameEn)
    );
    const finalSales = Array.from(mergedSales.values()).sort((a, b) =>
      (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
    );
    const finalMovements = Array.from(mergedMovements.values()).sort((a, b) =>
      (b.createdAt ?? '').localeCompare(a.createdAt ?? '')
    );

    return {
      branches: finalBranches,
      products: finalProducts,
      sales: finalSales,
      movements: finalMovements,
      settings: remoteSettings ?? baseSettings,
      productsCount: pRes.docs.length,
    };
  } catch (err) {
    reportWriteError(err, OperationType.WRITE, 'reconcile', onError);
    throw err;
  }
}

export function pushSnapshotToFirestore(
  shopId: string,
  branchId: string,
  snapshot: FullStoreSnapshot,
  onError?: (err: Error) => void
): void {
  if (!db) return;
  void pushSnapshotToFirestoreAsync(shopId, branchId, snapshot, false, onError).catch(() => {});
}

export function syncBranchToFirestore(
  shopId: string,
  branch: Branch,
  onError?: (err: Error) => void
) {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const docId = resolveFirestoreDocId('branches', effectiveShopId, branch.id);
  const ref = doc(db, 'branches', docId);
  void upsertDocResilient({
    ref,
    knownSet: knownIds.branches,
    docId,
    createPayload: buildBranchCreatePayload(effectiveShopId, branch),
    updatePayload: buildBranchUpdatePayload(branch, effectiveShopId),
    path: `branches/${docId}`,
    onError,
  });
}

export function deleteBranchFromFirestore(
  shopId: string,
  branchId: string,
  onError?: (err: Error) => void
) {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const docId = resolveFirestoreDocId('branches', effectiveShopId, branchId);
  knownIds.branches.delete(docId);
  void deleteDoc(doc(db, 'branches', docId)).catch((err) =>
    reportWriteError(err, OperationType.DELETE, `branches/${docId}`, onError)
  );
}

export function syncProductToFirestore(
  shopId: string,
  product: Product,
  onError?: (err: Error) => void
) {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const docId = resolveFirestoreDocId('products', effectiveShopId, product.id);
  const ref = doc(db, 'products', docId);
  const fallbackBranchId = product.branchId || 'branch-1';
  void upsertDocResilient({
    ref,
    knownSet: knownIds.products,
    docId,
    createPayload: buildProductCreatePayload(effectiveShopId, product, fallbackBranchId),
    updatePayload: buildProductUpdatePayload(product, effectiveShopId, fallbackBranchId),
    path: `products/${docId}`,
    onError,
  });
}

export function deleteProductFromFirestore(
  shopId: string,
  productId: string,
  onError?: (err: Error) => void
) {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const docId = resolveFirestoreDocId('products', effectiveShopId, productId);
  knownIds.products.delete(docId);
  void deleteDoc(doc(db, 'products', docId)).catch((err) =>
    reportWriteError(err, OperationType.DELETE, `products/${docId}`, onError)
  );
}

export function syncSaleToFirestore(
  shopId: string,
  sale: Sale,
  onError?: (err: Error) => void
) {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const docId = resolveFirestoreDocId('sales', effectiveShopId, sale.id);
  const ref = doc(db, 'sales', docId);
  const normalizedSale: Sale = {
    ...sale,
    shopId: effectiveShopId,
    branchId: sale.branchId || 'branch-1',
    synced: true,
    updatedAt: sale.updatedAt || sale.createdAt || new Date().toISOString(),
  };
  void upsertDocResilient({
    ref,
    knownSet: knownIds.sales,
    docId,
    createPayload: buildSaleCreatePayload(
      effectiveShopId,
      normalizedSale,
      normalizedSale.branchId || 'branch-1'
    ),
    updatePayload: buildSaleUpdatePayload(normalizedSale, effectiveShopId),
    path: `sales/${docId}`,
    onError,
  });
}

export function syncMovementToFirestore(
  shopId: string,
  movement: StockMovement,
  onError?: (err: Error) => void
) {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const docId = resolveFirestoreDocId('movements', effectiveShopId, movement.id);
  if (knownIds.movements.has(docId)) return;
  knownIds.movements.add(docId);
  const ref = doc(db, 'movements', docId);
  void setDoc(
    ref,
    buildMovementCreatePayload(
      effectiveShopId,
      { ...movement, synced: true },
      movement.branchId || 'branch-1'
    )
  ).catch((err) => reportWriteError(err, OperationType.CREATE, `movements/${docId}`, onError));
}

export function syncSettingsToFirestore(
  shopId: string,
  settings: StoreSettings,
  onError?: (err: Error) => void
) {
  if (!db) return;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const settingsEntityId = settings.id || 'default';
  const docId = resolveFirestoreDocId('settings', effectiveShopId, settingsEntityId);
  const ref = doc(db, 'settings', docId);
  void upsertDocResilient({
    ref,
    knownSet: knownIds.settings,
    docId,
    createPayload: buildSettingsCreatePayload(effectiveShopId, settings),
    updatePayload: buildSettingsUpdatePayload(settings, effectiveShopId),
    path: `settings/${docId}`,
    onError,
  });
}

export function deleteIdsFromFirestore(
  shopId: string,
  targets: {
    productIds?: string[];
    saleIds?: string[];
    movementIds?: string[];
  },
  onError?: (err: Error) => void
) {
  if (!db) return;
  const firestore = db;
  const effectiveShopId = shopId || DEFAULT_SHOP_ID;
  const run = async () => {
    const deleteRefs: Array<ReturnType<typeof doc>> = [];
    for (const id of targets.productIds ?? []) {
      const docId = resolveFirestoreDocId('products', effectiveShopId, id);
      knownIds.products.delete(docId);
      deleteRefs.push(doc(firestore, 'products', docId));
    }
    for (const id of targets.saleIds ?? []) {
      const docId = resolveFirestoreDocId('sales', effectiveShopId, id);
      knownIds.sales.delete(docId);
      deleteRefs.push(doc(firestore, 'sales', docId));
    }
    for (const id of targets.movementIds ?? []) {
      const docId = resolveFirestoreDocId('movements', effectiveShopId, id);
      knownIds.movements.delete(docId);
      deleteRefs.push(doc(firestore, 'movements', docId));
    }
    for (let i = 0; i < deleteRefs.length; i += 400) {
      const batch = writeBatch(firestore);
      deleteRefs.slice(i, i + 400).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
  };
  void run().catch((err) => reportWriteError(err, OperationType.DELETE, 'batch', onError));
}
