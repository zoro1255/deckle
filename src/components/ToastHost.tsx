import React from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  kind: 'info' | 'ok' | 'warn' | 'error';
  message: string;
}

export const ToastHost: React.FC<{
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="toast-host" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.kind === 'ok' && <CheckCircle2 size={18} style={{ color: 'var(--ok)', flexShrink: 0, marginTop: 1 }} />}
          {t.kind === 'warn' && <AlertTriangle size={18} style={{ color: 'var(--warn)', flexShrink: 0, marginTop: 1 }} />}
          {t.kind === 'error' && <AlertCircle size={18} style={{ color: 'var(--danger)', flexShrink: 0, marginTop: 1 }} />}
          {t.kind === 'info' && <Info size={18} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 1 }} />}
          <span style={{ flex: 1 }}>{t.message}</span>
          <button
            type="button"
            className="toast-close"
            onClick={() => onDismiss(t.id)}
            aria-label="Dismiss notification"
          >
            <X size={16} />
          </button>
        </div>
      ))}
    </div>
  );
};
