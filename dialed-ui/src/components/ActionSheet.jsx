import { useEffect, useRef } from 'react';
import { animateOut } from '../lib/sheet';

// An iOS-style action sheet on the native <dialog>: the browser supplies the top layer,
// focus trap, inert page and Escape; this adds the layout and a slide-out on close.
// Each action is { label, onSelect, destructive? }. A separate Cancel sits below, as on iOS.
export default function ActionSheet({ title, message, actions, onClose }) {
  const dialog = useRef(null);
  const closing = useRef(false);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open && typeof element.showModal === 'function') element.showModal();
  }, []);
  function close(then) {
    if (closing.current) return;
    closing.current = true;
    void animateOut(dialog.current).then(() => { onClose(); then?.(); });
  }
  function onBackdropClick(event) {
    // Clicks on ::backdrop target the dialog itself, outside its box.
    if (event.target === dialog.current) close();
  }
  return <dialog ref={dialog} className="action-sheet" aria-labelledby="action-sheet-title" onCancel={event => { event.preventDefault(); close(); }} onClick={onBackdropClick}>
    <div className="action-sheet-group">
      <div className="action-sheet-header"><h2 id="action-sheet-title">{title}</h2>{message && <p>{message}</p>}</div>
      {actions.map(action => <button type="button" key={action.label} className={action.destructive ? 'destructive' : undefined} onClick={() => close(action.onSelect)}>{action.label}</button>)}
    </div>
    <div className="action-sheet-group"><button type="button" className="cancel" autoFocus onClick={() => close()}>Cancel</button></div>
  </dialog>;
}
