import React, { useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  KeyRound,
  Lock,
  MonitorCheck,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type {
  AdminRecordDoc,
  InternalNotificationDoc,
  LanguageCode,
  ThemeMode,
  UserProfileDoc,
} from '../types/ttbd';
import {
  addSystemLog,
  markNotificationRead,
  updateAdminTotpState,
  updateUserPreferences,
} from '../lib/firestoreService';
import { generateTotpSetup, type TotpSetupPayload, verifyTotpToken } from '../lib/totpService';
import { getTokenAgeSeconds } from '../lib/firebase';

interface SecurityAndSettingsViewProps {
  mode:
    | 'auth_security'
    | 'two_factor'
    | 'sessions'
    | 'settings_general'
    | 'settings_language'
    | 'settings_theme'
    | 'settings_notifications';
  lang: LanguageCode;
  theme: ThemeMode;
  onChangeLang: (l: LanguageCode) => void;
  onChangeTheme: (th: ThemeMode) => void;
  uid: string;
  userEmail: string;
  profile: UserProfileDoc | null;
  adminRecord: AdminRecordDoc | null;
  notifications: InternalNotificationDoc[];
  hasWorkspaceToken: boolean;
  onReconnectToken: () => Promise<string | null>;
  onLockSession: () => void;
  onSignOut: () => Promise<void>;
}

export const SecurityAndSettingsView: React.FC<SecurityAndSettingsViewProps> = ({
  mode,
  lang,
  theme,
  onChangeLang,
  onChangeTheme,
  uid,
  userEmail,
  profile,
  adminRecord,
  notifications,
  hasWorkspaceToken,
  onReconnectToken,
  onLockSession,
  onSignOut,
}) => {
  const [totpSetup, setTotpSetup] = useState<TotpSetupPayload | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [totpMsg, setTotpMsg] = useState<string | null>(null);
  const [totpErr, setTotpErr] = useState<string | null>(null);
  const [inactivityInput, setInactivityInput] = useState(profile?.inactivityMinutes || 30);
  const [emailSummary, setEmailSummary] = useState(profile?.emailSummaryEnabled ?? true);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setInactivityInput(profile.inactivityMinutes || 30);
      setEmailSummary(profile.emailSummaryEnabled ?? true);
    }
  }, [profile]);

  const handleStartTotp = async () => {
    setTotpErr(null);
    setTotpMsg(null);
    const setup = await generateTotpSetup(userEmail);
    setTotpSetup(setup);
  };

  const handleVerifyAndEnableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!totpSetup) return;
    setTotpErr(null);
    const valid = verifyTotpToken(totpSetup.secretBase32, totpCode);
    if (!valid) {
      setTotpErr('Invalid 6-digit code. Ensure your Google Authenticator clock is synced and try again.');
      return;
    }
    await updateAdminTotpState(
      uid,
      true,
      totpSetup.recoveryCodes.length,
      new Date().toISOString()
    );
    await addSystemLog(uid, 'info', 'security', 'Admin enabled Google Authenticator TOTP 2FA.');
    setTotpMsg('Google Authenticator 2FA verified and enabled. Save your one-time recovery codes securely.');
    setTotpCode('');
  };

  const handleSaveGeneral = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateUserPreferences(uid, {
      inactivityMinutes: Math.max(5, Math.min(120, inactivityInput)),
      emailSummaryEnabled: emailSummary,
    });
    setSavedNotice(lang === 'bn' ? 'সেটিংস সংরক্ষিত হয়েছে।' : 'Preferences saved.');
  };

  if (mode === 'two_factor') {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Google Authenticator TOTP 2FA
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              Used strictly for Admin Dashboard 2FA verification (never as a substitute for Gmail account OAuth).
            </p>
          </div>
          <div className="inline-flex items-center gap-2 text-xs font-medium px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span>{adminRecord?.totpEnabled ? '2FA Enabled' : '2FA Not Enrolled'}</span>
          </div>
        </div>

        {totpMsg && (
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-700 dark:text-emerald-300">
            {totpMsg}
          </div>
        )}
        {totpErr && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
            {totpErr}
          </div>
        )}

        {!totpSetup ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Recovery codes remaining: <span className="font-mono font-semibold">{adminRecord?.recoveryCodesRemaining ?? 5}</span>
            </p>
            <button
              type="button"
              onClick={() => void handleStartTotp()}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800"
            >
              <KeyRound className="h-4 w-4" />
              <span>{adminRecord?.totpEnabled ? 'Rotate TOTP Secret' : 'Configure Google Authenticator'}</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
            <div className="space-y-3">
              <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
                1. Scan QR Code in Google Authenticator
              </div>
              <img
                src={totpSetup.qrDataUrl}
                alt="Google Authenticator TOTP QR Code"
                className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white p-2 w-48 h-48"
              />
              <div className="text-xs font-mono text-slate-600 dark:text-slate-400 break-all">
                Manual Key: {totpSetup.secretBase32}
              </div>
            </div>

            <div className="space-y-4">
              <form onSubmit={handleVerifyAndEnableTotp} className="space-y-3">
                <label className="block text-sm font-medium text-slate-900 dark:text-slate-100">
                  2. Enter 6-Digit Verification Code
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="000000"
                    className="w-36 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tracking-widest"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-medium rounded-lg bg-emerald-700 text-white hover:bg-emerald-800"
                  >
                    Verify &amp; Enable
                  </button>
                </div>
              </form>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 space-y-1.5">
                <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  One-Time Backup Recovery Codes (Store Offline)
                </div>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-xs text-slate-600 dark:text-slate-400">
                  {totpSetup.recoveryCodes.map((c) => (
                    <div key={c}>{c}</div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (mode === 'sessions' || mode === 'auth_security') {
    const tokenAge = getTokenAgeSeconds();
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
          {mode === 'sessions' ? 'Active Admin Session & Inactivity Policy' : 'Authentication & RBAC Enforcement'}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            <div className="text-xs text-slate-500">Verified Admin</div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
              {userEmail}
            </div>
            <div className="text-xs text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Single-Admin Verified</span>
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            <div className="text-xs text-slate-500">Workspace In-Memory Token</div>
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              {hasWorkspaceToken ? `Active (${tokenAge}s ago)` : 'Not loaded in memory'}
            </div>
            {!hasWorkspaceToken && (
              <button
                type="button"
                onClick={() => void onReconnectToken()}
                className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
              >
                Acquire Token
              </button>
            )}
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-1">
            <div className="text-xs text-slate-500">Inactivity Timeout</div>
            <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
              {profile?.inactivityMinutes ?? 30} minutes
            </div>
            <div className="text-xs text-slate-500">Auto-locks console on idle</div>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 pt-2">
          <button
            type="button"
            onClick={onLockSession}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Lock className="h-4 w-4" />
            <span>Lock Console Now</span>
          </button>
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 text-white hover:bg-red-700"
          >
            Sign Out &amp; Clear Memory Token
          </button>
        </div>
      </div>
    );
  }

  if (mode === 'settings_notifications') {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-slate-500" />
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            Internal Notifications
          </h2>
        </div>
        {notifications.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400 py-6">
            No internal notifications at this time.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {notifications.map((n) => (
              <div key={n.id} className="py-3 flex items-start justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{n.title}</div>
                  <div className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{n.message}</div>
                </div>
                {!n.read && (
                  <button
                    type="button"
                    onClick={() => void markNotificationRead(n.id)}
                    className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline whitespace-nowrap"
                  >
                    Mark Read
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // General / Language / Theme settings
  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
      <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
        {lang === 'bn' ? 'সিস্টেম এবং ইন্টারফেস সেটিংস' : 'General, Language & Theme Settings'}
      </h2>

      {savedNotice && (
        <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-700 dark:text-emerald-300">
          {savedNotice}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Language / ভাষা
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-1 bg-slate-50 dark:bg-slate-950">
            <button
              type="button"
              onClick={() => onChangeLang('en')}
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
                lang === 'en'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              English
            </button>
            <button
              type="button"
              onClick={() => onChangeLang('bn')}
              className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
                lang === 'bn'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              বাংলা
            </button>
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Appearance Theme
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-1 bg-slate-50 dark:bg-slate-950">
            <button
              type="button"
              onClick={() => onChangeTheme('system')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                theme === 'system'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <MonitorCheck className="h-3.5 w-3.5" />
              <span>System</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTheme('light')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                theme === 'light'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Sun className="h-3.5 w-3.5" />
              <span>Light</span>
            </button>
            <button
              type="button"
              onClick={() => onChangeTheme('dark')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
                theme === 'dark'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Moon className="h-3.5 w-3.5" />
              <span>Dark</span>
            </button>
          </div>
        </div>
      </div>

      <form onSubmit={handleSaveGeneral} className="space-y-4 pt-2 border-t border-slate-100 dark:border-slate-800">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium text-slate-900 dark:text-slate-100">
              Inactivity Timeout (minutes)
            </span>
            <input
              type="number"
              min={5}
              max={120}
              value={inactivityInput}
              onChange={(e) => setInactivityInput(Number(e.target.value) || 30)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="flex items-center gap-3 pt-6 cursor-pointer">
            <input
              type="checkbox"
              checked={emailSummary}
              onChange={(e) => setEmailSummary(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span className="text-sm text-slate-700 dark:text-slate-300">
              Enable Gmail Summary Report dispatch after processing
            </span>
          </label>
        </div>

        <button
          type="submit"
          className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800"
        >
          Save Preferences
        </button>
      </form>
    </div>
  );
};
