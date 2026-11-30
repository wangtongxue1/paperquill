import type { ReactNode } from 'react';
import { useEffect, useId, useRef } from 'react';
import { CheckCircle2, AlertTriangle, X } from 'lucide-react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({
  title, subtitle, icon, onClose, children, footer, width = 560,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
}) {
  const modalRef = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const prevFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();

  // 焦点陷阱：打开时把焦点移进弹窗，关闭时还原到触发元素。
  // 没有它，Tab 会逃逸到背景列表，读屏上下文也丢失。
  useEffect(() => {
    prevFocus.current = document.activeElement as HTMLElement | null;
    const el = modalRef.current;
    if (el) {
      const first = el.querySelector<HTMLElement>(FOCUSABLE);
      (first ?? el).focus();
    }
    return () => { prevFocus.current?.focus?.(); };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const el = modalRef.current;
    if (!el) return;
    const nodes = Array.from(el.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (active === first || !el.contains(active)) { e.preventDefault(); last.focus(); }
    } else if (active === last || !el.contains(active)) { e.preventDefault(); first.focus(); }
  };

  // 关闭判定分两步：mousedown 必须落在遮罩上（在弹窗内拖选、松手在遮罩上不算），
  // 且表单里没有已输入内容（防止误丢输入）。Esc 与右上角关闭始终可用。
  const onBackdropMouseDown = (e: React.MouseEvent) => {
    downOnBackdrop.current = e.target === e.currentTarget;
  };
  const onBackdropClick = (e: React.MouseEvent) => {
    if (!downOnBackdrop.current || e.target !== e.currentTarget) return;
    downOnBackdrop.current = false;
    const el = modalRef.current;
    if (el) {
      const dirty = Array.from(el.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'))
        .some((n) => n.value.length > 0);
      if (dirty) return;
    }
    onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onBackdropMouseDown} onClick={onBackdropClick}>
      <div
        className="modal"
        ref={modalRef}
        style={{ width }}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <header className="modal__head">
          <div className="modal__heading">
            {icon && <span className="modal__icon">{icon}</span>}
            <div>
              <h2 id={titleId}>{title}</h2>
              {subtitle && <p>{subtitle}</p>}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose} title="关闭 (Esc)" aria-label="关闭">
            <X size={17} />
          </button>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__foot">{footer}</footer>}
      </div>
    </div>
  );
}

export function Btn({
  children, onClick, variant = 'ghost', disabled, title, type = 'button', className = '',
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: 'primary' | 'ghost' | 'subtle' | 'danger';
  disabled?: boolean;
  title?: string;
  type?: 'button' | 'submit';
  className?: string;
}) {
  return (
    <button type={type} className={`btn btn--${variant} ${className}`} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  );
}

export function IconBtn({
  children, onClick, title, active, danger, disabled, className = '',
}: {
  children: ReactNode;
  onClick?: (e: React.MouseEvent) => void;
  title?: string;
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`icon-btn ${active ? 'is-active' : ''} ${danger ? 'is-danger' : ''} ${className}`}
      onClick={onClick}
      title={title}
      disabled={disabled}
      aria-label={title}
    >
      {children}
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      {children}
      {hint && <span className="field__hint">{hint}</span>}
    </label>
  );
}

export interface MenuItem {
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  divider?: boolean;
  disabled?: boolean;
}

export function Menu({ items, x, y, onClose }: { items: MenuItem[]; x: number; y: number; onClose: () => void }) {
  return (
    <>
      <div className="menu-dismiss" onMouseDown={onClose} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div
        className="menu"
        style={{ left: Math.min(x, window.innerWidth - 220), top: Math.min(y, window.innerHeight - items.length * 34 - 20) }}
        role="menu"
      >
        {items.map((it, i) =>
          it.divider ? (
            <div key={i} className="menu__divider" />
          ) : (
            <button
              key={i}
              className={`menu__item ${it.danger ? 'is-danger' : ''}`}
              disabled={it.disabled}
              onClick={() => { onClose(); it.onClick?.(); }}
              role="menuitem"
            >
              <span className="menu__ico">{it.icon}</span>
              <span>{it.label}</span>
            </button>
          )
        )}
      </div>
    </>
  );
}

export function Empty({ icon, title, desc, action }: { icon: ReactNode; title: string; desc?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty__art">{icon}</div>
      <h3>{title}</h3>
      {desc && <p>{desc}</p>}
      {action && <div className="empty__action">{action}</div>}
    </div>
  );
}

export interface ToastItem {
  id: number;
  msg: string;
  kind: 'ok' | 'err';
  /** 可选的一次性操作，如「撤销」。 */
  action?: { label: string; run: () => void };
}

/** 全局通知中心：固定在窗口上部中间，多条竖向堆叠。
 *  容器 pointer-events:none，只有通知条本身接收点击，不挡住下面的工具栏 / 弹窗。 */
export function ToastHost({ items, onClose }: { items: ToastItem[]; onClose: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <div className="toast-host" role="region" aria-label="通知" aria-live="polite">
      {items.map((it) => (
        <div key={it.id} className={`toast toast--${it.kind}`} role="status">
          {it.kind === 'ok' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>{it.msg}</span>
          {it.action && (
            <button className="toast__action" onClick={() => { it.action!.run(); onClose(it.id); }}>
              {it.action.label}
            </button>
          )}
          <button className="toast__close" title="关闭这条通知" onClick={() => onClose(it.id)}>
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function Segmented<T extends string>({
  value, options, onChange,
}: {
  value: T;
  options: { value: T; label: string; icon?: ReactNode }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented">
      {options.map((o) => (
        <button key={o.value} className={value === o.value ? 'is-active' : ''} onClick={() => onChange(o.value)} title={o.label}>
          {o.icon}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}
