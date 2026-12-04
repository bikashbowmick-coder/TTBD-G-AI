# TTBD-G AI — Firestore Security Specification

## 1. Data Invariants
1. **Admin-Only Ownership**: Only verified, authenticated admin users (`request.auth.token.email_verified == true` and either bootstrapped admin email `bikashbowmick5@gmail.com` or existing `/admins/{uid}` document) can access TTBD-G AI operational collections (`/sheets`, `/schedules`, `/agents`, `/logs`, `/reports`, `/oauthMetadata`, `/notifications`).
2. **Self-Assigned Admin Prevention**: A user cannot create or modify `/admins/{uid}` to grant themselves `role: 'admin'` unless their verified email matches the bootstrapped admin email.
3. **Zero Gmail Account / Password / Token Storage**: Firestore collections strictly exclude raw `Email Password`, Gmail account row data, and raw OAuth access/refresh tokens; schema validation enforces exact allowed keys via `hasAll` and `hasOnly`.
4. **Immutable Ownership & Timestamps**: `ownerId` (or `uid`) and `createdAt` cannot be modified after creation (`incoming().ownerId == existing().ownerId`, `incoming().createdAt == existing().createdAt`), and `createdAt`/`updatedAt` must equal `request.time`.
5. **Relational Integrity**: Every `/schedules/{scheduleId}` document must reference an existing `/sheets/{sheetDocId}` owned by the same `ownerId` (`exists` + `get` check on create).
6. **Query Enforcement**: Every `allow list` rule evaluates `resource.data.ownerId == request.auth.uid` (no blanket `isSignedIn()` list access and no `get()` calls inside `allow list`).

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated read on `/sheets/s1`**: `request.auth == null` -> Denied by Master Gate.
2. **Unverified email write to `/users/{uid}`**: `request.auth.token.email_verified == false` -> Denied by `isVerifiedUser()`.
3. **Self-assigned admin escalation on `/admins/{attackerUid}`**: Non-admin email attempts `create` with `role: "admin"` -> Denied by `isBootstrappedAdmin()`.
4. **Shadow field injection on `/sheets/s1`**: Valid admin adds extra field `rawPassword: "secret"` -> Denied by `keys().hasOnly(...)`.
5. **Identity spoofing on `/sheets/s1`**: User sets `ownerId` to another UID -> Denied by `incoming().ownerId == request.auth.uid`.
6. **ID poisoning on `/sheets/{1500_char_id}`**: Document ID exceeds 128 chars or contains invalid characters -> Denied by `isValidId()`.
7. **Timestamp forgery on `/logs/l1`**: Client supplies past/future `createdAt != request.time` -> Denied by `incoming().createdAt == request.time`.
8. **Cross-user PII read on `/users/{otherUid}`**: User reads another user's `/users/{otherUid}` -> Denied by `isOwner(uid)`.
9. **Blanket list scraping on `/logs`**: User queries `/logs` without `where('ownerId', '==', uid)` -> Denied by `allow list: if isAdmin() && resource.data.ownerId == request.auth.uid`.
10. **Orphaned schedule creation on `/schedules/sch1`**: Referencing non-existent `sheetDocId` -> Denied by `exists(/databases/$(database)/documents/sheets/$(incoming().sheetDocId))`.
11. **Immutable field mutation on `/sheets/s1`**: Updating `ownerId` or `createdAt` -> Denied by immutability gate.
12. **Terminal report tampering on `/reports/r1`**: Non-owner or invalid `exportFormat` value `"exe"` -> Denied by enum check and ownership gate.
