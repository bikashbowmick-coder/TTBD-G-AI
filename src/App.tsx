import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Activity,
  BarChart3,
  Bell,
  CalendarClock,
  Cpu,
  Download,
  FileSpreadsheet,
  History,
  KeyRound,
  Languages,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Settings,
  Shield,
  ShieldAlert,
  Sun,
  UserCheck,
  X,
} from 'lucide-react';
import {
  getAccessToken,
  googleSignIn,
  initAuth,
  logout,
  testConnection,
} from './lib/firebase';
import {
  addSystemLog,
  createNotification,
  ensureUserAndAdmin,
  markNotificationRead,
  subscribeOwnerCollection,
  subscribeOwnerCollectionUnordered,
  updateUserPreferences,
  upsertAgent,
  upsertSheetConfig,
} from './lib/firestoreService';
import {
  fetchGmailProfile,
  summarizeRows,
  updateSheetRowStatus,
} from './lib/googleWorkspace';
import { TRANSLATIONS } from './i18n/translations';
import type {
  AccountStatus,
  AdminRecordDoc,
  AgentDoc,
  InternalNotificationDoc,
  LanguageCode,
  NavSection,
  OAuthMetadataDoc,
  PendingConfirmation,
  ProcessingReportDoc,
  ScheduleDoc,
  SheetConfigDoc,
  SheetRowRecord,
  SystemLogDoc,
  ThemeMode,
  UserProfileDoc,
} from './types/ttbd';
import { ConfirmModal } from './components/ConfirmModal';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { SheetsAndOAuthView } from './components/SheetsAndOAuthView';
import { AutomationView } from './components/AutomationView';
import { MonitoringAndReportsView } from './components/MonitoringAndReportsView';
import { SecurityAndSettingsView } from './components/SecurityAndSettingsView';
import { getEffectiveAgentStatus } from './lib/agentStatus';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [profile, setProfile] = useState<UserProfileDoc | null>(null);
  const [adminRecord, setAdminRecord] = useState<AdminRecordDoc | null>(null);
  const [adminChecked, setAdminChecked] = useState(false);

  const [lang, setLang] = useState<LanguageCode>('en');
  const [theme, setTheme] = useState<ThemeMode>('system');
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [sessionLocked, setSessionLocked] = useState(false);

  // Firestore Collections (Strictly metadata — zero Gmail account records or passwords)
  const [sheets, setSheets] = useState<SheetConfigDoc[]>([]);
  const [schedules, setSchedules] = useState<ScheduleDoc[]>([]);
  const [agents, setAgents] = useState<AgentDoc[]>([]);
  const [logs, setLogs] = useState<SystemLogDoc[]>([]);
  const [reports, setReports] = useState<ProcessingReportDoc[]>([]);
  const [oauthMeta, setOauthMeta] = useState<OAuthMetadataDoc[]>([]);
  const [notifications, setNotifications] = useState<InternalNotificationDoc[]>([]);

  // Transient in-memory Google Sheet rows (never persisted to Firestore)
  const [selectedSheetId, setSelectedSheetId] = useState<string | null>(null);
  const [sheetRows, setSheetRows] = useState<SheetRowRecord[]>([]);

  // Mandatory Confirmation Dialog State
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirmation | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Sequential Processor State
  const [processorState, setProcessorState] = useState<{
    running: boolean;
    paused: boolean;
    currentRowNumber: number | null;
    cooldownSeconds: number;
    queueRows: number[];
  }>({
    running: false,
    paused: false,
    currentRowNumber: null,
    cooldownSeconds: 0,
    queueRows: [],
  });
  const procControlRef = useRef({ stopped: false, paused: false, skip: false });

  const t = TRANSLATIONS[lang];

  // Apply Light / Dark / System Theme
  useEffect(() => {
    const root = document.documentElement;
    const apply = (isDark: boolean) => {
      if (isDark) root.classList.add('dark');
      else root.classList.remove('dark');
    };
    if (theme === 'dark') {
      apply(true);
      return;
    }
    if (theme === 'light') {
      apply(false);
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    apply(mq.matches);
    const handler = (e: MediaQueryListEvent) => apply(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [theme]);

  // Initialize Firestore connection check & Firebase Auth listener
  useEffect(() => {
    void testConnection();
    const unsub = initAuth((u, tok) => {
      setUser(u);
      setAccessToken(tok);
      setAuthReady(true);
      if (!u) {
        setProfile(null);
        setAdminRecord(null);
        setAdminChecked(false);
        setSheetRows([]);
      }
    });
    return () => unsub();
  }, []);

  // Ensure User Profile & Admin Record on sign-in
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    setAdminChecked(false);
    ensureUserAndAdmin(user.uid, user.email || '', user.displayName || '')
      .then(({ profile: p, admin: a }) => {
        if (cancelled) return;
        setProfile(p);
        setAdminRecord(a);
        setLang(p.language || 'en');
        setTheme(p.theme || 'system');
        setAdminChecked(true);
      })
      .catch((err) => {
        console.error('Failed loading user/admin profile:', err);
        if (!cancelled) setAdminChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Attach Firestore real-time listeners once auth + admin verified
  useEffect(() => {
    if (!authReady || !user || !adminRecord) return;
    const uid = user.uid;
    const unsubs = [
      subscribeOwnerCollection<SheetConfigDoc>('sheets', uid, setSheets),
      subscribeOwnerCollection<ScheduleDoc>('schedules', uid, setSchedules),
      subscribeOwnerCollectionUnordered<AgentDoc>('agents', uid, setAgents),
      subscribeOwnerCollection<SystemLogDoc>('logs', uid, setLogs),
      subscribeOwnerCollection<ProcessingReportDoc>('reports', uid, setReports),
      subscribeOwnerCollectionUnordered<OAuthMetadataDoc>('oauthMetadata', uid, setOauthMeta),
      subscribeOwnerCollection<InternalNotificationDoc>('notifications', uid, setNotifications),
    ];
    return () => {
      unsubs.forEach((u) => u());
    };
  }, [authReady, user, adminRecord]);

  // Automatically reconcile stale Local Agent documents to 'offline' when heartbeat times out (>45s)
  useEffect(() => {
    if (!user || !adminRecord || agents.length === 0 || processorState.running) return;
    const checkStale = () => {
      const now = Date.now();
      for (const a of agents) {
        if (a.status === 'offline' || a.status === 'stopped') continue;
        const health = getEffectiveAgentStatus(a, now);
        if (health.stale) {
          void upsertAgent(
            user.uid,
            {
              ...a,
              status: 'offline',
              centBrowserStatus: 'ready',
              queueSize: 0,
            },
            a.id
          ).catch(() => {});
        }
      }
    };
    checkStale();
    const interval = window.setInterval(checkStale, 15000);
    return () => window.clearInterval(interval);
  }, [user, adminRecord, agents, processorState.running]);

  // 30-Minute Inactivity Auto-Lock
  useEffect(() => {
    if (!user || !adminRecord) return;
    const timeoutMs = (profile?.inactivityMinutes || 30) * 60 * 1000;
    let timer = window.setTimeout(() => setSessionLocked(true), timeoutMs);

    const resetTimer = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setSessionLocked(true), timeoutMs);
    };
    window.addEventListener('mousemove', resetTimer);
    window.addEventListener('keydown', resetTimer);
    window.addEventListener('click', resetTimer);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('mousemove', resetTimer);
      window.removeEventListener('keydown', resetTimer);
      window.removeEventListener('click', resetTimer);
    };
  }, [user, adminRecord, profile?.inactivityMinutes]);

  const handleLogin = useCallback(async (): Promise<string | null> => {
    setAuthLoading(true);
    setAuthError(null);
    try {
      const res = await googleSignIn();
      setUser(res.user);
      setAccessToken(res.accessToken);
      return res.accessToken;
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      return null;
    } finally {
      setAuthLoading(false);
    }
  }, []);

  const handleRequireToken = useCallback(async (): Promise<string | null> => {
    const existing = getAccessToken();
    if (existing) return existing;
    return await handleLogin();
  }, [handleLogin]);

  const handleSignOut = async () => {
    procControlRef.current.stopped = true;
    await logout();
    setUser(null);
    setAccessToken(null);
    setSheetRows([]);
    setSelectedSheetId(null);
    setSessionLocked(false);
  };

  const handleChangeLang = async (next: LanguageCode) => {
    setLang(next);
    if (user) {
      await updateUserPreferences(user.uid, { language: next }).catch(() => {});
    }
  };

  const handleChangeTheme = async (next: ThemeMode) => {
    setTheme(next);
    if (user) {
      await updateUserPreferences(user.uid, { theme: next }).catch(() => {});
    }
  };

  const activeSheet = useMemo(
    () => sheets.find((s) => s.id === selectedSheetId) || sheets[0] || null,
    [sheets, selectedSheetId]
  );

  const executeConfirm = async () => {
    if (!pendingConfirm) return;
    setConfirmBusy(true);
    try {
      await pendingConfirm.onConfirm();
      setPendingConfirm(null);
    } catch (err) {
      if (user) {
        await addSystemLog(
          user.uid,
          'error',
          'sheet',
          err instanceof Error ? err.message : 'Operation failed.'
        ).catch(() => {});
      }
      setAuthError(err instanceof Error ? err.message : 'Operation failed.');
      setPendingConfirm(null);
    } finally {
      setConfirmBusy(false);
    }
  };

  // Sequential Queue Processor (1 at a time, max 2 queued, 10s interval, writes back to Google Sheet)
  const runSequentialBatch = useCallback(
    async (sheet: SheetConfigDoc, rows: SheetRowRecord[], retryFailedOnly: boolean) => {
      if (!user) return;
      const token = accessToken || (await handleRequireToken());
      if (!token) return;

      const eligible = rows.filter((r) => {
        if (retryFailedOnly) {
          return r.status === 'Error' || r.status === 'Login Failed' || r.status === 'Authorization Required';
        }
        return !r.status || r.status === 'Pending' || r.status === 'Authorization Required';
      });

      if (eligible.length === 0) return;

      let verifiedGmailEmail: string | null = null;
      try {
        const gProfile = await fetchGmailProfile(token);
        verifiedGmailEmail = gProfile.emailAddress.toLowerCase();
      } catch {
        verifiedGmailEmail = null;
      }

      procControlRef.current = { stopped: false, paused: false, skip: false };
      let workingRows = [...rows];
      const primaryAgent = agents[0];

      try {
        for (let idx = 0; idx < eligible.length; idx++) {
          if (procControlRef.current.stopped) break;

          while (procControlRef.current.paused && !procControlRef.current.stopped) {
            await new Promise((r) => setTimeout(r, 300));
          }
          if (procControlRef.current.stopped) break;

          const target = eligible[idx];
          const queueWindow = eligible.slice(idx, idx + 2).map((q) => q.rowNumber);
          setProcessorState({
            running: true,
            paused: false,
            currentRowNumber: target.rowNumber,
            cooldownSeconds: 0,
            queueRows: queueWindow,
          });

          if (primaryAgent) {
            await upsertAgent(
              user.uid,
              {
                ...primaryAgent,
                status: 'running',
                centBrowserStatus: 'running',
                activeSheetId: sheet.spreadsheetId,
                currentRow: target.rowNumber,
                queueSize: Math.min(2, queueWindow.length),
                lastHeartbeatAt: new Date().toISOString(),
              },
              primaryAgent.id
            ).catch(() => {});
          }

          let nextStatus: AccountStatus = 'Authorization Required';
          let remarks = 'Awaiting per-account OAuth authorization';

          if (procControlRef.current.skip) {
            procControlRef.current.skip = false;
            nextStatus = 'Authorization Required';
            remarks = 'Skipped manually by admin';
          } else if (target.isDuplicateEmail) {
            nextStatus = 'Duplicate - Skipped';
            remarks = 'Duplicate email row skipped automatically';
          } else if (verifiedGmailEmail && target.email.toLowerCase() === verifiedGmailEmail) {
            nextStatus = 'Available';
            remarks = 'OAuth verified via Gmail API';
          } else {
            nextStatus = 'Authorization Required';
            remarks = `OAuth consent pending for ${target.browserProfileName || 'Cent Browser profile'}`;
          }

          const checkedDate = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
          await updateSheetRowStatus(
            sheet.spreadsheetId,
            sheet.tabName,
            target.rowNumber,
            nextStatus,
            remarks,
            checkedDate,
            token
          );

          workingRows = workingRows.map((r) =>
            r.rowNumber === target.rowNumber
              ? { ...r, status: nextStatus, remarks, checkedDate }
              : r
          );
          setSheetRows(workingRows);

          const summary = summarizeRows(workingRows);
          await upsertSheetConfig(
            user.uid,
            {
              spreadsheetId: sheet.spreadsheetId,
              sheetTitle: sheet.sheetTitle,
              tabName: sheet.tabName,
              headerValidated: sheet.headerValidated,
              approved: sheet.approved,
              status: sheet.status,
              checkIntervalMinutes: sheet.checkIntervalMinutes,
              ...summary,
              lastProcessedAt: new Date().toISOString(),
            },
            sheet.id
          );

          await addSystemLog(
            user.uid,
            'info',
            'oauth',
            `Processed Row ${target.rowNumber} in "${sheet.sheetTitle}" -> ${nextStatus}.`,
            sheet.id,
            target.rowNumber
          );

          // Enforce 10-second interval between accounts (unless last item or stopped)
          if (idx < eligible.length - 1 && !procControlRef.current.stopped) {
            for (let sec = 10; sec > 0; sec--) {
              if (procControlRef.current.stopped) break;
              while (procControlRef.current.paused && !procControlRef.current.stopped) {
                await new Promise((r) => setTimeout(r, 300));
              }
              setProcessorState((prev) => ({ ...prev, cooldownSeconds: sec }));
              await new Promise((r) => setTimeout(r, 1000));
            }
          }
        }

        await createNotification(
          user.uid,
          'report_ready',
          `Completed Processing: ${sheet.sheetTitle}`,
          `Processed ${eligible.length} row(s). Export Excel or send summary via Gmail in Reports.`
        ).catch(() => {});
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Sequential processing encountered an error.';
        setAuthError(msg);
        await addSystemLog(user.uid, 'error', 'sheet', msg, sheet.id).catch(() => {});
      } finally {
        setProcessorState({
          running: false,
          paused: false,
          currentRowNumber: null,
          cooldownSeconds: 0,
          queueRows: [],
        });

        if (primaryAgent) {
          const prevHealth = getEffectiveAgentStatus(primaryAgent, Date.now());
          await upsertAgent(
            user.uid,
            {
              ...primaryAgent,
              status: prevHealth.isConnected ? 'online' : 'offline',
              centBrowserStatus: 'ready',
              queueSize: 0,
            },
            primaryAgent.id
          ).catch(() => {});
        }
      }
    },
    [user, accessToken, handleRequireToken, agents]
  );

  const handleRequestStartProcessing = (
    sheet: SheetConfigDoc,
    rows: SheetRowRecord[],
    retryFailedOnly = false
  ) => {
    const targets = rows.filter((r) =>
      retryFailedOnly
        ? r.status === 'Error' || r.status === 'Login Failed' || r.status === 'Authorization Required'
        : !r.status || r.status === 'Pending' || r.status === 'Authorization Required'
    );
    if (targets.length === 0) {
      setAuthError(
        retryFailedOnly
          ? 'No failed or error rows found to retry in this sheet.'
          : 'No pending or authorization-required rows found to process in this sheet.'
      );
      return;
    }

    setPendingConfirm({
      title: retryFailedOnly ? 'Confirm Manual Retry Run' : 'Confirm Sequential Sheet Processing',
      description: `TTBD-G AI will process ${targets.length} row(s) sequentially (10s interval) and write updated Status, Remarks, and Checked Date directly to "${sheet.sheetTitle}" (${sheet.tabName}).`,
      affectedSummary: targets.slice(0, 6).map((r) => `Row ${r.rowNumber}: ${r.email}`),
      confirmLabel: retryFailedOnly ? 'Start Retry Run' : 'Start Processing',
      onConfirm: async () => {
        void runSequentialBatch(sheet, rows, retryFailedOnly);
      },
    });
  };

  // Navigation Definition (PRD §13)
  const navGroups: {
    group: string;
    items: { id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }[];
  }[] = [
    {
      group: t.dashboardGroup,
      items: [
        { id: 'overview', label: t.overview, icon: LayoutDashboard },
        { id: 'statistics', label: t.statistics, icon: BarChart3 },
      ],
    },
    {
      group: t.accountGroup,
      items: [
        { id: 'sheets', label: t.sheets, icon: FileSpreadsheet },
        { id: 'oauth', label: t.oauth, icon: KeyRound },
      ],
    },
    {
      group: t.automationGroup,
      items: [
        { id: 'schedules', label: t.schedules, icon: CalendarClock },
        { id: 'agent', label: t.agent, icon: Cpu },
        { id: 'profiles', label: t.profiles, icon: Monitor },
      ],
    },
    {
      group: t.monitoringGroup,
      items: [
        { id: 'live_progress', label: t.live_progress, icon: Activity },
        { id: 'activity_logs', label: t.activity_logs, icon: History },
        { id: 'error_logs', label: t.error_logs, icon: ShieldAlert },
      ],
    },
    {
      group: t.reportsGroup,
      items: [
        { id: 'history', label: t.history, icon: History },
        { id: 'export', label: t.export, icon: Download },
      ],
    },
    {
      group: t.securityGroup,
      items: [
        { id: 'auth_security', label: t.auth_security, icon: UserCheck },
        { id: 'two_factor', label: t.two_factor, icon: Shield },
        { id: 'sessions', label: t.sessions, icon: Lock },
      ],
    },
    {
      group: t.settingsGroup,
      items: [
        { id: 'settings_general', label: t.settings_general, icon: Settings },
        { id: 'settings_language', label: t.settings_language, icon: Languages },
        { id: 'settings_theme', label: t.settings_theme, icon: Sun },
        { id: 'settings_notifications', label: t.settings_notifications, icon: Bell },
      ],
    },
  ];

  const unreadCount = notifications.filter((n) => !n.read).length;

  // --- Auth Gate Screens ---
  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="text-sm text-slate-500 dark:text-slate-400 font-mono">
          Initializing TTBD-G AI...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex flex-col justify-between bg-slate-50 dark:bg-slate-950 p-6">
        <header className="max-w-5xl w-full mx-auto flex items-center justify-between py-2">
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100">
            TTBD-G AI
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleChangeLang(lang === 'en' ? 'bn' : 'en')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
            >
              {lang === 'en' ? 'বাংলা' : 'EN'}
            </button>
            <button
              type="button"
              onClick={() => void handleChangeTheme(theme === 'dark' ? 'light' : 'dark')}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        <main className="max-w-lg w-full mx-auto rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 space-y-6">
          <div className="space-y-2">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
              {t.signInPromptTitle}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              {t.signInPromptDesc}
            </p>
          </div>

          {authError && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
              {authError}
            </div>
          )}

          <div className="pt-1">
            <GoogleSignInButton
              onClick={() => void handleLogin()}
              disabled={authLoading}
              label={authLoading ? 'Connecting...' : 'Sign in with Google'}
            />
          </div>

          <div className="border-t border-slate-100 dark:border-slate-800 pt-4 text-xs text-slate-500 dark:text-slate-400 space-y-1">
            <div>Single-Admin RBAC · Google Sheets &amp; Gmail Workspace OAuth</div>
            <div>Zero-Password Policy: Column B (Email Password) is never read or stored.</div>
          </div>
        </main>

        <footer className="max-w-5xl w-full mx-auto text-center text-xs text-slate-400 py-2">
          TTBD-G AI Operations Console
        </footer>
      </div>
    );
  }

  if (!adminChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="text-sm text-slate-500 dark:text-slate-400 font-mono">
          Verifying administrator authorization...
        </div>
      </div>
    );
  }

  if (!adminRecord) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {t.adminRestricted}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {t.adminRestrictedDesc}
          </p>
          <p className="text-xs font-mono text-slate-500">Signed in as: {user.email}</p>
          <button
            type="button"
            onClick={() => void handleSignOut()}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
          >
            {t.signOut}
          </button>
        </div>
      </div>
    );
  }

  if (sessionLocked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center gap-3">
            <Lock className="h-5 w-5 text-blue-700 dark:text-blue-400" />
            <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {t.inactivityWarning}
            </h1>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            The console locked automatically after inactivity. Resume your verified admin session ({user.email}) or sign out.
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setSessionLocked(false)}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800"
            >
              Resume Session
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700"
            >
              {t.signOut}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const activeNavGroup = navGroups.find((g) => g.items.some((i) => i.id === activeSection));
  const activeNavItem = activeNavGroup?.items.find((i) => i.id === activeSection);

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shrink-0">
        <div className="h-16 px-5 flex items-center border-b border-slate-200 dark:border-slate-800">
          <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
            {t.brand}
          </span>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {navGroups.map((grp) => (
            <div key={grp.group} className="space-y-1">
              <div className="px-3 text-xs font-medium text-slate-400 dark:text-slate-500">
                {grp.group}
              </div>
              {grp.items.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveSection(item.id)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg transition-colors whitespace-nowrap ${
                      active
                        ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-medium'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-xs space-y-2">
          <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
            {user.displayName || user.email}
          </div>
          <div className="text-slate-500 truncate">{user.email}</div>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-50 w-72 max-w-[80vw] bg-white dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 flex flex-col h-full">
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
              <span className="text-lg font-bold tracking-tight">{t.brand}</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-lg text-slate-500"
                aria-label="Close menu"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
              {navGroups.map((grp) => (
                <div key={grp.group} className="space-y-1">
                  <div className="px-3 text-xs font-medium text-slate-400">{grp.group}</div>
                  {grp.items.map((item) => {
                    const Icon = item.icon;
                    const active = activeSection === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          setActiveSection(item.id);
                          setMobileMenuOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm rounded-lg ${
                          active
                            ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-medium'
                            : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </aside>
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract */}
        <header className="h-16 px-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-800"
              aria-label="Open navigation"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400 hidden sm:inline">{activeNavGroup?.group}</span>
              <span className="text-slate-300 dark:text-slate-700 hidden sm:inline">/</span>
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeNavItem?.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleChangeLang(lang === 'en' ? 'bn' : 'en')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {lang === 'en' ? 'বাংলা' : 'EN'}
            </button>

            <button
              type="button"
              onClick={() => void handleChangeTheme(theme === 'dark' ? 'light' : 'dark')}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Toggle dark mode"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((v) => !v)}
                className="relative p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Notifications"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-blue-700 text-[10px] font-mono text-white flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg p-3 z-30 space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold px-1">
                    <span>Notifications</span>
                    <button
                      type="button"
                      onClick={() => {
                        setNotifOpen(false);
                        setActiveSection('settings_notifications');
                      }}
                      className="text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      View all
                    </button>
                  </div>
                  {notifications.length === 0 ? (
                    <div className="text-xs text-slate-500 py-4 text-center">No notifications</div>
                  ) : (
                    notifications.slice(0, 4).map((n) => (
                      <div
                        key={n.id}
                        className="rounded-lg p-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/50 space-y-1"
                      >
                        <div className="font-medium text-slate-900 dark:text-slate-100">{n.title}</div>
                        <div className="text-slate-500">{n.message}</div>
                        {!n.read && (
                          <button
                            type="button"
                            onClick={() => void markNotificationRead(n.id)}
                            className="text-blue-700 dark:text-blue-400 hover:underline"
                          >
                            Mark read
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t.signOut}</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto space-y-6">
          {/* Reconnect Google Workspace Token Banner if reloaded */}
          {!accessToken && (
            <div className="rounded-xl border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-4 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-0.5">
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {t.connectWorkspaceToken}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300">
                  {t.connectWorkspaceTokenDesc}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleLogin()}
                disabled={authLoading}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                {authLoading ? 'Authorizing...' : t.reconnectBtn}
              </button>
            </div>
          )}

          {authError && (
            <div className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-4 flex items-center justify-between gap-4 text-sm text-red-700 dark:text-red-300">
              <span>{authError}</span>
              <button type="button" onClick={() => setAuthError(null)} className="text-xs underline">
                Dismiss
              </button>
            </div>
          )}

          {(activeSection === 'overview' ||
            activeSection === 'statistics' ||
            activeSection === 'live_progress' ||
            activeSection === 'activity_logs' ||
            activeSection === 'error_logs' ||
            activeSection === 'history' ||
            activeSection === 'export') && (
            <MonitoringAndReportsView
              mode={activeSection}
              lang={lang}
              t={t}
              uid={user.uid}
              userEmail={user.email || ''}
              accessToken={accessToken}
              onRequireToken={handleRequireToken}
              sheets={sheets}
              activeSheet={activeSheet}
              sheetRows={sheetRows}
              schedules={schedules}
              agents={agents}
              logs={logs}
              reports={reports}
              processorState={processorState}
              onNavigate={(sec) => setActiveSection(sec)}
              onRequestConfirm={setPendingConfirm}
            />
          )}

          {(activeSection === 'sheets' || activeSection === 'oauth') && (
            <SheetsAndOAuthView
              mode={activeSection}
              lang={lang}
              t={t}
              uid={user.uid}
              userEmail={user.email || ''}
              accessToken={accessToken}
              onRequireToken={handleRequireToken}
              sheets={sheets}
              selectedSheetId={selectedSheetId}
              onSelectSheet={setSelectedSheetId}
              sheetRows={sheetRows}
              onSetSheetRows={setSheetRows}
              oauthMeta={oauthMeta}
              onRequestConfirm={setPendingConfirm}
              processorState={processorState}
              onStartProcessing={(s, r) => handleRequestStartProcessing(s, r, false)}
              onPauseProcessing={() => {
                procControlRef.current.paused = true;
                setProcessorState((prev) => ({ ...prev, paused: true }));
              }}
              onResumeProcessing={() => {
                procControlRef.current.paused = false;
                setProcessorState((prev) => ({ ...prev, paused: false }));
              }}
              onStopProcessing={() => {
                procControlRef.current.stopped = true;
                setProcessorState({
                  running: false,
                  paused: false,
                  currentRowNumber: null,
                  cooldownSeconds: 0,
                  queueRows: [],
                });
              }}
              onSkipCurrent={() => {
                procControlRef.current.skip = true;
              }}
              onRetryFailed={(s, r) => handleRequestStartProcessing(s, r, true)}
            />
          )}

          {(activeSection === 'schedules' ||
            activeSection === 'agent' ||
            activeSection === 'profiles') && (
            <AutomationView
              mode={activeSection}
              lang={lang}
              t={t}
              uid={user.uid}
              sheets={sheets}
              schedules={schedules}
              agents={agents}
              sheetRows={sheetRows}
              activeSheet={activeSheet}
            />
          )}

          {(activeSection === 'auth_security' ||
            activeSection === 'two_factor' ||
            activeSection === 'sessions' ||
            activeSection === 'settings_general' ||
            activeSection === 'settings_language' ||
            activeSection === 'settings_theme' ||
            activeSection === 'settings_notifications') && (
            <SecurityAndSettingsView
              mode={activeSection}
              lang={lang}
              theme={theme}
              onChangeLang={(l) => void handleChangeLang(l)}
              onChangeTheme={(th) => void handleChangeTheme(th)}
              uid={user.uid}
              userEmail={user.email || ''}
              profile={profile}
              adminRecord={adminRecord}
              notifications={notifications}
              hasWorkspaceToken={Boolean(accessToken)}
              onReconnectToken={handleRequireToken}
              onLockSession={() => setSessionLocked(true)}
              onSignOut={handleSignOut}
            />
          )}
        </main>
      </div>

      <ConfirmModal
        confirmation={pendingConfirm}
        busy={confirmBusy}
        onClose={() => setPendingConfirm(null)}
        cancelLabel={t.cancel}
      />
    </div>
  );
}
