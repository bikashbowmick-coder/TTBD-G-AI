import * as XLSX from 'xlsx';
import type { SheetConfigDoc, SheetRowRecord, SystemLogDoc } from '../types/ttbd';
import { summarizeRows } from './googleWorkspace';

export function exportSimpleExcel(sheet: SheetConfigDoc, rows: SheetRowRecord[]): void {
  const wb = XLSX.utils.book_new();
  const data = rows.map((r) => ({
    'Row #': r.rowNumber,
    Email: r.email,
    Status: r.status,
    Remarks: r.remarks,
    'Checked Date': r.checkedDate,
    'Browser Profile Name': r.browserProfileName,
  }));

  const ws = XLSX.utils.json_to_sheet(data);
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  const safeName = sheet.sheetTitle.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'TTBD_G_AI';
  XLSX.writeFile(wb, `${safeName}_Simple_Report.xlsx`);
}

export function exportAdvancedExcel(
  sheet: SheetConfigDoc,
  rows: SheetRowRecord[],
  errorLogs: SystemLogDoc[]
): void {
  const wb = XLSX.utils.book_new();
  const summary = summarizeRows(rows);

  const summaryRows = [
    { Metric: 'Sheet Title', Value: sheet.sheetTitle },
    { Metric: 'Google Sheet ID', Value: sheet.spreadsheetId },
    { Metric: 'Worksheet Tab', Value: sheet.tabName },
    { Metric: 'Exported At', Value: new Date().toISOString() },
    { Metric: 'Total Accounts', Value: summary.totalRows },
    { Metric: 'Available', Value: summary.availableCount },
    { Metric: 'Failed / Error', Value: summary.failedCount },
    { Metric: 'Verification / Authorization Required', Value: summary.verificationCount },
    { Metric: 'Duplicate - Skipped', Value: summary.skippedCount },
    { Metric: 'Pending', Value: summary.pendingCount },
  ];

  const mapRow = (r: SheetRowRecord) => ({
    'Row #': r.rowNumber,
    Email: r.email,
    Status: r.status,
    Remarks: r.remarks,
    'Checked Date': r.checkedDate,
    'Browser Profile Name': r.browserProfileName,
  });

  const availableRows = rows.filter((r) => r.status === 'Available').map(mapRow);
  const failedRows = rows
    .filter((r) => r.status === 'Login Failed' || r.status === 'Account Not Found' || r.status === 'Error')
    .map(mapRow);
  const verificationRows = rows
    .filter(
      (r) =>
        r.status === 'Verification Required' ||
        r.status === 'Authorization Required' ||
        r.status === 'Authorization Expired'
    )
    .map(mapRow);
  const logRows = errorLogs
    .filter((l) => l.level === 'error' || l.level === 'warning')
    .map((l) => ({
      Level: l.level.toUpperCase(),
      Category: l.category,
      Message: l.message,
      'Row Index': l.rowIndex ?? '',
      'Expires At': l.expiresAt,
    }));

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Summary');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(availableRows.length ? availableRows : [{ Info: 'No available accounts' }]),
    'Available Accounts'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(failedRows.length ? failedRows : [{ Info: 'No failed accounts' }]),
    'Failed Accounts'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(verificationRows.length ? verificationRows : [{ Info: 'None requiring verification' }]),
    'Verification Required'
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(logRows.length ? logRows : [{ Info: 'No error logs recorded' }]),
    'Error Logs'
  );

  const safeName = sheet.sheetTitle.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'TTBD_G_AI';
  XLSX.writeFile(wb, `${safeName}_Advanced_Report.xlsx`);
}
