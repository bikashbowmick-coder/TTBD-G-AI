import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import type {
  AdminRecordDoc,
  AgentDoc,
  InternalNotificationDoc,
  OAuthMetadataDoc,
  ProcessingReportDoc,
  ScheduleDoc,
  SheetConfigDoc,
  SystemLogDoc,
  UserProfileDoc,
} from '../types/ttbd';

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeId(raw: string, fallbackPrefix = 'item'): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  if (ID_PATTERN.test(cleaned)) return cleaned;
  return `${fallbackPrefix}_${Date.now()}`;
}

function clampStr(val: string, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

export const BOOTSTRAPPED_ADMIN_EMAIL = 'bikashbowmick5@gmail.com';

export async function ensureUserAndAdmin(
  uid: string,
  email: string,
  displayName: string
): Promise<{ profile: UserProfileDoc; admin: AdminRecordDoc | null }> {
  const userPath = `users/${uid}`;
  let profile: UserProfileDoc;

  try {
    const userRef = doc(db, 'users', uid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      const payload = {
        uid,
        email: clampStr(email, 254),
        displayName: clampStr(displayName || email.split('@')[0] || 'Admin', 120),
        language: 'en' as const,
        theme: 'system' as const,
        inactivityMinutes: 30,
        emailSummaryEnabled: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(userRef, payload);
      profile = payload;
    } else {
      profile = snap.data() as UserProfileDoc;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }

  let admin: AdminRecordDoc | null = null;
  const adminPath = `admins/${uid}`;
  try {
    const adminRef = doc(db, 'admins', uid);
    const adminSnap = await getDoc(adminRef);
    if (adminSnap.exists()) {
      admin = adminSnap.data() as AdminRecordDoc;
    } else if (email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()) {
      const adminPayload = {
        uid,
        email: clampStr(email, 254),
        role: 'admin' as const,
        totpEnabled: false,
        recoveryCodesRemaining: 5,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(adminRef, adminPayload);
      admin = adminPayload;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, adminPath);
  }

  return { profile, admin };
}

export async function updateUserPreferences(
  uid: string,
  updates: Partial<Pick<UserProfileDoc, 'displayName' | 'language' | 'theme' | 'inactivityMinutes' | 'emailSummaryEnabled'>>
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateAdminTotpState(
  uid: string,
  totpEnabled: boolean,
  recoveryCodesRemaining: number,
  totpVerifiedAt?: string
): Promise<void> {
  const path = `admins/${uid}`;
  try {
    await updateDoc(doc(db, 'admins', uid), {
      totpEnabled,
      recoveryCodesRemaining,
      ...(totpVerifiedAt ? { totpVerifiedAt: clampStr(totpVerifiedAt, 64) } : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function upsertSheetConfig(
  ownerId: string,
  data: Omit<SheetConfigDoc, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  existingId?: string
): Promise<string> {
  const docId = existingId ? sanitizeId(existingId, 'sheet') : sanitizeId(`sheet_${data.spreadsheetId}`, 'sheet');
  const path = `sheets/${docId}`;
  try {
    const ref = doc(db, 'sheets', docId);
    const snap = await getDoc(ref);
    const basePayload = {
      ownerId,
      spreadsheetId: sanitizeId(data.spreadsheetId, 'sheetid'),
      sheetTitle: clampStr(data.sheetTitle, 160) || 'Untitled Sheet',
      tabName: clampStr(data.tabName, 100) || 'Sheet1',
      headerValidated: Boolean(data.headerValidated),
      approved: Boolean(data.approved),
      status: data.status,
      checkIntervalMinutes: Math.max(1, Math.min(10080, Math.round(data.checkIntervalMinutes))),
      totalRows: Math.max(0, Math.round(data.totalRows)),
      availableCount: Math.max(0, Math.round(data.availableCount)),
      failedCount: Math.max(0, Math.round(data.failedCount)),
      pendingCount: Math.max(0, Math.round(data.pendingCount)),
      verificationCount: Math.max(0, Math.round(data.verificationCount)),
      skippedCount: Math.max(0, Math.round(data.skippedCount)),
      ...(data.lastProcessedAt ? { lastProcessedAt: clampStr(data.lastProcessedAt, 64) } : {}),
      updatedAt: serverTimestamp(),
    };

    if (!snap.exists()) {
      await setDoc(ref, { ...basePayload, createdAt: serverTimestamp() });
    } else {
      await updateDoc(ref, {
        sheetTitle: basePayload.sheetTitle,
        tabName: basePayload.tabName,
        headerValidated: basePayload.headerValidated,
        approved: basePayload.approved,
        status: basePayload.status,
        checkIntervalMinutes: basePayload.checkIntervalMinutes,
        totalRows: basePayload.totalRows,
        availableCount: basePayload.availableCount,
        failedCount: basePayload.failedCount,
        pendingCount: basePayload.pendingCount,
        verificationCount: basePayload.verificationCount,
        skippedCount: basePayload.skippedCount,
        ...(basePayload.lastProcessedAt ? { lastProcessedAt: basePayload.lastProcessedAt } : {}),
        updatedAt: serverTimestamp(),
      });
    }
    return docId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeSheetConfig(docId: string): Promise<void> {
  const path = `sheets/${docId}`;
  try {
    await deleteDoc(doc(db, 'sheets', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function saveSchedule(
  ownerId: string,
  schedule: Omit<ScheduleDoc, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  existingId?: string
): Promise<string> {
  const docId = existingId ? sanitizeId(existingId, 'sch') : sanitizeId(`sch_${Date.now()}`, 'sch');
  const path = `schedules/${docId}`;
  try {
    const ref = doc(db, 'schedules', docId);
    const snap = await getDoc(ref);
    const base = {
      ownerId,
      sheetDocId: sanitizeId(schedule.sheetDocId, 'sheet'),
      spreadsheetId: sanitizeId(schedule.spreadsheetId, 'sheetid'),
      sheetTitle: clampStr(schedule.sheetTitle, 160),
      name: clampStr(schedule.name, 120) || 'Scheduled Run',
      intervalMinutes: Math.max(1, Math.min(10080, Math.round(schedule.intervalMinutes))),
      enabled: Boolean(schedule.enabled),
      missedTask: Boolean(schedule.missedTask),
      missedApproved: Boolean(schedule.missedApproved),
      ...(schedule.nextRunAt ? { nextRunAt: clampStr(schedule.nextRunAt, 64) } : {}),
      ...(schedule.lastRunAt ? { lastRunAt: clampStr(schedule.lastRunAt, 64) } : {}),
      updatedAt: serverTimestamp(),
    };
    if (!snap.exists()) {
      await setDoc(ref, { ...base, createdAt: serverTimestamp() });
    } else {
      await updateDoc(ref, {
        sheetTitle: base.sheetTitle,
        name: base.name,
        intervalMinutes: base.intervalMinutes,
        enabled: base.enabled,
        missedTask: base.missedTask,
        missedApproved: base.missedApproved,
        ...(base.nextRunAt ? { nextRunAt: base.nextRunAt } : {}),
        ...(base.lastRunAt ? { lastRunAt: base.lastRunAt } : {}),
        updatedAt: serverTimestamp(),
      });
    }
    return docId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeSchedule(docId: string): Promise<void> {
  const path = `schedules/${docId}`;
  try {
    await deleteDoc(doc(db, 'schedules', docId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertAgent(
  ownerId: string,
  agent: Omit<AgentDoc, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>,
  agentId = 'windows_local_agent_primary'
): Promise<void> {
  const safeId = sanitizeId(agentId, 'agent');
  const path = `agents/${safeId}`;
  try {
    const ref = doc(db, 'agents', safeId);
    const snap = await getDoc(ref);
    const base = {
      ownerId,
      name: clampStr(agent.name, 100) || 'Windows Local Agent',
      hostname: clampStr(agent.hostname, 100) || 'WORKSTATION',
      osVersion: clampStr(agent.osVersion, 80) || 'Windows 11 Pro (x64)',
      agentVersion: clampStr(agent.agentVersion, 32) || '1.0.0',
      status: agent.status,
      centBrowserStatus: agent.centBrowserStatus,
      internetStatus: agent.internetStatus,
      cpuPercent: Math.max(0, Math.min(100, Math.round(agent.cpuPercent))),
      ramPercent: Math.max(0, Math.min(100, Math.round(agent.ramPercent))),
      runningSeconds: Math.max(0, Math.round(agent.runningSeconds)),
      ...(agent.activeSheetId ? { activeSheetId: clampStr(agent.activeSheetId, 128) } : {}),
      currentRow: Math.max(0, Math.round(agent.currentRow)),
      queueSize: Math.max(0, Math.min(2, Math.round(agent.queueSize))),
      ...(agent.lastHeartbeatAt ? { lastHeartbeatAt: clampStr(agent.lastHeartbeatAt, 64) } : {}),
      updatedAt: serverTimestamp(),
    };
    if (!snap.exists()) {
      await setDoc(ref, { ...base, createdAt: serverTimestamp() });
    } else {
      await updateDoc(ref, {
        name: base.name,
        hostname: base.hostname,
        osVersion: base.osVersion,
        agentVersion: base.agentVersion,
        status: base.status,
        centBrowserStatus: base.centBrowserStatus,
        internetStatus: base.internetStatus,
        cpuPercent: base.cpuPercent,
        ramPercent: base.ramPercent,
        runningSeconds: base.runningSeconds,
        ...(base.activeSheetId ? { activeSheetId: base.activeSheetId } : {}),
        currentRow: base.currentRow,
        queueSize: base.queueSize,
        ...(base.lastHeartbeatAt ? { lastHeartbeatAt: base.lastHeartbeatAt } : {}),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function addSystemLog(
  ownerId: string,
  level: SystemLogDoc['level'],
  category: SystemLogDoc['category'],
  message: string,
  sheetDocId?: string,
  rowIndex?: number
): Promise<void> {
  const logId = sanitizeId(`log_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, 'log');
  const path = `logs/${logId}`;
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  try {
    await setDoc(doc(db, 'logs', logId), {
      ownerId,
      level,
      category,
      message: clampStr(message, 500) || 'Log event',
      ...(sheetDocId ? { sheetDocId: clampStr(sheetDocId, 128) } : {}),
      ...(typeof rowIndex === 'number' ? { rowIndex: Math.max(0, Math.round(rowIndex)) } : {}),
      createdAt: serverTimestamp(),
      expiresAt,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function recordProcessingReport(
  ownerId: string,
  report: Omit<ProcessingReportDoc, 'id' | 'ownerId' | 'createdAt'>
): Promise<string> {
  const reportId = sanitizeId(`rep_${Date.now()}`, 'rep');
  const path = `reports/${reportId}`;
  try {
    await setDoc(doc(db, 'reports', reportId), {
      ownerId,
      sheetDocId: sanitizeId(report.sheetDocId, 'sheet'),
      spreadsheetId: sanitizeId(report.spreadsheetId, 'sheetid'),
      sheetTitle: clampStr(report.sheetTitle, 160),
      total: Math.max(0, Math.round(report.total)),
      available: Math.max(0, Math.round(report.available)),
      failed: Math.max(0, Math.round(report.failed)),
      pending: Math.max(0, Math.round(report.pending)),
      verificationRequired: Math.max(0, Math.round(report.verificationRequired)),
      skipped: Math.max(0, Math.round(report.skipped)),
      ...(report.emailedTo ? { emailedTo: clampStr(report.emailedTo, 254) } : {}),
      emailSent: Boolean(report.emailSent),
      exportFormat: report.exportFormat,
      createdAt: serverTimestamp(),
    });
    return reportId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function upsertOAuthMetadata(
  ownerId: string,
  accountLabel: string,
  scopesSummary: string,
  status: OAuthMetadataDoc['status']
): Promise<void> {
  const metaId = sanitizeId(`oauth_${ownerId}`, 'oauth');
  const path = `oauthMetadata/${metaId}`;
  try {
    await setDoc(doc(db, 'oauthMetadata', metaId), {
      ownerId,
      provider: 'google_workspace',
      accountLabel: clampStr(accountLabel, 160),
      scopesSummary: clampStr(scopesSummary, 400),
      status,
      grantedAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function createNotification(
  ownerId: string,
  type: InternalNotificationDoc['type'],
  title: string,
  message: string
): Promise<void> {
  const notifId = sanitizeId(`notif_${Date.now()}`, 'notif');
  const path = `notifications/${notifId}`;
  try {
    await setDoc(doc(db, 'notifications', notifId), {
      ownerId,
      type,
      title: clampStr(title, 160),
      message: clampStr(message, 400),
      read: false,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function markNotificationRead(notifId: string): Promise<void> {
  const path = `notifications/${notifId}`;
  try {
    await updateDoc(doc(db, 'notifications', notifId), { read: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// --- Real-time Subscriptions (Strictly ownerId-scoped, client-side sorted to avoid composite index requirements) ---
function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts && typeof (ts as { toMillis: () => number }).toMillis === 'function') {
    return (ts as { toMillis: () => number }).toMillis();
  }
  if (typeof ts === 'string') return Date.parse(ts) || 0;
  return 0;
}

export function subscribeOwnerCollection<T>(
  collectionName: string,
  ownerId: string,
  onData: (items: T[]) => void
) {
  const q = query(collection(db, collectionName), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }))
        .sort((a, b) => toMillis((b as { createdAt?: unknown }).createdAt) - toMillis((a as { createdAt?: unknown }).createdAt)) as T[];
      onData(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, collectionName);
    }
  );
}

export function subscribeOwnerCollectionUnordered<T>(
  collectionName: string,
  ownerId: string,
  onData: (items: T[]) => void
) {
  const q = query(collection(db, collectionName), where('ownerId', '==', ownerId));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) })) as T[];
      onData(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, collectionName);
    }
  );
}
