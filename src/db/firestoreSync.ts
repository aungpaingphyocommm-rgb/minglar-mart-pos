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
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { SEED_MOVEMENTS, SEED_PRODUCTS, SEED_SALES } from '../data/seedData';
import { DEFAULT_SHOP_ID, OperationType, auth, db, handleFirestoreError } from '../firebase';
import { Branch, Product, Sale, StockMovement, StoreSettings } from '../types/pos';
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

const docIdMap: Record<SyncCollectionName, Map<string, string>> = {
  branches: new Map<string, string>(),
  products: new Map<string, string>(),
  sales: new Map<string, string>(),
  movements: new Map<string, string>(),
  settings: new Map<string, string>(),
};

export function resetKnownFirestoreIds() {
  knownIds.branches.clear();
  knownIds.products.clear();
  knownIds.sales.clear();
  knownIds.movements.clear();
  knownIds.settings.clear();
  docIdMap.branches.clear();
  docIdMap.products.clear();
  docIdMap.sales.clear();
  docIdMap.movements.clear();
  docIdMap.settings.clear();
}

export function toFirestoreDocId(shopId: string, entityId: string): string {
  const cleanShop = (shopId || DEFAULT_SHOP_ID).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const cleanEntity = entityId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 78);
  return `${cleanShop}_${cleanEntity}`;
}

function resolveFirestoreDocId(
  col: SyncCollectionName,
  shopId: string,
  entityId: string
): string {
  return docIdMap[col].get(entityId) ?? toFirestoreDocId(shopId || DEFAULT_SHOP_ID, entityId);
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

function dedupeAndTrackDocs<T extends { id: string; shopId?: string; updatedAt?: string }>(
  col: SyncCollectionName,
  rawDocs: Array<{ firestoreId: string; data: T }>
): T[] {
  const bestById = new Map<string, { firestoreId: string; data: T }>();
  for (const entry of rawDocs) {
    const entityId = entry.data.id || entry.firestoreId;
    const current = bestById.get(entityId);
    if (!current) {
      bestById.set(entityId, entry);
      continue;
    }
    const currTs = current.data.updatedAt ?? '';
    const nextTs = entry.data.updatedAt ?? '';
    const currMatchesShop = current.data.shopId === DEFAULT_SHOP_ID;
    const nextMatchesShop = entry.data.shopId === DEFAULT_SHOP_ID;
    if (
      nextTs > currTs ||
      (nextTs === currTs && nextMatchesShop && !currMatchesShop)
    ) {
      bestById.set(entityId, entry);
    }
  }
  const result: T[] = [];
  for (const [entityId, chosen] of bestById.entries()) {
    docIdMap[col].set(entityId, chosen.firestoreId);
    result.push(chosen.data);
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
  onSettings: (settings: StoreSettings | null) => void;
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
        onSettings(null);
      } else {
        cloudHasData = true;
        const rawList = snap.docs.map((d) => ({
          firestoreId: d.id,
          data: cleanFirestoreDoc<StoreSettings>(d.data({ serverTimestamps: 'estimate' }), d.id),
        }));
        const list = dedupeAndTrackDocs('settings', rawList);
        const preferred =
          list.find((s) => s.shopId === effectiveShopId) ?? list[0];
        onSettings(preferred ?? null);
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
        headerBatch.update(ref, buildBranchUpdatePayload(branch, effectiveShopId));
      } else {
        docIdMap.branches.set(branch.id, docId);
        headerBatch.set(ref, buildBranchCreatePayload(effectiveShopId, branch));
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
      headerBatch.update(settingsRef, buildSettingsUpdatePayload(syncedSettings, effectiveShopId));
    } else {
      docIdMap.settings.set(settingsEntityId, settingsDocId);
      headerBatch.set(settingsRef, buildSettingsCreatePayload(effectiveShopId, syncedSettings));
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
          b.update(ref, buildProductUpdatePayload(normalizedProd, effectiveShopId, prodBranchId))
        );
      } else {
        docIdMap.products.set(normalizedProd.id, docId);
        knownIds.products.add(docId);
        ops.push((b) =>
          b.set(ref, buildProductCreatePayload(effectiveShopId, normalizedProd, prodBranchId))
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
        docIdMap.sales.set(normalizedSale.id, docId);
        knownIds.sales.add(docId);
        ops.push((b) =>
          b.set(ref, buildSaleCreatePayload(effectiveShopId, normalizedSale, saleBranchId))
        );
      } else if (normalizedSale.status !== 'voided') {
        ops.push((b) =>
          b.update(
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
            })
          )
        );
      }
    }

    for (const mov of snapshot.movements) {
      const movBranchId = mov.branchId || mainBranchId;
      const docId = resolveFirestoreDocId('movements', effectiveShopId, mov.id);
      if (!knownIds.movements.has(docId)) {
        docIdMap.movements.set(mov.id, docId);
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
  if (knownSet.has(docId)) {
    try {
      await updateDoc(ref, updatePayload);
      return;
    } catch (err) {
      if (isNotFoundFirestoreError(err)) {
        knownSet.delete(docId);
        try {
          await setDoc(ref, createPayload);
          knownSet.add(docId);
          return;
        } catch (retryErr) {
          reportWriteError(retryErr, OperationType.CREATE, path, onError);
          return;
        }
      }
      reportWriteError(err, OperationType.UPDATE, path, onError);
      return;
    }
  }

  try {
    await setDoc(ref, createPayload);
    knownSet.add(docId);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      try {
        const existingSnap = await getDoc(ref);
        if (existingSnap.exists()) {
          knownSet.add(docId);
          await updateDoc(ref, updatePayload);
          return;
        }
      } catch (retryErr) {
        reportWriteError(retryErr, OperationType.UPDATE, path, onError);
        return;
      }
    }
    reportWriteError(err, OperationType.CREATE, path, onError);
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

export async function migrateMissingShopIdInFirestore(
  mainBranchId = 'branch-1'
): Promise<number> {
  if (!db) return 0;
  const firestore = db;
  const collectionsToMigrate: SyncCollectionName[] = [
    'branches',
    'products',
    'sales',
    'movements',
    'settings',
  ];
  let migratedCount = 0;

  for (const colName of collectionsToMigrate) {
    try {
      const snap = await getDocsFromServer(collection(firestore, colName)).catch(() =>
        getDocs(collection(firestore, colName))
      );
      const pendingUpdates: Array<(b: ReturnType<typeof writeBatch>) => void> = [];

      for (const d of snap.docs) {
        const raw = d.data() as Record<string, unknown>;
        const currentShopId = typeof raw.shopId === 'string' ? raw.shopId.trim() : '';
        if (!currentShopId) {
          const patch: Record<string, unknown> = {
            shopId: DEFAULT_SHOP_ID,
          };
          if (
            (colName === 'products' || colName === 'sales' || colName === 'movements') &&
            (typeof raw.branchId !== 'string' || !raw.branchId.trim())
          ) {
            patch.branchId = mainBranchId;
          }
          if (colName !== 'movements') {
            patch.updatedAt =
              typeof raw.updatedAt === 'string' && raw.updatedAt
                ? raw.updatedAt
                : new Date().toISOString();
            patch.serverUpdatedAt = serverTimestamp();
          }
          pendingUpdates.push((b) => b.update(d.ref, patch));
        }
      }

      for (let i = 0; i < pendingUpdates.length; i += 400) {
        const batch = writeBatch(firestore);
        pendingUpdates.slice(i, i + 400).forEach((apply) => apply(batch));
        await batch.commit();
        migratedCount += Math.min(400, pendingUpdates.length - i);
      }
    } catch (err) {
      console.warn(`Startup shopId migration warning on ${colName}:`, err);
    }
  }

  return migratedCount;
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
          docIdMap.branches.set(normalizedBranch.id, docId);
          headerBatch.set(ref, buildBranchCreatePayload(effectiveShopId, normalizedBranch));
          knownIds.branches.add(docId);
          mergedBranches.set(normalizedBranch.id, normalizedBranch);
          headerOps++;
        }
      } else if ((normalizedBranch.updatedAt ?? '') > (remote.updatedAt ?? '')) {
        headerBatch.update(ref, buildBranchUpdatePayload(normalizedBranch, effectiveShopId));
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
      shopId: effectiveShopId,
      lastSyncedAt: syncedAtIso,
      updatedAt: syncedAtIso,
    };

    if (!remoteSettings) {
      docIdMap.settings.set(settingsEntityId, settingsDocId);
      headerBatch.set(settingsRef, buildSettingsCreatePayload(effectiveShopId, baseSettings));
      knownIds.settings.add(settingsDocId);
      headerOps++;
    } else if ((localSnapshot.settings.updatedAt ?? '') >= (remoteSettings.updatedAt ?? '')) {
      headerBatch.update(settingsRef, buildSettingsUpdatePayload(baseSettings, effectiveShopId));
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
          docIdMap.products.set(normalizedProd.id, docId);
          knownIds.products.add(docId);
          ops.push((b) =>
            b.set(ref, buildProductCreatePayload(effectiveShopId, normalizedProd, prodBranchId))
          );
          mergedProducts.set(normalizedProd.id, normalizedProd);
        }
      } else if ((normalizedProd.updatedAt ?? '') > (remote.updatedAt ?? '')) {
        ops.push((b) =>
          b.update(ref, buildProductUpdatePayload(normalizedProd, effectiveShopId, prodBranchId))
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
          docIdMap.sales.set(normalizedSale.id, docId);
          knownIds.sales.add(docId);
          ops.push((b) =>
            b.set(ref, buildSaleCreatePayload(effectiveShopId, normalizedSale, saleBranchId))
          );
          mergedSales.set(normalizedSale.id, normalizedSale);
        }
      } else if (
        remote.status !== 'voided' &&
        (normalizedSale.updatedAt ?? '') > (remote.updatedAt ?? remote.createdAt ?? '')
      ) {
        ops.push((b) => b.update(ref, buildSaleUpdatePayload(normalizedSale, effectiveShopId)));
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
          docIdMap.movements.set(mov.id, docId);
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
  docIdMap.branches.set(branch.id, docId);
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
  docIdMap.branches.delete(branchId);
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
  docIdMap.products.set(product.id, docId);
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
  docIdMap.products.delete(productId);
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
  docIdMap.sales.set(sale.id, docId);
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
  docIdMap.movements.set(movement.id, docId);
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
  docIdMap.settings.set(settingsEntityId, docId);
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
      docIdMap.products.delete(id);
      deleteRefs.push(doc(firestore, 'products', docId));
    }
    for (const id of targets.saleIds ?? []) {
      const docId = resolveFirestoreDocId('sales', effectiveShopId, id);
      knownIds.sales.delete(docId);
      docIdMap.sales.delete(id);
      deleteRefs.push(doc(firestore, 'sales', docId));
    }
    for (const id of targets.movementIds ?? []) {
      const docId = resolveFirestoreDocId('movements', effectiveShopId, id);
      knownIds.movements.delete(docId);
      docIdMap.movements.delete(id);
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
