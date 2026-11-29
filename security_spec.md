# Security Specification — Mingalar Mart POS Firestore Rules

## 1. Data Invariants
1. **Shared Shop Sync (`shopId == "mingalar-mart-pos-main"`) & Legacy Migration**: Every document written to `branches`, `products`, `sales`, `movements`, and `settings` MUST carry `shopId == "mingalar-mart-pos-main"` and `branchId`. Reads (`get`/`list`) require authenticated shop access (`isSignedIn()`) with NO `ownerId` or `shopId` query filter so legacy documents missing `shopId` are visible and auto-migrated on startup; `ownerId` is purely informational.
2. **Authentication Requirement**: Anonymous Auth (`request.auth != null`) is required for all read/write access; unauthenticated requests are denied.
3. **Terminal State Locking on Sales**: Once a `Sale` reaches `status == 'voided'`, non-admin clients cannot modify it further. Partial reversals may only update `status`, `reversedItems`, `reversalReason`, `reversedAt`, `synced`, `updatedAt`, and `serverUpdatedAt`.
4. **Immutable Audit Ledger (`movements`)**: Stock movements cannot be modified after creation except one-time startup migration backfilling missing `shopId`/`branchId`.
5. **Temporal Integrity**: `serverCreatedAt` must equal `request.time` on create and remain immutable on update when present; `serverUpdatedAt` must equal `request.time` on create and update.
6. **PIN Access Control Integrity (`settings`)**: Optional PIN fields on `settings` (`pinEnabled`, `pinSalt`, `adminPinHash`, `userPinHash`, `userLimits`) store only salted PBKDF2-SHA256 hex digests (never plaintext PINs) and a bounded map of 8 boolean function-limit flags (`<= 12` keys).

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)
1. **Unauthenticated Read/List on `/products`**: `{ auth: null, op: "list", path: "/products" }` -> Denied.
2. **Unverified Email Spoofing**: `{ auth: { uid: "u1", token: { email: "aungpaingphyo.com.mm@gmail.com", email_verified: false } }, op: "create", path: "/admins/u1" }` -> Denied.
3. **Unauthenticated List Scraping**: `{ auth: null, op: "list", path: "/branches" }` -> Denied by `isSignedIn()`.
4. **Foreign `shopId` Spoofing on Product Create**: `{ auth: { uid: "u1" }, op: "create", path: "/products/p1", data: { shopId: "other-shop", ... } }` -> Denied by `isShopAccess(incoming())`.
5. **Shadow / Ghost Field Injection on Branch Create**: `{ auth: { uid: "u1" }, op: "create", path: "/branches/b1", data: { ...validBranch, isAdminApproved: true } }` -> Denied by `keys().hasOnly(...)`.
6. **ID Poisoning (1.5KB Document ID)**: `{ auth: { uid: "u1" }, op: "create", path: "/products/" + "a".repeat(1500) }` -> Denied by `isValidId()`.
7. **Unbounded Line Items Array Attack on Sale**: `{ auth: { uid: "u1" }, op: "create", path: "/sales/s1", data: { ...validSale, items: Array(250).fill(validItem) } }` -> Denied by `data.items.size() <= 100`.
8. **Invalid Enum Category on Product**: `{ auth: { uid: "u1" }, op: "create", path: "/products/p1", data: { ...validProduct, category: "weapons" } }` -> Denied.
9. **Terminal Voided Sale Resurrection**: `{ auth: { uid: "u1" }, op: "update", path: "/sales/voided-sale", data: { status: "completed" } }` -> Denied by terminal state lock.
10. **Immutable `shopId` / `serverCreatedAt` Tampering on Update**: `{ auth: { uid: "u1" }, op: "update", path: "/products/p1", data: { shopId: "other", serverUpdatedAt: request.time } }` -> Denied by `affectedKeys().hasOnly(...)` & immutability check.
11. **Missing Required Fields on Create**: `{ auth: { uid: "u1" }, op: "create", path: "/sales/s1", data: { id: "s1", shopId: "mingalar-mart-pos-main" } }` -> Denied by `data.keys().hasAll(...)`.
12. **Client-Forged Server Timestamp**: `{ auth: { uid: "u1" }, op: "create", path: "/products/p1", data: { ...validProduct, serverCreatedAt: "2020-01-01T00:00:00Z" } }` -> Denied by `incoming().serverCreatedAt == request.time`.
13. **Oversized `userLimits` Map or Plaintext PIN Injection on Settings**: `{ auth: { uid: "u1" }, op: "update", path: "/settings/default", data: { adminPin: "1234", userLimits: { ...20 keys } } }` -> Denied by `hasOnly(...)` and `userLimits.size() <= 12`.
