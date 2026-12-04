import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  KeyRound,
  MinusCircle,
  ShieldAlert,
  XCircle,
} from 'lucide-react';

interface StatusLabelProps {
  status: string;
}

export const StatusLabel: React.FC<StatusLabelProps> = ({ status }) => {
  const s = (status || 'Pending').trim();

  if (s === 'Available') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span>Available</span>
      </span>
    );
  }
  if (s === 'Login Failed' || s === 'Account Not Found') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 dark:text-red-400 whitespace-nowrap">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        <span>{s}</span>
      </span>
    );
  }
  if (s === 'Error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-orange-700 dark:text-orange-400 whitespace-nowrap">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Error</span>
      </span>
    );
  }
  if (s === 'Verification Required') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
        <span>Verification Required</span>
      </span>
    );
  }
  if (s === 'Authorization Required' || s === 'Authorization Expired') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <KeyRound className="h-3.5 w-3.5 shrink-0" />
        <span>{s}</span>
      </span>
    );
  }
  if (s === 'Duplicate - Skipped') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 whitespace-nowrap">
        <MinusCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Duplicate - Skipped</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
      <Clock className="h-3.5 w-3.5 shrink-0" />
      <span>{s || 'Pending'}</span>
    </span>
  );
};
