import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppStore, type ToastItem } from '../store/useAppStore';
import './Toast.css';

interface AriaNotifyDocument extends Document {
  ariaNotify?: (message: string, options?: { priority?: 'normal' | 'high' }) => void;
}

function supportsNativePopover(): boolean {
  return (
    typeof HTMLElement !== 'undefined' &&
    Object.hasOwn(HTMLElement.prototype, 'popover') &&
    typeof HTMLElement.prototype.showPopover === 'function'
  );
}

interface ToastCardProps {
  toast: ToastItem;
  usePopover: boolean;
  onDismiss: (id: string, wasKeyboardOrClick: boolean) => void;
}

function ToastCard({ toast, usePopover, onDismiss }: ToastCardProps) {
  const { t } = useTranslation();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [paused, setPaused] = useState(false);

  // Promote to Top Layer via native Popover API when supported
  useEffect(() => {
    const el = cardRef.current;
    if (!el || !usePopover) return;
    try {
      if (!el.matches(':popover-open')) {
        el.showPopover();
      }
    } catch {
      // Fallback gracefully if environment blocks showPopover
    }

    const handleToggle = (ev: Event) => {
      const toggleEvent = ev as Event & { newState?: string };
      if (toggleEvent.newState === 'closed') {
        onDismiss(toast.id, true);
      }
    };

    el.addEventListener('toggle', handleToggle);
    return () => {
      el.removeEventListener('toggle', handleToggle);
      try {
        if (el.matches(':popover-open')) {
          el.hidePopover();
        }
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [toast.id, usePopover, onDismiss]);

  // Auto-dismiss non-persistent toasts, pausing whenever focus or hover is inside
  useEffect(() => {
    if (toast.persistent || paused) return;
    const timer = window.setTimeout(() => {
      const el = cardRef.current;
      if (el && el.contains(document.activeElement)) {
        return;
      }
      onDismiss(toast.id, false);
    }, 6500);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.persistent, paused, onDismiss]);

  const handleCloseClick = () => {
    const el = cardRef.current;
    if (usePopover && el) {
      try {
        if (el.matches(':popover-open')) {
          el.hidePopover();
          return;
        }
      } catch {
        // Fall through to state dismiss
      }
    }
    onDismiss(toast.id, true);
  };

  return (
    <div
      ref={cardRef}
      id={toast.id}
      popover={usePopover ? 'manual' : undefined}
      className={`toast-card toast-card--${toast.tone}${usePopover ? ' toast-card--popover' : ''}`}
      onFocus={() => setPaused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setPaused(false);
        }
      }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <div className="toast-card__indicator" aria-hidden="true">
        {toast.tone === 'warning' && '▲'}
        {toast.tone === 'error' && '◆'}
        {toast.tone === 'success' && '●'}
        {toast.tone === 'info' && 'ℹ'}
      </div>

      <div className="toast-card__content">
        <p className="toast-card__title">{toast.title}</p>
        <p className="toast-card__message">{toast.message}</p>
        {toast.actionLabel && toast.onAction && (
          <button
            type="button"
            className="toast-card__action"
            onClick={() => {
              toast.onAction?.();
              onDismiss(toast.id, true);
            }}
          >
            {toast.actionLabel}
          </button>
        )}
      </div>

      <button
        type="button"
        className="toast-card__close"
        aria-label={t('toast.close')}
        popoverTarget={usePopover ? toast.id : undefined}
        popoverTargetAction={usePopover ? 'hide' : undefined}
        onClick={handleCloseClick}
      >
        <span aria-hidden="true">✕</span>
      </button>
    </div>
  );
}

export function ToastRegion() {
  const { t } = useTranslation();
  const toasts = useAppStore((state) => state.toasts);
  const dismissToast = useAppStore((state) => state.dismissToast);
  const regionRef = useRef<HTMLDivElement | null>(null);
  const announcedIdsRef = useRef<Set<string>>(new Set());
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [liveMessage, setLiveMessage] = useState('');
  const usePopover = supportsNativePopover();

  // Announce new toasts via ariaNotify() (when available) + pre-mounted ARIA live region
  useEffect(() => {
    const latest = toasts.at(-1);
    if (!latest || announcedIdsRef.current.has(latest.id)) return;
    announcedIdsRef.current.add(latest.id);

    if (
      document.activeElement instanceof HTMLElement &&
      !regionRef.current?.contains(document.activeElement)
    ) {
      previousFocusRef.current = document.activeElement;
    }

    const actionsSuffix = latest.actionLabel ? ` ${t('a11y.actionsAvailable')}` : '';
    const announcement = `${latest.title}: ${latest.message}${actionsSuffix}`;
    setLiveMessage(announcement);

    const docWithNotify = document as AriaNotifyDocument;
    if (typeof docWithNotify.ariaNotify === 'function') {
      try {
        docWithNotify.ariaNotify(announcement, {
          priority: latest.tone === 'error' || latest.tone === 'warning' ? 'high' : 'normal',
        });
      } catch {
        // Fallback live region already updated above
      }
    }
  }, [toasts, t]);

  const handleDismiss = (id: string, wasUserTriggered: boolean) => {
    const activeWasInsideToast = Boolean(
      document.getElementById(id)?.contains(document.activeElement)
    );
    const remaining = toasts.filter((item) => item.id !== id);
    dismissToast(id);

    if (wasUserTriggered && activeWasInsideToast) {
      window.requestAnimationFrame(() => {
        const nextToast = remaining.at(0);
        if (nextToast) {
          const nextClose = document
            .getElementById(nextToast.id)
            ?.querySelector<HTMLButtonElement>('.toast-card__close');
          nextClose?.focus();
        } else if (previousFocusRef.current && document.contains(previousFocusRef.current)) {
          previousFocusRef.current.focus();
        }
      });
    }
  };

  return (
    <div
      ref={regionRef}
      className="toast-region"
      role="region"
      aria-label={t('a11y.notificationsRegion')}
    >
      <p className="sr-only">{t('a11y.liveRegionContext')}</p>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveMessage}
      </div>

      <div className="toast-stack">
        {toasts.map((toast) => (
          <ToastCard
            key={toast.id}
            toast={toast}
            usePopover={usePopover}
            onDismiss={handleDismiss}
          />
        ))}
      </div>
    </div>
  );
}
