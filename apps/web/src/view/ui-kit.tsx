// E67 interaction kit: modal dialogs, a confirm step for actions that cannot be undone, short toasts for results, and tabs.
// Native <dialog> (focus stays inside, Esc closes); every text comes from the caller in the page's language.
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CheckCircle2, AlertTriangle, X } from 'lucide-react';
import { useText } from './parts';

const KIT = {
  close: ['關閉', 'Close'], cancel: ['取消', 'Cancel'], confirm: ['確定', 'Confirm'],
} as const;

export function Modal({ open, title, onClose, children, footer, size = 'md', busy = false }: {
  open: boolean; title: ReactNode; onClose(): void; children: ReactNode; footer?: ReactNode; size?: 'sm' | 'md' | 'lg'; busy?: boolean;
}) {
  const { l } = useText();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  if (!open) return null;
  return <dialog ref={ref} className={`ui-modal ui-modal-${size}`} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={event => { if (event.target === ref.current && !busy) onClose(); }}>
    <div className="ui-modal-box">
      <header className="ui-modal-head">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="vs-btn ghost vs-icon-button" aria-label={l(KIT.close)} disabled={busy} onClick={onClose}><X size={16} /></button>
      </header>
      <div className="ui-modal-body">{children}</div>
      {footer && <footer className="ui-modal-foot">{footer}</footer>}
    </div>
  </dialog>;
}

// ---------- Confirm ----------

export interface ConfirmOptions { title: string; body?: ReactNode; confirm?: string; danger?: boolean }
type Asker = (options: ConfirmOptions) => Promise<boolean>;
const ConfirmContext = createContext<Asker | null>(null);

/** `const ask = useConfirm(); if (await ask({ title: '暫停這個帳號？', danger: true })) …`. Without the provider it allows (tests). */
export function useConfirm(): Asker {
  return useContext(ConfirmContext) ?? (async () => true);
}

// ---------- Toasts ----------

export type ToastTone = 'good' | 'warning' | 'critical';
interface Toast { id: number; text: string; tone: ToastTone }
type Notify = (text: string, tone?: ToastTone) => void;
const ToastContext = createContext<Notify | null>(null);
/** A short message in the corner that goes away by itself; without the provider it does nothing (tests render inline text). */
export function useToast(): Notify {
  return useContext(ToastContext) ?? (() => {});
}
/** True when a toast provider is mounted, so a component can drop its inline notice. */
export function useHasToasts() { return useContext(ToastContext) !== null; }

export function InteractionProvider({ children }: { children: ReactNode }) {
  const { l } = useText();
  const [asking, setAsking] = useState<(ConfirmOptions & { resolve(value: boolean): void }) | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const ask = useCallback<Asker>(options => new Promise(resolve => setAsking({ ...options, resolve })), []);
  const notify = useCallback<Notify>((text, tone = 'good') => {
    const id = next.current++;
    setToasts(list => [...list.slice(-3), { id, text, tone }]);
    window.setTimeout(() => setToasts(list => list.filter(toast => toast.id !== id)), tone === 'good' ? 3500 : 6000);
  }, []);
  const answer = (value: boolean) => { asking?.resolve(value); setAsking(null); };
  return <ConfirmContext.Provider value={ask}><ToastContext.Provider value={notify}>
    {children}
    <Modal open={!!asking} size="sm" title={asking?.title ?? ''} onClose={() => answer(false)}
      footer={<><button type="button" className="vs-btn" onClick={() => answer(false)}>{l(KIT.cancel)}</button>
        <button type="button" className={`vs-btn ${asking?.danger ? 'danger solid' : 'primary'}`} autoFocus onClick={() => answer(true)}>{asking?.confirm ?? l(KIT.confirm)}</button></>}>
      {asking?.body ? <div className="ui-confirm-body">{asking.body}</div> : null}
    </Modal>
    <div className="ui-toasts" aria-live="polite">
      {toasts.map(toast => <div key={toast.id} role={toast.tone === 'good' ? 'status' : 'alert'} className={`ui-toast tone-${toast.tone}`}>
        {toast.tone === 'good' ? <CheckCircle2 size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
        <span>{toast.text}</span>
        <button type="button" aria-label={l(KIT.close)} onClick={() => setToasts(list => list.filter(item => item.id !== toast.id))}><X size={14} /></button>
      </div>)}
    </div>
  </ToastContext.Provider></ConfirmContext.Provider>;
}

// ---------- Tabs ----------

export interface TabDef { id: string; label: ReactNode; badge?: ReactNode; content: ReactNode }

/**
 * Tabs whose choice lives in the URL (?tab=), so reloads and links keep it. Every panel is rendered and the inactive ones
 * are `hidden`: forms keep their drafts when the owner switches tabs.
 */
export function Tabs({ tabs, param = 'tab', label }: { tabs: TabDef[]; param?: string; label: string }) {
  const [params, setParams] = useSearchParams();
  const wanted = params.get(param);
  const active = tabs.some(tab => tab.id === wanted) ? wanted! : tabs[0]!.id;
  const prefix = useId();
  const select = (id: string) => { const nextParams = new URLSearchParams(params); if (id === tabs[0]!.id) nextParams.delete(param); else nextParams.set(param, id); setParams(nextParams, { replace: true }); };
  const ids = useMemo(() => tabs.map(tab => tab.id), [tabs]);
  return <div className="ui-tabs">
    <div className="ui-tablist" role="tablist" aria-label={label} onKeyDown={event => {
      const at = ids.indexOf(active);
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (step) { event.preventDefault(); select(ids[(at + step + ids.length) % ids.length]!); }
    }}>
      {tabs.map(tab => <button key={tab.id} type="button" role="tab" id={`${prefix}-t-${tab.id}`} aria-controls={`${prefix}-p-${tab.id}`}
        aria-selected={tab.id === active} tabIndex={tab.id === active ? 0 : -1} onClick={() => select(tab.id)}>
        {tab.label}{tab.badge}
      </button>)}
    </div>
    {tabs.map(tab => <div key={tab.id} role="tabpanel" id={`${prefix}-p-${tab.id}`} aria-labelledby={`${prefix}-t-${tab.id}`}
      className="ui-tabpanel" hidden={tab.id !== active}>{tab.content}</div>)}
  </div>;
}
