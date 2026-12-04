import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  FileSpreadsheet,
  Mail,
  Play,
  ShieldAlert,
} from 'lucide-react';
import type {
  AgentDoc,
  LanguageCode,
  PendingConfirmation,
  ProcessingReportDoc,
  ScheduleDoc,
  SheetConfigDoc,
  SheetRowRecord,
  SystemLogDoc,
} from '../types/ttbd';
import { exportAdvancedExcel, exportSimpleExcel } from '../lib/excelExport';
import { sendSummaryReportEmail } from '../lib/googleWorkspace';
import { addSystemLog, recordProcessingReport } from '../lib/firestoreService';
import { formatHeartbeatAge, getEffectiveAgentStatus } from '../lib/agentStatus';

interface MonitoringAndReportsViewProps {
  mode:
    | 'overview'
    | 'statistics'
    | 'live_progress'
    | 'activity_logs'
    | 'error_logs'
    | 'history'
    | 'export';
  lang: LanguageCode;
  t: Record<string, string>;
  uid: string;
  userEmail: string;
  accessToken: string | null;
  onRequireToken: () => Promise<string | null>;
  sheets: SheetConfigDoc[];
  activeSheet: SheetConfigDoc | null;
  sheetRows: SheetRowRecord[];
  schedules: ScheduleDoc[];
  agents: AgentDoc[];
  logs: SystemLogDoc[];
  reports: ProcessingReportDoc[];
  processorState: {
    running: boolean;
    paused: boolean;
    currentRowNumber: number | null;
    cooldownSeconds: number;
    queueRows: number[];
  };
  onNavigate: (sec: 'sheets' | 'schedules' | 'agent' | 'live_progress') => void;
  onRequestConfirm: (conf: PendingConfirmation) => void;
}

export const MonitoringAndReportsView: React.FC<MonitoringAndReportsViewProps> = ({
  mode,
  lang,
  t,
  uid,
  userEmail,
  accessToken,
  onRequireToken,
  sheets,
  activeSheet,
  sheetRows,
  schedules,
  agents,
  logs,
  reports,
  processorState,
  onNavigate,
  onRequestConfirm,
}) => {
  const totals = sheets.reduce(
    (acc, s) => ({
      total: acc.total + s.totalRows,
      available: acc.available + s.availableCount,
      failed: acc.failed + s.failedCount,
      pending: acc.pending + s.pendingCount,
      verification: acc.verification + s.verificationCount,
      skipped: acc.skipped + s.skippedCount,
    }),
    { total: 0, available: 0, failed: 0, pending: 0, verification: 0, skipped: 0 }
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const missedSchedules = schedules.filter((s) => s.missedTask);
  const errorLogs = logs.filter((l) => l.level === 'error' || l.level === 'warning');
  const primaryAgent = agents[0] || null;
  const agentHealth = getEffectiveAgentStatus(primaryAgent, nowMs);

  const handleExportSimple = async () => {
    if (!activeSheet) return;
    exportSimpleExcel(activeSheet, sheetRows);
    await recordProcessingReport(uid, {
      sheetDocId: activeSheet.id,
      spreadsheetId: activeSheet.spreadsheetId,
      sheetTitle: activeSheet.sheetTitle,
      total: activeSheet.totalRows,
      available: activeSheet.availableCount,
      failed: activeSheet.failedCount,
      pending: activeSheet.pendingCount,
      verificationRequired: activeSheet.verificationCount,
      skipped: activeSheet.skippedCount,
      emailSent: false,
      exportFormat: 'simple_xlsx',
    });
    await addSystemLog(uid, 'info', 'report', `Exported Simple Excel report for "${activeSheet.sheetTitle}".`, activeSheet.id);
  };

  const handleExportAdvanced = async () => {
    if (!activeSheet) return;
    exportAdvancedExcel(activeSheet, sheetRows, logs);
    await recordProcessingReport(uid, {
      sheetDocId: activeSheet.id,
      spreadsheetId: activeSheet.spreadsheetId,
      sheetTitle: activeSheet.sheetTitle,
      total: activeSheet.totalRows,
      available: activeSheet.availableCount,
      failed: activeSheet.failedCount,
      pending: activeSheet.pendingCount,
      verificationRequired: activeSheet.verificationCount,
      skipped: activeSheet.skippedCount,
      emailSent: false,
      exportFormat: 'advanced_xlsx',
    });
    await addSystemLog(uid, 'info', 'report', `Exported Advanced 5-sheet Excel report for "${activeSheet.sheetTitle}".`, activeSheet.id);
  };

  const handleSendGmailSummary = () => {
    if (!activeSheet) return;
    onRequestConfirm({
      title: lang === 'bn' ? 'জিমেইল সামারি রিপোর্ট পাঠান' : 'Send Processing Summary Report via Gmail',
      description: `Send an email summary for "${activeSheet.sheetTitle}" to your registered admin address (${userEmail})?`,
      affectedSummary: [
        `Recipient: ${userEmail}`,
        `Total: ${activeSheet.totalRows} · Available: ${activeSheet.availableCount} · Failed: ${activeSheet.failedCount} · Pending: ${activeSheet.pendingCount}`,
      ],
      confirmLabel: lang === 'bn' ? 'ইমেইল পাঠান' : 'Send Email Report',
      onConfirm: async () => {
        const token = accessToken || (await onRequireToken());
        if (!token) return;
        const subject = `TTBD-G AI Processing Summary — ${activeSheet.sheetTitle}`;
        const body = [
          `TTBD-G AI Summary Report`,
          `Sheet: ${activeSheet.sheetTitle} (${activeSheet.tabName})`,
          `Spreadsheet ID: ${activeSheet.spreadsheetId}`,
          `Generated At: ${new Date().toISOString()}`,
          ``,
          `Total Accounts: ${activeSheet.totalRows}`,
          `Available: ${activeSheet.availableCount}`,
          `Failed / Error: ${activeSheet.failedCount}`,
          `Verification / Auth Required: ${activeSheet.verificationCount}`,
          `Duplicate - Skipped: ${activeSheet.skippedCount}`,
          `Pending: ${activeSheet.pendingCount}`,
          ``,
          `Security Note: Zero passwords or OAuth secrets are included or stored.`,
        ].join('\n');

        await sendSummaryReportEmail(userEmail, subject, body, token);
        await recordProcessingReport(uid, {
          sheetDocId: activeSheet.id,
          spreadsheetId: activeSheet.spreadsheetId,
          sheetTitle: activeSheet.sheetTitle,
          total: activeSheet.totalRows,
          available: activeSheet.availableCount,
          failed: activeSheet.failedCount,
          pending: activeSheet.pendingCount,
          verificationRequired: activeSheet.verificationCount,
          skipped: activeSheet.skippedCount,
          emailedTo: userEmail,
          emailSent: true,
          exportFormat: 'none',
        });
        await addSystemLog(uid, 'info', 'report', `Sent Gmail summary report to ${userEmail} for "${activeSheet.sheetTitle}".`, activeSheet.id);
      },
    });
  };

  if (mode === 'activity_logs' || mode === 'error_logs') {
    const list = mode === 'error_logs' ? errorLogs : logs;
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {mode === 'error_logs' ? t.error_logs : t.activity_logs}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              30-day retention · Passwords, OAuth secrets, and Gmail account records are strictly excluded.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">{list.length} entries</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pr-4 font-medium">Level</th>
                <th className="py-2.5 pr-4 font-medium">Category</th>
                <th className="py-2.5 pr-4 font-medium">Message</th>
                <th className="py-2.5 pr-4 font-medium">Row</th>
                <th className="py-2.5 font-medium">Retention Until</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {list.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-500 dark:text-slate-400">
                    No {mode === 'error_logs' ? 'error or warning' : 'activity'} logs recorded yet.
                  </td>
                </tr>
              ) : (
                list.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2.5 pr-4 text-xs font-semibold uppercase">
                      <span
                        className={
                          l.level === 'error'
                            ? 'text-red-700 dark:text-red-400'
                            : l.level === 'warning'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-blue-700 dark:text-blue-400'
                        }
                      >
                        {l.level}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-600 dark:text-slate-300">
                      {l.category}
                    </td>
                    <td className="py-2.5 pr-4 text-slate-800 dark:text-slate-200">{l.message}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-slate-500">
                      {l.rowIndex ?? '—'}
                    </td>
                    <td className="py-2.5 font-mono text-xs tabular-nums text-slate-500">
                      {l.expiresAt.slice(0, 10)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (mode === 'history' || mode === 'export') {
    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {lang === 'bn' ? 'এক্সেল এক্সপোর্ট এবং জিমেইল রিপোর্ট' : 'Excel Export & Summary Email Dispatch'}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {activeSheet
              ? `Active Sheet: ${activeSheet.sheetTitle} (${sheetRows.length} loaded rows in memory)`
              : 'Select and load a Google Sheet first to export its live records.'}
          </p>

          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              disabled={!activeSheet || sheetRows.length === 0}
              onClick={() => void handleExportSimple()}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Download className="h-4 w-4" />
              <span>{t.exportSimple}</span>
            </button>
            <button
              type="button"
              disabled={!activeSheet || sheetRows.length === 0}
              onClick={() => void handleExportAdvanced()}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-4 w-4" />
              <span>{t.exportAdvanced}</span>
            </button>
            <button
              type="button"
              disabled={!activeSheet}
              onClick={handleSendGmailSummary}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Mail className="h-4 w-4" />
              <span>{t.sendEmailSummary}</span>
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {t.history}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Sheet Title</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Total</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Available</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Failed</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Pending</th>
                  <th className="py-2.5 pr-4 font-medium">Format</th>
                  <th className="py-2.5 font-medium">Email Dispatch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {reports.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500 dark:text-slate-400">
                      No processing reports recorded yet.
                    </td>
                  </tr>
                ) : (
                  reports.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100">
                        {r.sheetTitle}
                      </td>
                      <td className="py-2.5 pr-4 text-right font-mono tabular-nums">{r.total}</td>
                      <td className="py-2.5 pr-4 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {r.available}
                      </td>
                      <td className="py-2.5 pr-4 text-right font-mono tabular-nums text-red-700 dark:text-red-400">
                        {r.failed}
                      </td>
                      <td className="py-2.5 pr-4 text-right font-mono tabular-nums">{r.pending}</td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-slate-600 dark:text-slate-300">
                        {r.exportFormat}
                      </td>
                      <td className="py-2.5 text-xs text-slate-600 dark:text-slate-300">
                        {r.emailSent ? `Sent to ${r.emailedTo || 'Admin'}` : 'Not emailed'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (mode === 'live_progress') {
    const processed = activeSheet ? activeSheet.totalRows - activeSheet.pendingCount : 0;
    const pct = activeSheet && activeSheet.totalRows > 0
      ? Math.round((processed / activeSheet.totalRows) * 100)
      : 0;

    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {t.live_progress}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {activeSheet
                  ? `${activeSheet.sheetTitle} (${activeSheet.tabName})`
                  : 'No active Google Sheet selected.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('sheets')}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800"
            >
              <Play className="h-4 w-4" />
              <span>Open Sheet Runner</span>
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
              <span>
                {processorState.running
                  ? processorState.paused
                    ? 'PAUSED'
                    : `PROCESSING ROW ${processorState.currentRowNumber ?? '—'}`
                  : 'IDLE'}
              </span>
              <span>{pct}% complete</span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-blue-700 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-2">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-xs text-slate-500">Queue Window (Max 2)</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-1">
                {processorState.queueRows.length > 0 ? processorState.queueRows.join(', ') : 'Empty'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-xs text-slate-500">10s Interval Cooldown</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-1">
                {processorState.cooldownSeconds}s
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-xs text-slate-500">Available</div>
              <div className="text-base font-semibold font-mono tabular-nums text-emerald-700 dark:text-emerald-400 mt-1">
                {activeSheet?.availableCount ?? 0}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5">
              <div className="text-xs text-slate-500">Pending</div>
              <div className="text-base font-semibold font-mono tabular-nums mt-1">
                {activeSheet?.pendingCount ?? 0}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Overview or Statistics
  return (
    <div className="space-y-6">
      {missedSchedules.length > 0 && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-sm text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <span>
              {missedSchedules.length} missed schedule(s) waiting for Admin Approval before resuming.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('schedules')}
            className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-amber-700 text-white hover:bg-amber-800 whitespace-nowrap"
          >
            Review Schedules
          </button>
        </div>
      )}

      {/* KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.totalAccounts}</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {totals.total}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.availableAccounts}</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {totals.available}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.failedAccounts}</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-red-700 dark:text-red-400">
            {totals.failed}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.verificationAccounts}</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {totals.verification}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.skippedAccounts}</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {totals.skipped}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-1">
          <div className="text-xs text-slate-500 dark:text-slate-400">{t.pendingAccounts}</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-blue-700 dark:text-blue-400">
            {totals.pending}
          </div>
        </div>
      </div>

      {/* Two-Column Operations Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {lang === 'bn' ? 'লোকাল এজেন্ট অবস্থা' : 'Local Agent Health'}
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('agent')}
              className="text-xs font-medium text-blue-700 dark:text-blue-400 hover:underline"
            >
              Manage Agent
            </button>
          </div>
          {primaryAgent ? (
            <div className="space-y-3 text-sm">
              <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500">Instance</span>
                <span className="font-medium text-slate-900 dark:text-slate-100">
                  {primaryAgent.name} ({primaryAgent.hostname})
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500">Status</span>
                <span
                  className={`font-mono uppercase font-semibold ${
                    agentHealth.effectiveStatus === 'running'
                      ? 'text-blue-700 dark:text-blue-400'
                      : agentHealth.effectiveStatus === 'online'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-red-700 dark:text-red-400'
                  }`}
                >
                  {agentHealth.effectiveStatus} ({formatHeartbeatAge(agentHealth.secondsSinceHeartbeat)})
                </span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-slate-100 dark:border-slate-800">
                <span className="text-slate-500">CPU / RAM</span>
                <span className="font-mono tabular-nums">
                  {agentHealth.isConnected
                    ? `${primaryAgent.cpuPercent}% CPU · ${primaryAgent.ramPercent}% RAM`
                    : 'Agent disconnected'}
                </span>
              </div>
              <div className="flex justify-between py-1.5">
                <span className="text-slate-500">Cent Browser</span>
                <span className="font-medium">
                  {agentHealth.isConnected ? primaryAgent.centBrowserStatus : 'offline'}
                </span>
              </div>
            </div>
          ) : (
            <div className="py-6 text-sm text-slate-500 dark:text-slate-400 space-y-3">
              <p>No Windows Local Agent registered yet.</p>
              <button
                type="button"
                onClick={() => onNavigate('agent')}
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
              >
                Setup Local Agent
              </button>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {lang === 'bn' ? 'সাম্প্রতিক কার্যক্রম' : 'Recent Activity'}
            </h3>
            <span className="inline-flex items-center gap-1 text-xs text-slate-500">
              <ShieldAlert className="h-3.5 w-3.5" />
              <span>Zero-Password Logs</span>
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
            {logs.length === 0 ? (
              <div className="py-6 text-slate-500 dark:text-slate-400">
                Activity events will appear here as you validate sheets and run tasks.
              </div>
            ) : (
              logs.slice(0, 5).map((l) => (
                <div key={l.id} className="py-2.5 flex items-start justify-between gap-3">
                  <span className="text-slate-800 dark:text-slate-200 text-xs leading-relaxed">
                    {l.message}
                  </span>
                  <span className="font-mono text-[11px] uppercase text-slate-400 shrink-0">
                    {l.category}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
