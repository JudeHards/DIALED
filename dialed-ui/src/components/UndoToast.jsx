import { useEffect } from 'react';

// A short-lived "Deleted · Undo" bar. Undo replaces confirmation dialogs for destructive
// actions: the common case (meant it) costs zero extra taps, the rare mistake costs one.
export default function UndoToast({ toast, onUndo, onDismiss, duration = 5000, className = '' }) {
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(onDismiss, duration);
    return () => clearTimeout(timer);
  }, [toast, onDismiss, duration]);
  return <div className={`undo-toast-region ${className}`.trim()} role="status" aria-live="polite">
    {toast && <div className="undo-toast" key={toast.key}><span>{toast.message}</span><button type="button" className="text-button" onClick={onUndo}>Undo</button></div>}
  </div>;
}
