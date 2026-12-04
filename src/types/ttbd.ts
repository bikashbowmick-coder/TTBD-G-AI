export type LanguageCode = 'en' | 'bn';
export type ThemeMode = 'system' | 'light' | 'dark';

export type NavSection =
  | 'overview'
  | 'statistics'
  | 'sheets'
  | 'oauth'
  | 'schedules'
  | 'agent'
  | 'profiles'
  | 'live_progress'
  | 'activity_logs'
  | 'error_logs'
  | 'history'
  | 'export'
  | 'auth_security'
  | 'two_factor'
  | 'sessions'
  | 'settings_general'
  | 'settings_language'
  | 'settings_theme'
  | 'settings_notifications';

export type AccountStatus =
  | 'Available'
  | 'Login Failed'
  | 'Account Not Found'
  | 'Verification Required'
  | 'Error'
  | 'Duplicate - Skipped'
  | 'Authorization Required'
  | 'Authorization Expired'
  | 'Pending';

export interface SheetRowRecord {
  rowNumber: number;
  email: string;
  // Column B (Email Password) is NEVER read, transmitted, stored, or displayed
  status: AccountStatus | string;
  remarks: string;
  checkedDate: string;
  browserProfileName: string;
  isDuplicateEmail: boolean;
}

export interface SheetConfigDoc {
  id: string;
  ownerId: string;
  spreadsheetId: string;
  sheetTitle: string;
  tabName: string;
  headerValidated: boolean;
  approved: boolean;
  status: 'pending_approval' | 'active' | 'paused' | 'error';
  checkIntervalMinutes: number;
  totalRows: number;
  availableCount: number;
  failedCount: number;
  pendingCount: number;
  verificationCount: number;
  skippedCount: number;
  lastProcessedAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ScheduleDoc {
  id: string;
  ownerId: string;
  sheetDocId: string;
  spreadsheetId: string;
  sheetTitle: string;
  name: string;
  intervalMinutes: number;
  enabled: boolean;
  missedTask: boolean;
  missedApproved: boolean;
  nextRunAt?: string;
  lastRunAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AgentDoc {
  id: string;
  ownerId: string;
  name: string;
  hostname: string;
  osVersion: string;
  agentVersion: string;
  status: 'online' | 'offline' | 'running' | 'paused' | 'stopped';
  centBrowserStatus: 'ready' | 'missing' | 'running' | 'error';
  internetStatus: 'connected' | 'offline';
  cpuPercent: number;
  ramPercent: number;
  runningSeconds: number;
  activeSheetId?: string;
  currentRow: number;
  queueSize: number;
  lastHeartbeatAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SystemLogDoc {
  id: string;
  ownerId: string;
  level: 'info' | 'warning' | 'error';
  category: 'sheet' | 'oauth' | 'agent' | 'schedule' | 'report' | 'security';
  message: string;
  sheetDocId?: string;
  rowIndex?: number;
  createdAt?: unknown;
  expiresAt: string;
}

export interface ProcessingReportDoc {
  id: string;
  ownerId: string;
  sheetDocId: string;
  spreadsheetId: string;
  sheetTitle: string;
  total: number;
  available: number;
  failed: number;
  pending: number;
  verificationRequired: number;
  skipped: number;
  emailedTo?: string;
  emailSent: boolean;
  exportFormat: 'none' | 'simple_xlsx' | 'advanced_xlsx';
  createdAt?: unknown;
}

export interface OAuthMetadataDoc {
  id: string;
  ownerId: string;
  provider: 'google_workspace';
  accountLabel: string;
  scopesSummary: string;
  status: 'active' | 'expired' | 'revoked' | 'authorization_required';
  grantedAt: string;
  updatedAt?: unknown;
}

export interface InternalNotificationDoc {
  id: string;
  ownerId: string;
  type: 'missed_schedule' | 'security_challenge' | 'report_ready' | 'agent_offline' | 'system';
  title: string;
  message: string;
  read: boolean;
  createdAt?: unknown;
}

export interface UserProfileDoc {
  uid: string;
  email: string;
  displayName: string;
  language: LanguageCode;
  theme: ThemeMode;
  inactivityMinutes: number;
  emailSummaryEnabled: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AdminRecordDoc {
  uid: string;
  email: string;
  role: 'admin';
  totpEnabled: boolean;
  totpVerifiedAt?: string;
  recoveryCodesRemaining: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PendingConfirmation {
  title: string;
  description: string;
  affectedSummary: string[];
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
}
