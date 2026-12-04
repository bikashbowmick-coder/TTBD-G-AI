import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  Check,
  Copy,
  Cpu,
  Download,
  Globe,
  HardDrive,
  KeyRound,
  Monitor,
  Pause,
  Play,
  Plus,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  AgentDoc,
  LanguageCode,
  ScheduleDoc,
  SheetConfigDoc,
  SheetRowRecord,
} from '../types/ttbd';
import {
  addSystemLog,
  removeSchedule,
  saveSchedule,
  upsertAgent,
} from '../lib/firestoreService';
import { downloadTextFile, generateWindowsAgentPython } from '../lib/localAgentGenerator';
import { formatHeartbeatAge, getEffectiveAgentStatus } from '../lib/agentStatus';
import { auth, getAccessToken } from '../lib/firebase';

interface AutomationViewProps {
  mode: 'schedules' | 'agent' | 'profiles';
  lang: LanguageCode;
  t: Record<string, string>;
  uid: string;
  sheets: SheetConfigDoc[];
  schedules: ScheduleDoc[];
  agents: AgentDoc[];
  sheetRows: SheetRowRecord[];
  activeSheet: SheetConfigDoc | null;
}

export const AutomationView: React.FC<AutomationViewProps> = ({
  mode,
  lang,
  t,
  uid,
  sheets,
  schedules,
  agents,
  sheetRows,
  activeSheet,
}) => {
  const [schName, setSchName] = useState('Regular Account Sync');
  const [schSheetId, setSchSheetId] = useState(sheets[0]?.id || '');
  const [schInterval, setSchInterval] = useState(30);
  const [savingSch, setSavingSch] = useState(false);

  const [agentName, setAgentName] = useState('Windows-Cent-Agent-01');
  const [hostname, setHostname] = useState('WORKSTATION-WIN11');
  const [busyAgent, setBusyAgent] = useState(false);
  const [viewError, setViewError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairCopied, setPairCopied] = useState(false);

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const primaryAgent = agents[0] || null;
  const agentHealth = useMemo(
    () => getEffectiveAgentStatus(primaryAgent, nowMs),
    [primaryAgent, nowMs]
  );

  const browserProfiles = useMemo(() => {
    const map = new Map<string, { profile: string; count: number; statuses: string[] }>();
    for (const r of sheetRows) {
      const p = r.browserProfileName || 'Default';
      const cur = map.get(p) || { profile: p, count: 0, statuses: [] };
      cur.count += 1;
      if (!cur.statuses.includes(String(r.status))) {
        cur.statuses.push(String(r.status));
      }
      map.set(p, cur);
    }
    return Array.from(map.values());
  }, [sheetRows]);

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setViewError(null);
    const targetSheet = sheets.find((s) => s.id === (schSheetId || sheets[0]?.id));
    if (!targetSheet) return;
    setSavingSch(true);
    try {
      const nextRunAt = new Date(Date.now() + schInterval * 60 * 1000).toISOString();
      await saveSchedule(uid, {
        sheetDocId: targetSheet.id,
        spreadsheetId: targetSheet.spreadsheetId,
        sheetTitle: targetSheet.sheetTitle,
        name: schName.trim() || 'Scheduled Check',
        intervalMinutes: schInterval,
        enabled: true,
        missedTask: false,
        missedApproved: false,
        nextRunAt,
      });
      await addSystemLog(
        uid,
        'info',
        'schedule',
        `Created schedule "${schName}" (${schInterval} min) for "${targetSheet.sheetTitle}".`,
        targetSheet.id
      );
      setSchName('Regular Account Sync');
    } catch (err) {
      setViewError(err instanceof Error ? err.message : 'Failed to save schedule.');
    } finally {
      setSavingSch(false);
    }
  };

  const handleToggleSchedule = async (s: ScheduleDoc) => {
    await saveSchedule(
      uid,
      {
        sheetDocId: s.sheetDocId,
        spreadsheetId: s.spreadsheetId,
        sheetTitle: s.sheetTitle,
        name: s.name,
        intervalMinutes: s.intervalMinutes,
        enabled: !s.enabled,
        missedTask: s.missedTask,
        missedApproved: s.missedApproved,
        nextRunAt: s.nextRunAt,
        lastRunAt: s.lastRunAt,
      },
      s.id
    );
    await addSystemLog(
      uid,
      'info',
      'schedule',
      `${!s.enabled ? 'Enabled' : 'Paused'} schedule "${s.name}".`,
      s.sheetDocId
    );
  };

  const handleSimulateMissedTask = async (s: ScheduleDoc) => {
    await saveSchedule(
      uid,
      {
        sheetDocId: s.sheetDocId,
        spreadsheetId: s.spreadsheetId,
        sheetTitle: s.sheetTitle,
        name: s.name,
        intervalMinutes: s.intervalMinutes,
        enabled: false,
        missedTask: true,
        missedApproved: false,
        nextRunAt: s.nextRunAt,
        lastRunAt: s.lastRunAt,
      },
      s.id
    );
    await addSystemLog(
      uid,
      'warning',
      'schedule',
      `Schedule "${s.name}" flagged as Missed Task while PC was offline. Awaiting Admin Approval.`,
      s.sheetDocId
    );
  };

  const handleApproveMissedTask = async (s: ScheduleDoc, resume: boolean) => {
    await saveSchedule(
      uid,
      {
        sheetDocId: s.sheetDocId,
        spreadsheetId: s.spreadsheetId,
        sheetTitle: s.sheetTitle,
        name: s.name,
        intervalMinutes: s.intervalMinutes,
        enabled: resume,
        missedTask: false,
        missedApproved: resume,
        nextRunAt: new Date(Date.now() + s.intervalMinutes * 60 * 1000).toISOString(),
        lastRunAt: s.lastRunAt,
      },
      s.id
    );
    await addSystemLog(
      uid,
      'info',
      'schedule',
      resume
        ? `Admin approved and resumed missed schedule "${s.name}".`
        : `Admin dismissed missed schedule alert for "${s.name}".`,
      s.sheetDocId
    );
  };

  const handleRegisterOrHeartbeatAgent = async (
    nextStatus: AgentDoc['status'] = 'offline',
    isDashboardCommand = false
  ) => {
    setBusyAgent(true);
    setViewError(null);
    try {
      if (isDashboardCommand && (nextStatus === 'running' || nextStatus === 'paused') && !agentHealth.isConnected) {
        setViewError(
          lang === 'bn'
            ? 'Windows Local Agent সংযুক্ত নয়। CMD-তে python ttbd_local_agent.py চালু করুন।'
            : 'Windows Local Agent is not connected (no live heartbeat). Run "python ttbd_local_agent.py" in Windows CMD first.'
        );
        return;
      }

      await upsertAgent(
        uid,
        {
          name: primaryAgent?.name || agentName.trim() || 'Windows-Cent-Agent-01',
          hostname: primaryAgent?.hostname || hostname.trim() || 'WORKSTATION-WIN11',
          osVersion: primaryAgent?.osVersion || 'Windows 11 Pro (x64)',
          agentVersion: primaryAgent?.agentVersion || '1.1.0',
          status: nextStatus,
          centBrowserStatus: nextStatus === 'running' ? 'running' : 'ready',
          internetStatus: navigator.onLine ? 'connected' : 'offline',
          cpuPercent: nextStatus === 'offline' ? 0 : primaryAgent?.cpuPercent ?? 0,
          ramPercent: nextStatus === 'offline' ? 0 : primaryAgent?.ramPercent ?? 0,
          runningSeconds: primaryAgent?.runningSeconds || 0,
          activeSheetId: activeSheet?.spreadsheetId || primaryAgent?.activeSheetId || '',
          currentRow: primaryAgent?.currentRow || 2,
          queueSize: nextStatus === 'running' ? 2 : 0,
          ...(nextStatus === 'offline' || !isDashboardCommand
            ? {}
            : { lastHeartbeatAt: primaryAgent?.lastHeartbeatAt }),
        },
        primaryAgent?.id || `agent_${uid.slice(0, 24)}`
      );
      await addSystemLog(
        uid,
        'info',
        'agent',
        `Local Agent "${primaryAgent?.name || agentName}" state changed to ${nextStatus}.`
      );
    } catch (err) {
      setViewError(err instanceof Error ? err.message : 'Failed to update Local Agent state.');
    } finally {
      setBusyAgent(false);
    }
  };

  const handleDownloadPythonAgent = () => {
    const code = generateWindowsAgentPython({
      spreadsheetId: activeSheet?.spreadsheetId || '',
      tabName: activeSheet?.tabName || 'Sheet1',
      ownerUid: uid,
      agentId: primaryAgent?.id || `agent_${uid.slice(0, 24)}`,
      agentName: primaryAgent?.name || agentName.trim() || 'Windows-Cent-Agent-01',
    });
    downloadTextFile('ttbd_local_agent.py', code);
  };

  const handleDownloadRequirements = () => {
    const reqs = [
      'apscheduler>=3.10.4',
      'google-api-python-client>=2.140.0',
      'google-auth-oauthlib>=1.2.1',
      'psutil>=6.0.0',
      'requests>=2.31.0',
    ].join('\n');
    downloadTextFile('requirements.txt', reqs);
  };

  const handleGeneratePairCode = async () => {
    setViewError(null);
    setPairCopied(false);
    try {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        setViewError('Please sign in first to generate a Quick Pair Code.');
        return;
      }
      const fbToken = await currentUser.getIdToken(true);
      const googleToken = getAccessToken();
      const payload = JSON.stringify({
        f: fbToken,
        ...(googleToken ? { g: googleToken } : {}),
      });
      const base64 = btoa(payload).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      setPairCode(base64);
    } catch (err) {
      setViewError(err instanceof Error ? err.message : 'Failed to generate Quick Pair Code.');
    }
  };

  const handleCopyPairCode = async () => {
    if (!pairCode) return;
    await navigator.clipboard.writeText(pairCode);
    setPairCopied(true);
    window.setTimeout(() => setPairCopied(false), 2500);
  };

  if (mode === 'schedules') {
    return (
      <div className="space-y-6">
        {viewError && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
            {viewError}
          </div>
        )}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {lang === 'bn' ? 'অটোমেশন শিডিউল তৈরি করুন' : 'Create Sheet Automation Schedule'}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {lang === 'bn'
              ? 'প্রতিটি অনুমোদিত গুগল শিটের জন্য আলাদা চেক ইন্টারভ্যাল নির্ধারণ করুন। পিসি বন্ধ থাকলে মিসড টাস্ক অ্যাডমিন অনুমোদন ছাড়া চালু হবে না।'
              : 'Configure custom APScheduler intervals per approved Google Sheet. Missed runs while offline require explicit Admin Approval before resuming.'}
          </p>

          <form onSubmit={handleCreateSchedule} className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <input
              type="text"
              value={schName}
              onChange={(e) => setSchName(e.target.value)}
              placeholder="Schedule name"
              required
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <select
              value={schSheetId || sheets[0]?.id || ''}
              onChange={(e) => setSchSheetId(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              disabled={sheets.length === 0}
            >
              {sheets.length === 0 ? (
                <option value="">No approved sheets</option>
              ) : (
                sheets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.sheetTitle}
                  </option>
                ))
              )}
            </select>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={10080}
                value={schInterval}
                onChange={(e) => setSchInterval(Number(e.target.value) || 30)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono tabular-nums"
              />
              <span className="text-xs text-slate-500 whitespace-nowrap">min</span>
            </div>
            <button
              type="submit"
              disabled={savingSch || sheets.length === 0}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Plus className="h-4 w-4" />
              <span>{savingSch ? 'Saving...' : 'Add Schedule'}</span>
            </button>
          </form>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {lang === 'bn' ? 'সক্রিয় ও মিসড শিডিউল' : 'Configured Schedules'}
          </h3>
          {schedules.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
              No schedules configured yet. Add an approved Google Sheet first, then create a schedule above.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {schedules.map((s) => (
                <div key={s.id} className="py-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
                        <CalendarClock className="h-4 w-4 text-slate-400" />
                        <span>{s.name}</span>
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                        {s.sheetTitle} · Every {s.intervalMinutes} min ·{' '}
                        {s.enabled ? 'Active' : 'Paused'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleSchedule(s)}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        {s.enabled ? 'Pause' : 'Enable'}
                      </button>
                      {!s.missedTask && (
                        <button
                          type="button"
                          onClick={() => void handleSimulateMissedTask(s)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30"
                        >
                          Test Missed Task Gate
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void removeSchedule(s.id)}
                        className="p-1.5 text-slate-400 hover:text-red-600"
                        aria-label="Delete schedule"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {s.missedTask && (
                    <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs text-amber-800 dark:text-amber-200">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        <span>{t.missedScheduleTitle}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleApproveMissedTask(s, true)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg bg-amber-700 text-white hover:bg-amber-800"
                        >
                          {t.approveResume}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleApproveMissedTask(s, false)}
                          className="px-3 py-1.5 text-xs font-medium rounded-lg border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200"
                        >
                          {t.dismissMissed}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (mode === 'profiles') {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
            {lang === 'bn' ? 'Cent Browser প্রোফাইলসমূহ' : 'Cent Browser Profiles (From Column F)'}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            {lang === 'bn'
              ? 'সক্রিয় গুগল শিটের Column F থেকে ব্রাউজার প্রোফাইল নাম পড়া হয়। লোকাল এজেন্ট --profile-directory ফ্ল্যাগ দিয়ে Cent Browser চালু করে।'
              : 'Derived in memory from Column F (Browser Profile Name) of the currently loaded Google Sheet. The Windows Local Agent launches Cent Browser with --profile-directory.'}
          </p>
        </div>

        {browserProfiles.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
            Load a Google Sheet in Account Management → Google Sheets to inspect its Browser Profile assignments.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Profile Directory</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Assigned Accounts</th>
                  <th className="py-2.5 font-medium">Observed Statuses</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {browserProfiles.map((p) => (
                  <tr key={p.profile}>
                    <td className="py-3 pr-4 font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                      {p.profile}
                    </td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums">{p.count}</td>
                    <td className="py-3 text-xs text-slate-600 dark:text-slate-300">
                      {p.statuses.join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  // mode === 'agent'
  return (
    <div className="space-y-6">
      {viewError && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
          {viewError}
        </div>
      )}
      {/* Agent Health Telemetry */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {lang === 'bn' ? 'উইন্ডোজ লোকাল এজেন্ট নিয়ন্ত্রণ' : 'Windows Local Agent Control & Telemetry'}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              {primaryAgent
                ? `${primaryAgent.name} (${primaryAgent.hostname}) · ${primaryAgent.osVersion}`
                : 'Register your Windows workstation agent or download the Python APScheduler bundle below.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!primaryAgent ? (
              <button
                type="button"
                disabled={busyAgent}
                onClick={() => void handleRegisterOrHeartbeatAgent('offline', false)}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50"
              >
                <Monitor className="h-4 w-4" />
                <span>Register Local Agent</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={busyAgent}
                  onClick={() => void handleRegisterOrHeartbeatAgent('running', true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{t.startProcessing}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAgent}
                  onClick={() => void handleRegisterOrHeartbeatAgent('paused', true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>{t.pauseProcessing}</span>
                </button>
                <button
                  type="button"
                  disabled={busyAgent}
                  onClick={() => void handleRegisterOrHeartbeatAgent('offline', true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
                >
                  <Square className="h-3.5 w-3.5" />
                  <span>{t.stopProcessing}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {!primaryAgent && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <input
              type="text"
              value={agentName}
              onChange={(e) => setAgentName(e.target.value)}
              placeholder="Agent Name"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
            />
            <input
              type="text"
              value={hostname}
              onChange={(e) => setHostname(e.target.value)}
              placeholder="Windows Hostname"
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono"
            />
          </div>
        )}

        {primaryAgent && (
          <div className="space-y-4 pt-2">
            {!agentHealth.isConnected && (
              <div className="rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <span>
                  {lang === 'bn'
                    ? 'লোকাল এজেন্ট সংযুক্ত নয় (কোনো লাইভ হার্টবিট নেই)। নিচ থেকে নতুন ttbd_local_agent.py ডাউনলোড করে CMD-তে চালান।'
                    : 'Windows Local Agent is offline (no live heartbeat received within 45s). Download the updated ttbd_local_agent.py below and run it in CMD to connect.'}
                </span>
                <span className="font-mono text-[11px]">
                  Last heartbeat: {formatHeartbeatAge(agentHealth.secondsSinceHeartbeat)}
                </span>
              </div>
            )}

            <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5" />
                  <span>Agent State</span>
                </div>
                <div
                  className={`text-sm font-semibold uppercase ${
                    agentHealth.effectiveStatus === 'running'
                      ? 'text-blue-700 dark:text-blue-400'
                      : agentHealth.effectiveStatus === 'online'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : agentHealth.effectiveStatus === 'offline'
                          ? 'text-red-700 dark:text-red-400'
                          : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {agentHealth.effectiveStatus}
                </div>
                <div className="text-[11px] font-mono text-slate-500">
                  {formatHeartbeatAge(agentHealth.secondsSinceHeartbeat)}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <Cpu className="h-3.5 w-3.5" />
                  <span>CPU Usage</span>
                </div>
                <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {agentHealth.isConnected ? `${primaryAgent.cpuPercent}%` : '—'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <HardDrive className="h-3.5 w-3.5" />
                  <span>RAM Usage</span>
                </div>
                <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {agentHealth.isConnected ? `${primaryAgent.ramPercent}%` : '—'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-xs text-slate-500 flex items-center gap-1.5">
                  <Globe className="h-3.5 w-3.5" />
                  <span>Internet</span>
                </div>
                <div
                  className={`text-sm font-semibold ${
                    agentHealth.isConnected
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {agentHealth.isConnected ? primaryAgent.internetStatus : 'disconnected'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-xs text-slate-500">Cent Browser</div>
                <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {agentHealth.isConnected ? primaryAgent.centBrowserStatus : 'offline'}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 space-y-1">
                <div className="text-xs text-slate-500">Queue (Max 2)</div>
                <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {agentHealth.isConnected
                    ? `${primaryAgent.queueSize} / 2 · Row ${primaryAgent.currentRow}`
                    : '0 / 2 · Idle'}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Windows Local Agent Bundle Download */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {lang === 'bn'
                ? 'Windows Local Agent প্যাকেজ (Python + APScheduler + Cent Browser)'
                : 'Windows Local Agent Package (Python + APScheduler + Cent Browser)'}
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Includes sequential queue (max 2 queued, 10s interval), disjoint password-free Google Sheets API reads, Cent Browser `--profile-directory` launcher, and offline recovery sync (`pending_sync_queue.json`).
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleGeneratePairCode()}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <KeyRound className="h-4 w-4" />
              <span>Get Quick Pair Code</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadPythonAgent}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 whitespace-nowrap"
            >
              <Download className="h-4 w-4" />
              <span>{t.downloadAgentBtn}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadRequirements}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Download className="h-4 w-4" />
              <span>requirements.txt</span>
            </button>
          </div>
        </div>

        {pairCode && (
          <div className="rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                1-Hour Quick Pair Code (In-Memory Only — Paste into CMD if you don&apos;t have credentials.json)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyPairCode()}
                  className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800"
                >
                  {pairCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{pairCopied ? 'Copied' : 'Copy Code'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPairCode(null)}
                  className="text-xs text-slate-500 hover:underline"
                >
                  Hide
                </button>
              </div>
            </div>
            <input
              type="password"
              readOnly
              value={pairCode}
              aria-label="Quick Pair Code"
              className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-xs font-mono"
            />
          </div>
        )}

        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 text-xs font-mono text-slate-700 dark:text-slate-300 space-y-1">
          <div>1. Download the latest ttbd_local_agent.py and requirements.txt above</div>
          <div>2. Run: pip install -r requirements.txt</div>
          <div>3. Run: python ttbd_local_agent.py (uses credentials.json if present, or paste the Quick Pair Code above)</div>
        </div>
      </div>
    </div>
  );
};
