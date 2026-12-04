import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  KeyRound,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  AccountStatus,
  LanguageCode,
  OAuthMetadataDoc,
  PendingConfirmation,
  SheetConfigDoc,
  SheetRowRecord,
} from '../types/ttbd';
import {
  createFormattedSpreadsheet,
  extractSpreadsheetId,
  fetchGmailProfile,
  fetchSheetRowsSecurely,
  fetchSpreadsheetMeta,
  FIXED_HEADERS,
  type GmailProfileSummary,
  type HeaderValidationResult,
  initializeFixedHeaders,
  type SpreadsheetMeta,
  summarizeRows,
  updateSheetRowStatus,
  validateSheetHeaders,
} from '../lib/googleWorkspace';
import {
  addSystemLog,
  removeSheetConfig,
  upsertOAuthMetadata,
  upsertSheetConfig,
} from '../lib/firestoreService';
import { StatusLabel } from './StatusLabel';

interface SheetsAndOAuthViewProps {
  mode: 'sheets' | 'oauth';
  lang: LanguageCode;
  t: Record<string, string>;
  uid: string;
  userEmail: string;
  accessToken: string | null;
  onRequireToken: () => Promise<string | null>;
  sheets: SheetConfigDoc[];
  selectedSheetId: string | null;
  onSelectSheet: (sheetDocId: string) => void;
  sheetRows: SheetRowRecord[];
  onSetSheetRows: React.Dispatch<React.SetStateAction<SheetRowRecord[]>>;
  oauthMeta: OAuthMetadataDoc[];
  onRequestConfirm: (conf: PendingConfirmation) => void;
  // Live processor hooks passed from App
  processorState: {
    running: boolean;
    paused: boolean;
    currentRowNumber: number | null;
    cooldownSeconds: number;
    queueRows: number[];
  };
  onStartProcessing: (sheet: SheetConfigDoc, rows: SheetRowRecord[]) => void;
  onPauseProcessing: () => void;
  onResumeProcessing: () => void;
  onStopProcessing: () => void;
  onSkipCurrent: () => void;
  onRetryFailed: (sheet: SheetConfigDoc, rows: SheetRowRecord[]) => void;
}

export const SheetsAndOAuthView: React.FC<SheetsAndOAuthViewProps> = ({
  mode,
  lang,
  t,
  uid,
  userEmail,
  accessToken,
  onRequireToken,
  sheets,
  selectedSheetId,
  onSelectSheet,
  sheetRows,
  onSetSheetRows,
  oauthMeta,
  onRequestConfirm,
  processorState,
  onStartProcessing,
  onPauseProcessing,
  onResumeProcessing,
  onStopProcessing,
  onSkipCurrent,
  onRetryFailed,
}) => {
  const [sheetInput, setSheetInput] = useState('');
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [metaPreview, setMetaPreview] = useState<SpreadsheetMeta | null>(null);
  const [selectedTab, setSelectedTab] = useState('');
  const [headerValidation, setHeaderValidation] = useState<HeaderValidationResult | null>(null);
  const [previewRows, setPreviewRows] = useState<SheetRowRecord[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [rowSearch, setRowSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loadingRows, setLoadingRows] = useState(false);

  const [gmailProfile, setGmailProfile] = useState<GmailProfileSummary | null>(null);
  const [checkingGmail, setCheckingGmail] = useState(false);

  const activeSheet = useMemo(
    () => sheets.find((s) => s.id === selectedSheetId) || sheets[0] || null,
    [sheets, selectedSheetId]
  );

  const filteredRows = useMemo(() => {
    return sheetRows.filter((r) => {
      const matchesSearch =
        !rowSearch.trim() ||
        r.email.toLowerCase().includes(rowSearch.toLowerCase()) ||
        r.browserProfileName.toLowerCase().includes(rowSearch.toLowerCase()) ||
        r.remarks.toLowerCase().includes(rowSearch.toLowerCase());
      const matchesStatus = statusFilter === 'ALL' || r.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [sheetRows, rowSearch, statusFilter]);

  const handleValidateSheet = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setStatusMessage(null);
    setMetaPreview(null);
    setHeaderValidation(null);
    setPreviewRows([]);

    try {
      const spreadsheetId = extractSpreadsheetId(sheetInput);
      const token = accessToken || (await onRequireToken());
      if (!token) return;

      setLoadingMeta(true);
      const meta = await fetchSpreadsheetMeta(spreadsheetId, token);
      const firstTab = meta.tabs[0]?.title || 'Sheet1';
      setMetaPreview(meta);
      setSelectedTab(firstTab);

      const hdrCheck = await validateSheetHeaders(spreadsheetId, firstTab, token);
      setHeaderValidation(hdrCheck);

      if (hdrCheck.valid) {
        const rows = await fetchSheetRowsSecurely(spreadsheetId, firstTab, token);
        setPreviewRows(rows);
        await addSystemLog(
          uid,
          'info',
          'sheet',
          `Validated headers for Google Sheet "${meta.title}" (${rows.length} rows previewed).`
        );
      } else {
        await addSystemLog(
          uid,
          'warning',
          'sheet',
          `Header validation failed for Sheet ID ${spreadsheetId}: ${hdrCheck.missingOrMismatched.join('; ')}`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to validate Google Sheet.');
    } finally {
      setLoadingMeta(false);
    }
  };

  const handleChangeTab = async (newTab: string) => {
    if (!metaPreview) return;
    setSelectedTab(newTab);
    setErrorMsg(null);
    try {
      const token = accessToken || (await onRequireToken());
      if (!token) return;
      setLoadingMeta(true);
      const hdrCheck = await validateSheetHeaders(metaPreview.spreadsheetId, newTab, token);
      setHeaderValidation(hdrCheck);
      if (hdrCheck.valid) {
        const rows = await fetchSheetRowsSecurely(metaPreview.spreadsheetId, newTab, token);
        setPreviewRows(rows);
      } else {
        setPreviewRows([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load selected tab.');
    } finally {
      setLoadingMeta(false);
    }
  };

  const handleApproveSheet = async () => {
    if (!metaPreview || !headerValidation?.valid) return;
    setErrorMsg(null);
    try {
      const summary = summarizeRows(previewRows);
      const docId = await upsertSheetConfig(uid, {
        spreadsheetId: metaPreview.spreadsheetId,
        sheetTitle: metaPreview.title,
        tabName: selectedTab,
        headerValidated: true,
        approved: true,
        status: 'active',
        checkIntervalMinutes: 30,
        ...summary,
      });
      await addSystemLog(
        uid,
        'info',
        'sheet',
        `Admin approved and activated Google Sheet "${metaPreview.title}" (${selectedTab}).`,
        docId
      );
      onSelectSheet(docId);
      onSetSheetRows(previewRows);
      setStatusMessage(
        lang === 'bn'
          ? 'গুগল শিট অনুমোদিত ও সক্রিয় হয়েছে।'
          : 'Google Sheet approved and activated for processing.'
      );
      setMetaPreview(null);
      setHeaderValidation(null);
      setPreviewRows([]);
      setSheetInput('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save sheet configuration.');
    }
  };

  const handleLoadActiveSheetRows = async (sheet: SheetConfigDoc) => {
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const token = accessToken || (await onRequireToken());
      if (!token) return;
      setLoadingRows(true);
      onSelectSheet(sheet.id);
      const rows = await fetchSheetRowsSecurely(sheet.spreadsheetId, sheet.tabName, token);
      onSetSheetRows(rows);
      const summary = summarizeRows(rows);
      await upsertSheetConfig(
        uid,
        {
          spreadsheetId: sheet.spreadsheetId,
          sheetTitle: sheet.sheetTitle,
          tabName: sheet.tabName,
          headerValidated: sheet.headerValidated,
          approved: sheet.approved,
          status: sheet.status,
          checkIntervalMinutes: sheet.checkIntervalMinutes,
          ...summary,
          lastProcessedAt: sheet.lastProcessedAt,
        },
        sheet.id
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to fetch sheet rows.');
    } finally {
      setLoadingRows(false);
    }
  };

  const handleUpdateSingleRow = (row: SheetRowRecord, nextStatus: AccountStatus, remarks: string) => {
    if (!activeSheet) return;
    onRequestConfirm({
      title: lang === 'bn' ? 'গুগল শিট সারি আপডেট নিশ্চিত করুন' : 'Confirm Google Sheet Row Update',
      description:
        lang === 'bn'
          ? `আপনি কি "${activeSheet.sheetTitle}" (${activeSheet.tabName}) এর Row ${row.rowNumber} আপডেট করতে চান?`
          : `Write updated status and checked date to Row ${row.rowNumber} in "${activeSheet.sheetTitle}" (${activeSheet.tabName})?`,
      affectedSummary: [
        `Row ${row.rowNumber}: ${row.email}`,
        `New Status (C${row.rowNumber}): ${nextStatus}`,
        `Remarks (D${row.rowNumber}): ${remarks}`,
      ],
      confirmLabel: lang === 'bn' ? 'শিট আপডেট করুন' : 'Update Google Sheet',
      onConfirm: async () => {
        const token = accessToken || (await onRequireToken());
        if (!token) return;
        const checkedDate = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
        await updateSheetRowStatus(
          activeSheet.spreadsheetId,
          activeSheet.tabName,
          row.rowNumber,
          nextStatus,
          remarks,
          checkedDate,
          token
        );
        const updatedRows = sheetRows.map((r) =>
          r.rowNumber === row.rowNumber
            ? { ...r, status: nextStatus, remarks, checkedDate }
            : r
        );
        onSetSheetRows(updatedRows);
        const summary = summarizeRows(updatedRows);
        await upsertSheetConfig(
          uid,
          {
            spreadsheetId: activeSheet.spreadsheetId,
            sheetTitle: activeSheet.sheetTitle,
            tabName: activeSheet.tabName,
            headerValidated: activeSheet.headerValidated,
            approved: activeSheet.approved,
            status: activeSheet.status,
            checkIntervalMinutes: activeSheet.checkIntervalMinutes,
            ...summary,
            lastProcessedAt: new Date().toISOString(),
          },
          activeSheet.id
        );
        await addSystemLog(
          uid,
          nextStatus === 'Error' ? 'error' : 'info',
          'sheet',
          `Updated Row ${row.rowNumber} in "${activeSheet.sheetTitle}" to "${nextStatus}".`,
          activeSheet.id,
          row.rowNumber
        );
      },
    });
  };

  const handleVerifyGmailOAuth = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const token = accessToken || (await onRequireToken());
      if (!token) return;
      setCheckingGmail(true);
      const profile = await fetchGmailProfile(token);
      setGmailProfile(profile);
      await upsertOAuthMetadata(
        uid,
        profile.emailAddress,
        'spreadsheets, gmail.readonly, gmail.send',
        'active'
      );
      await addSystemLog(
        uid,
        'info',
        'oauth',
        `Verified Google Workspace OAuth authorization for ${profile.emailAddress}.`
      );
      setStatusMessage(
        lang === 'bn'
          ? `OAuth অনুমোদন যাচাইকৃত: ${profile.emailAddress}`
          : `OAuth authorization verified for ${profile.emailAddress}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to verify Gmail OAuth status.');
    } finally {
      setCheckingGmail(false);
    }
  };

  if (mode === 'oauth') {
    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {lang === 'bn' ? 'OAuth অনুমোদন পরিচালনা' : 'Google Workspace OAuth Management'}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                {lang === 'bn'
                  ? 'টোকেন শুধুমাত্র ব্রাউজার মেমরিতে সংরক্ষিত থাকে। কোনো পাসওয়ার্ড বা র টোকেন ডেটাবেসে রাখা হয় না।'
                  : 'Access tokens remain strictly in memory for this session. Zero passwords or raw OAuth tokens are stored in Firestore.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleVerifyGmailOAuth}
              disabled={checkingGmail}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>{checkingGmail ? 'Verifying...' : 'Verify Gmail & Sheets OAuth'}</span>
            </button>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}
          {statusMessage && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-700 dark:text-emerald-300">
              {statusMessage}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">Token Custody</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {accessToken ? 'Active (In-Memory Only)' : 'Re-authorization Required'}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Never persisted to localStorage or Firestore
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">Authorized Account</div>
              <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {gmailProfile?.emailAddress || userEmail}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {gmailProfile
                  ? `${gmailProfile.messagesTotal.toLocaleString()} msgs · ${gmailProfile.threadsTotal.toLocaleString()} threads`
                  : 'Click Verify to inspect live Gmail profile'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-4 space-y-1">
              <div className="text-xs text-slate-500 dark:text-slate-400">Minimum Scopes</div>
              <div className="text-xs font-mono text-slate-800 dark:text-slate-200 break-all">
                spreadsheets · gmail.readonly · gmail.send
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400">
                Least-privilege Workspace permissions
              </div>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {lang === 'bn' ? 'OAuth মেটাডাটা এবং স্ট্যাটাস নীতি' : 'OAuth Authorization Metadata & Status Accuracy Policy'}
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            {lang === 'bn'
              ? 'সিস্টেম কখনোই অনুমান করে Login Failed বা Account Not Found দেখায় না। CAPTCHA, OTP বা 2-Step Verification আসলে এজেন্ট থেমে Verification Required রিপোর্ট করে।'
              : 'TTBD-G AI never guesses Login Failed or Account Not Found from failed probes. Accounts without an active token report Authorization Required / Expired, and security challenges halt processing with Verification Required.'}
          </p>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Account Label</th>
                  <th className="py-2.5 pr-4 font-medium">Provider</th>
                  <th className="py-2.5 pr-4 font-medium">Granted Scopes</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 font-medium">Verified At</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {oauthMeta.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500 dark:text-slate-400">
                      No OAuth verification records logged yet. Click Verify Gmail & Sheets OAuth above.
                    </td>
                  </tr>
                ) : (
                  oauthMeta.map((m) => (
                    <tr key={m.id}>
                      <td className="py-3 pr-4 font-medium text-slate-900 dark:text-slate-100">{m.accountLabel}</td>
                      <td className="py-3 pr-4 text-slate-600 dark:text-slate-300">{m.provider}</td>
                      <td className="py-3 pr-4 font-mono text-xs text-slate-600 dark:text-slate-300">{m.scopesSummary}</td>
                      <td className="py-3 pr-4">
                        <StatusLabel status={m.status === 'active' ? 'Available' : 'Authorization Required'} />
                      </td>
                      <td className="py-3 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {m.grantedAt.slice(0, 19).replace('T', ' ')}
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

  return (
    <div className="space-y-6">
      {/* Password Policy Banner */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex items-center gap-3">
        <Lock className="h-4 w-4 text-blue-700 dark:text-blue-400 shrink-0" />
        <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300">
          {t.passwordPolicyNotice}
        </p>
      </div>

      {/* Onboarding Form */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              {t.addSheetTitle}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              {t.fixedHeadersTitle}: {FIXED_HEADERS.map((h, i) => `${String.fromCharCode(65 + i)}: ${h}`).join(' · ')}
            </p>
          </div>
          <button
            type="button"
            disabled={loadingMeta}
            onClick={() =>
              onRequestConfirm({
                title: lang === 'bn' ? 'নতুন গুগল শিট তৈরি করুন' : 'Create New Formatted Google Sheet',
                description:
                  lang === 'bn'
                    ? 'আপনার গুগল ড্রাইভে TTBD-G AI নির্ধারিত ৬টি হেডারসহ একটি নতুন গুগল শিট তৈরি করা হবে।'
                    : 'Create a new Google Sheet in your account pre-populated with the exact Row 1 fixed headers (Email, Email Password, Status, Remarks, Checked Date, Browser Profile Name)?',
                affectedSummary: [
                  'Worksheet Tab: Accounts',
                  `Row 1: ${FIXED_HEADERS.join(' | ')}`,
                ],
                confirmLabel: lang === 'bn' ? 'নতুন শিট তৈরি করুন' : 'Create Google Sheet',
                onConfirm: async () => {
                  const token = accessToken || (await onRequireToken());
                  if (!token) return;
                  const created = await createFormattedSpreadsheet('TTBD-G AI Accounts', token);
                  setSheetInput(created.spreadsheetId);
                  const meta = await fetchSpreadsheetMeta(created.spreadsheetId, token);
                  const hdr = await validateSheetHeaders(created.spreadsheetId, created.tabName, token);
                  setMetaPreview(meta);
                  setSelectedTab(created.tabName);
                  setHeaderValidation(hdr);
                  setPreviewRows([]);
                  setStatusMessage(`Created "${created.title}" (${created.spreadsheetId}). Add rows in Google Sheets or approve to activate.`);
                  await addSystemLog(uid, 'info', 'sheet', `Created formatted Google Sheet "${created.title}".`);
                },
              })
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{lang === 'bn' ? 'নতুন ফরম্যাটেড শিট তৈরি' : 'Create Formatted Sheet'}</span>
          </button>
        </div>

        <form onSubmit={handleValidateSheet} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            value={sheetInput}
            onChange={(e) => setSheetInput(e.target.value)}
            placeholder={t.sheetIdPlaceholder}
            required
            className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <button
            type="submit"
            disabled={loadingMeta || !sheetInput.trim()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>{loadingMeta ? 'Checking...' : t.validateSheetBtn}</span>
          </button>
        </form>

        {errorMsg && (
          <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-3 text-sm text-red-700 dark:text-red-300">
            {errorMsg}
          </div>
        )}
        {statusMessage && (
          <div className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 p-3 text-sm text-emerald-700 dark:text-emerald-300">
            {statusMessage}
          </div>
        )}

        {/* Onboarding Step 2-5 Preview */}
        {metaPreview && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {metaPreview.title}
                </h3>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                  ID: {metaPreview.spreadsheetId}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="tab-select" className="text-xs text-slate-500 dark:text-slate-400">
                  Worksheet Tab:
                </label>
                <select
                  id="tab-select"
                  value={selectedTab}
                  onChange={(e) => void handleChangeTab(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                >
                  {metaPreview.tabs.map((tab) => (
                    <option key={tab.sheetId} value={tab.title}>
                      {tab.title}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {headerValidation && (
              <div
                className={`rounded-lg border p-3 text-sm ${
                  headerValidation.valid
                    ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                    : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-200'
                }`}
              >
                {headerValidation.valid ? (
                  <div className="flex items-center justify-between gap-4 flex-wrap">
                    <div className="flex items-center gap-2 font-medium">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>
                        Fixed Header Validation Passed · {previewRows.length} data rows detected (Column B ignored)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleApproveSheet}
                      className="px-4 py-2 text-sm font-medium rounded-lg bg-emerald-700 text-white hover:bg-emerald-800 transition-colors whitespace-nowrap shrink-0"
                    >
                      {t.approveSheetBtn}
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="font-semibold">
                      Header Validation Failed — Processing cannot start until Row 1 matches fixed schema:
                    </div>
                    <ul className="list-disc list-inside text-xs font-mono">
                      {headerValidation.missingOrMismatched.map((m, idx) => (
                        <li key={idx}>{m}</li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      onClick={() =>
                        onRequestConfirm({
                          title: 'Initialize Row 1 Fixed Headers',
                          description: `Write the required fixed headers into A1:F1 of "${metaPreview.title}" (${selectedTab})? Existing values in A1:F1 will be replaced.`,
                          affectedSummary: [
                            `Range: ${selectedTab}!A1:F1`,
                            `Headers: ${FIXED_HEADERS.join(' | ')}`,
                          ],
                          confirmLabel: 'Write Row 1 Headers',
                          onConfirm: async () => {
                            const token = accessToken || (await onRequireToken());
                            if (!token) return;
                            await initializeFixedHeaders(metaPreview.spreadsheetId, selectedTab, token);
                            const hdr = await validateSheetHeaders(metaPreview.spreadsheetId, selectedTab, token);
                            setHeaderValidation(hdr);
                            if (hdr.valid) {
                              const rows = await fetchSheetRowsSecurely(metaPreview.spreadsheetId, selectedTab, token);
                              setPreviewRows(rows);
                            }
                          },
                        })
                      }
                      className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-red-700 text-white hover:bg-red-800 whitespace-nowrap"
                    >
                      Initialize Row 1 Headers in Sheet
                    </button>
                  </div>
                )}
              </div>
            )}

            {headerValidation?.valid && previewRows.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                      <th className="py-2 pr-3 font-medium">Row</th>
                      <th className="py-2 pr-3 font-medium">A · Email</th>
                      <th className="py-2 pr-3 font-medium">B · Password</th>
                      <th className="py-2 pr-3 font-medium">C · Status</th>
                      <th className="py-2 pr-3 font-medium">F · Browser Profile</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                    {previewRows.slice(0, 6).map((r) => (
                      <tr key={r.rowNumber}>
                        <td className="py-2 pr-3 font-mono tabular-nums text-slate-500">{r.rowNumber}</td>
                        <td className="py-2 pr-3 font-medium text-slate-900 dark:text-slate-100">{r.email}</td>
                        <td className="py-2 pr-3 font-mono text-slate-400">Protected (Not Read)</td>
                        <td className="py-2 pr-3">
                          <StatusLabel status={r.isDuplicateEmail ? 'Duplicate - Skipped' : r.status} />
                        </td>
                        <td className="py-2 pr-3 text-slate-600 dark:text-slate-300">
                          {r.browserProfileName || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {previewRows.length > 6 && (
                  <p className="text-xs text-slate-500 dark:text-slate-400 pt-2">
                    Showing first 6 of {previewRows.length} rows. Approve sheet to load and process all rows.
                  </p>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Connected Sheets List */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {lang === 'bn' ? 'অনুমোদিত গুগল শিটসমূহ' : 'Onboarded Google Sheets'}
          </h3>
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {sheets.length} configured
          </span>
        </div>

        {sheets.length === 0 ? (
          <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
            {t.noSheetsEmpty}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Sheet Title &amp; Tab</th>
                  <th className="py-2.5 pr-4 font-medium">Sheet ID</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Rows</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Available</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Failed</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Pending</th>
                  <th className="py-2.5 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {sheets.map((s) => {
                  const isSelected = activeSheet?.id === s.id;
                  return (
                    <tr
                      key={s.id}
                      className={isSelected ? 'bg-blue-50/50 dark:bg-blue-950/20' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'}
                    >
                      <td className="py-3 pr-4">
                        <div className="font-medium text-slate-900 dark:text-slate-100">{s.sheetTitle}</div>
                        <div className="text-xs text-slate-500 dark:text-slate-400">
                          {s.tabName} · {s.approved ? 'Approved' : 'Pending Approval'}
                        </div>
                      </td>
                      <td className="py-3 pr-4 font-mono text-xs text-slate-600 dark:text-slate-300">
                        <a
                          href={`https://docs.google.com/spreadsheets/d/${s.spreadsheetId}/edit`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 hover:text-blue-700 dark:hover:text-blue-400"
                        >
                          <span className="truncate max-w-[140px]">{s.spreadsheetId}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      </td>
                      <td className="py-3 pr-4 text-right font-mono tabular-nums">{s.totalRows}</td>
                      <td className="py-3 pr-4 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                        {s.availableCount}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono tabular-nums text-red-700 dark:text-red-400">
                        {s.failedCount}
                      </td>
                      <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {s.pendingCount}
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleLoadActiveSheetRows(s)}
                            disabled={loadingRows}
                            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                          >
                            {loadingRows && isSelected ? 'Loading...' : 'Load Live Rows'}
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              onRequestConfirm({
                                title: 'Remove Sheet Configuration',
                                description: `Remove "${s.sheetTitle}" from dashboard tracking? Your Google Sheet itself will not be deleted.`,
                                affectedSummary: [`Spreadsheet ID: ${s.spreadsheetId}`],
                                confirmLabel: 'Remove',
                                destructive: true,
                                onConfirm: async () => {
                                  await removeSheetConfig(s.id);
                                  await addSystemLog(uid, 'info', 'sheet', `Removed sheet configuration "${s.sheetTitle}".`);
                                },
                              })
                            }
                            className="p-1.5 text-slate-400 hover:text-red-600 dark:hover:text-red-400 rounded-md"
                            aria-label="Remove sheet"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Live Google Sheet Records Viewer & Sequential Processor */}
      {activeSheet && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {activeSheet.sheetTitle} — {activeSheet.tabName}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {t.cooldownNotice}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleLoadActiveSheetRows(activeSheet)}
                disabled={loadingRows}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingRows ? 'animate-spin' : ''}`} />
                <span>Sync Sheet</span>
              </button>

              {!processorState.running ? (
                <button
                  type="button"
                  disabled={sheetRows.length === 0 || !activeSheet.approved}
                  onClick={() => onStartProcessing(activeSheet, sheetRows)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>{t.startProcessing}</span>
                </button>
              ) : (
                <>
                  {processorState.paused ? (
                    <button
                      type="button"
                      onClick={onResumeProcessing}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-emerald-700 text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>{t.resumeProcessing}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={onPauseProcessing}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-amber-600 text-white hover:bg-amber-700 whitespace-nowrap shrink-0"
                    >
                      <Pause className="h-3.5 w-3.5" />
                      <span>{t.pauseProcessing}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onSkipCurrent}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    <SkipForward className="h-3.5 w-3.5" />
                    <span>{t.skipAccount}</span>
                  </button>
                  <button
                    type="button"
                    onClick={onStopProcessing}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 whitespace-nowrap shrink-0"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>{t.stopProcessing}</span>
                  </button>
                </>
              )}

              <button
                type="button"
                disabled={sheetRows.length === 0 || processorState.running}
                onClick={() => onRetryFailed(activeSheet, sheetRows)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>{t.retryFailed}</span>
              </button>
            </div>
          </div>

          {processorState.running && (
            <div className="rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 p-3 flex flex-wrap items-center justify-between gap-4 text-xs text-blue-900 dark:text-blue-200 font-mono tabular-nums">
              <span>
                Active Row: {processorState.currentRowNumber ?? '—'} · Queue Depth: {processorState.queueRows.length}/2
              </span>
              <span>
                {processorState.paused
                  ? 'Status: PAUSED'
                  : processorState.cooldownSeconds > 0
                    ? `10s Account Interval Cooldown: ${processorState.cooldownSeconds}s`
                    : 'Processing sequentially...'}
              </span>
            </div>
          )}

          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={rowSearch}
                onChange={(e) => setRowSearch(e.target.value)}
                placeholder="Search email, profile name, or remarks..."
                className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 pl-9 pr-3 py-2 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="ALL">All Statuses</option>
              <option value="Available">Available</option>
              <option value="Pending">Pending</option>
              <option value="Authorization Required">Authorization Required</option>
              <option value="Authorization Expired">Authorization Expired</option>
              <option value="Verification Required">Verification Required</option>
              <option value="Error">Error</option>
              <option value="Duplicate - Skipped">Duplicate - Skipped</option>
            </select>
          </div>

          {sheetRows.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400 space-y-3">
              <p>Live rows are held transiently in browser memory and never stored in Firestore.</p>
              <button
                type="button"
                onClick={() => void handleLoadActiveSheetRows(activeSheet)}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-700 text-white hover:bg-blue-800 transition-colors"
              >
                Load Rows from Google Sheet
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 pr-3 font-medium">Row</th>
                    <th className="py-2.5 pr-4 font-medium">Email (A)</th>
                    <th className="py-2.5 pr-4 font-medium">Password (B)</th>
                    <th className="py-2.5 pr-4 font-medium">Status (C)</th>
                    <th className="py-2.5 pr-4 font-medium">Remarks (D)</th>
                    <th className="py-2.5 pr-4 font-medium">Checked Date (E)</th>
                    <th className="py-2.5 pr-4 font-medium">Browser Profile (F)</th>
                    <th className="py-2.5 font-medium text-right">Write to Sheet</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {filteredRows.map((row) => (
                    <tr key={row.rowNumber} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 pr-3 font-mono text-xs tabular-nums text-slate-500">
                        {row.rowNumber}
                      </td>
                      <td className="py-2.5 pr-4 font-medium text-slate-900 dark:text-slate-100">
                        {row.email}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-slate-400">
                        Protected
                      </td>
                      <td className="py-2.5 pr-4">
                        <StatusLabel status={row.status} />
                      </td>
                      <td className="py-2.5 pr-4 text-xs text-slate-600 dark:text-slate-300 max-w-[200px] truncate">
                        {row.remarks || '—'}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {row.checkedDate || '—'}
                      </td>
                      <td className="py-2.5 pr-4 text-xs text-slate-700 dark:text-slate-300">
                        {row.browserProfileName || '—'}
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateSingleRow(
                                row,
                                'Available',
                                'OAuth authorization verified by admin'
                              )
                            }
                            className="px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 whitespace-nowrap"
                          >
                            Mark Available
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateSingleRow(
                                row,
                                'Verification Required',
                                'Security challenge / 2FA required in browser'
                              )
                            }
                            className="px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 hover:bg-amber-50 dark:hover:bg-amber-950/30 text-amber-700 dark:text-amber-400 whitespace-nowrap"
                          >
                            <KeyRound className="h-3 w-3 inline mr-1" />
                            Flag Verify
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
