import type { AccountStatus, SheetRowRecord } from '../types/ttbd';

export const FIXED_HEADERS = [
  'Email',
  'Email Password',
  'Status',
  'Remarks',
  'Checked Date',
  'Browser Profile Name',
] as const;

export interface SpreadsheetMeta {
  spreadsheetId: string;
  title: string;
  tabs: { sheetId: number; title: string; rowCount: number }[];
}

export interface HeaderValidationResult {
  valid: boolean;
  actualHeaders: string[];
  missingOrMismatched: string[];
}

export function extractSpreadsheetId(rawInput: string): string {
  const trimmed = rawInput.trim();
  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{10,128})/);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }
  if (/^[a-zA-Z0-9_-]{10,128}$/.test(trimmed)) {
    return trimmed;
  }
  throw new Error('Invalid Google Sheet ID or URL format.');
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  maxRetries = 5
): Promise<Response> {
  let attempt = 0;
  let lastError: unknown;

  while (attempt <= maxRetries) {
    try {
      const res = await fetch(url, init);
      // Do not retry auth/permission errors or client 400/404 errors; stop immediately on security/auth issues
      if (res.status === 401 || res.status === 403 || res.status === 400 || res.status === 404) {
        return res;
      }
      if (res.ok) {
        return res;
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt === maxRetries) return res;
        const backoffMs = Math.min(8000, 500 * Math.pow(2, attempt)) + Math.floor(Math.random() * 250);
        await new Promise((r) => setTimeout(r, backoffMs));
        attempt += 1;
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) break;
      const backoffMs = Math.min(8000, 500 * Math.pow(2, attempt));
      await new Promise((r) => setTimeout(r, backoffMs));
      attempt += 1;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Network error communicating with Google API.');
}

export async function fetchSpreadsheetMeta(
  spreadsheetId: string,
  accessToken: string
): Promise<SpreadsheetMeta> {
  const res = await fetchWithRetry(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}?fields=spreadsheetId,properties.title,sheets.properties(sheetId,title,gridProperties.rowCount)`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(
      errBody?.error?.message || `Google Sheets API error (${res.status}) while checking sheet access.`
    );
  }

  const data = await res.json();
  const tabs = (data.sheets || []).map(
    (s: { properties?: { sheetId?: number; title?: string; gridProperties?: { rowCount?: number } } }) => ({
      sheetId: s.properties?.sheetId ?? 0,
      title: s.properties?.title || 'Sheet1',
      rowCount: s.properties?.gridProperties?.rowCount ?? 1000,
    })
  );

  return {
    spreadsheetId: data.spreadsheetId || spreadsheetId,
    title: data.properties?.title || 'Untitled Spreadsheet',
    tabs,
  };
}

export function formatTabRange(tabName: string, a1: string): string {
  const escaped = tabName.replace(/'/g, "''");
  return `'${escaped}'!${a1}`;
}

export async function createFormattedSpreadsheet(
  title: string,
  accessToken: string
): Promise<{ spreadsheetId: string; title: string; tabName: string }> {
  const res = await fetchWithRetry('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: { title: title.trim() || 'TTBD-G AI Accounts Sheet' },
      sheets: [{ properties: { title: 'Accounts' } }],
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to create Google Sheet (${res.status}).`);
  }

  const created = await res.json();
  const spreadsheetId = created.spreadsheetId as string;
  const tabName = created.sheets?.[0]?.properties?.title || 'Accounts';

  await initializeFixedHeaders(spreadsheetId, tabName, accessToken);
  return {
    spreadsheetId,
    title: created.properties?.title || title,
    tabName,
  };
}

export async function initializeFixedHeaders(
  spreadsheetId: string,
  tabName: string,
  accessToken: string
): Promise<void> {
  const range = formatTabRange(tabName, 'A1:F1');
  const res = await fetchWithRetry(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        range,
        majorDimension: 'ROWS',
        values: [[...FIXED_HEADERS]],
      }),
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to write fixed Row 1 headers (${res.status}).`);
  }
}

export async function validateSheetHeaders(
  spreadsheetId: string,
  tabName: string,
  accessToken: string
): Promise<HeaderValidationResult> {
  const range = formatTabRange(tabName, 'A1:F1');
  const res = await fetchWithRetry(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      spreadsheetId
    )}/values/${encodeURIComponent(range)}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to read Row 1 headers (${res.status}).`);
  }

  const data = await res.json();
  const row1: string[] = (data.values?.[0] || []).map((v: unknown) => String(v ?? '').trim());
  const mismatched: string[] = [];

  FIXED_HEADERS.forEach((expected, idx) => {
    const actual = row1[idx] || '';
    if (actual.toLowerCase() !== expected.toLowerCase()) {
      const colLetter = String.fromCharCode(65 + idx);
      mismatched.push(`${colLetter}1: expected "${expected}", found "${actual || '(empty)'}"`);
    }
  });

  return {
    valid: mismatched.length === 0,
    actualHeaders: row1,
    missingOrMismatched: mismatched,
  };
}

/**
 * Privacy-by-Design: Fetches Column A (Email) and Columns C:F (Status, Remarks, Checked Date, Browser Profile Name)
 * in disjoint batchGet ranges so Column B (Email Password) is NEVER requested or transmitted.
 */
export async function fetchSheetRowsSecurely(
  spreadsheetId: string,
  tabName: string,
  accessToken: string
): Promise<SheetRowRecord[]> {
  const rangeA = formatTabRange(tabName, 'A2:A');
  const rangeCF = formatTabRange(tabName, 'C2:F');
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values:batchGet?ranges=${encodeURIComponent(rangeA)}&ranges=${encodeURIComponent(rangeCF)}`;

  const res = await fetchWithRetry(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to read rows from sheet (${res.status}).`);
  }

  const data = await res.json();
  const emailsCol: string[][] = data.valueRanges?.[0]?.values || [];
  const metaCols: string[][] = data.valueRanges?.[1]?.values || [];

  const maxLen = Math.max(emailsCol.length, metaCols.length);
  const seenEmails = new Set<string>();
  const rows: SheetRowRecord[] = [];

  for (let i = 0; i < maxLen; i++) {
    const email = String(emailsCol[i]?.[0] ?? '').trim();
    const statusRaw = String(metaCols[i]?.[0] ?? '').trim();
    const remarks = String(metaCols[i]?.[1] ?? '').trim();
    const checkedDate = String(metaCols[i]?.[2] ?? '').trim();
    const browserProfileName = String(metaCols[i]?.[3] ?? '').trim();

    if (!email && !statusRaw && !remarks && !browserProfileName) {
      continue;
    }

    const normalizedEmail = email.toLowerCase();
    const isDuplicateEmail = normalizedEmail.length > 0 && seenEmails.has(normalizedEmail);
    if (normalizedEmail.length > 0) {
      seenEmails.add(normalizedEmail);
    }

    rows.push({
      rowNumber: i + 2,
      email,
      status: (statusRaw || 'Pending') as AccountStatus,
      remarks,
      checkedDate,
      browserProfileName,
      isDuplicateEmail,
    });
  }

  return rows;
}

export async function updateSheetRowStatus(
  spreadsheetId: string,
  tabName: string,
  rowNumber: number,
  status: AccountStatus,
  remarks: string,
  checkedDate: string,
  accessToken: string
): Promise<void> {
  const range = formatTabRange(tabName, `C${rowNumber}:E${rowNumber}`);
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    spreadsheetId
  )}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;

  const res = await fetchWithRetry(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      range,
      majorDimension: 'ROWS',
      values: [[status, remarks, checkedDate]],
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to update row ${rowNumber} (${res.status}).`);
  }
}

export interface GmailProfileSummary {
  emailAddress: string;
  messagesTotal: number;
  threadsTotal: number;
  historyId: string;
}

export async function fetchGmailProfile(accessToken: string): Promise<GmailProfileSummary> {
  const res = await fetchWithRetry('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Gmail API error (${res.status}).`);
  }

  return await res.json();
}

function toBase64Url(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sendSummaryReportEmail(
  toEmail: string,
  subject: string,
  bodyText: string,
  accessToken: string
): Promise<{ id: string }> {
  const rawMessage = [
    `To: ${toEmail}`,
    `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(subject)))}?=`,
    'Content-Type: text/plain; charset="UTF-8"',
    'MIME-Version: 1.0',
    '',
    bodyText,
  ].join('\r\n');

  const res = await fetchWithRetry('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw: toBase64Url(rawMessage) }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Failed to send Gmail summary (${res.status}).`);
  }

  return await res.json();
}

export function summarizeRows(rows: SheetRowRecord[]) {
  let available = 0;
  let failed = 0;
  let pending = 0;
  let verificationRequired = 0;
  let skipped = 0;

  for (const row of rows) {
    const s = String(row.status || '').trim();
    if (s === 'Available') available++;
    else if (s === 'Login Failed' || s === 'Account Not Found' || s === 'Error') failed++;
    else if (s === 'Verification Required' || s === 'Authorization Required' || s === 'Authorization Expired') verificationRequired++;
    else if (s === 'Duplicate - Skipped') skipped++;
    else pending++;
  }

  return {
    totalRows: rows.length,
    availableCount: available,
    failedCount: failed,
    pendingCount: pending,
    verificationCount: verificationRequired,
    skippedCount: skipped,
  };
}
