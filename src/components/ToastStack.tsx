import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle2, AlertTriangle, X, ShieldCheck } from 'lucide-react';
import { shortHash } from '../utils/formatters';

export interface ToastItem {
  id: string;
  title: string;
  detail: string;
  digest?: string;
  tone: 'success' | 'warning' | 'error';
}

interface ToastStackProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export function ToastStack({ toasts, onDismiss }: ToastStackProps) {
  return (
    <div
      aria-live="polite"
      aria-label="Audit Notifications"
      className="fixed bottom-5 right-5 z-50 flex flex-col gap-2.5 max-w-sm w-full pointer-events-none"
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <motion.div
            key={toast.id}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
            className="pointer-events-auto bg-[#111827] border border-[#1E293B] border-t border-t-slate-700/60 rounded-lg p-3.5 shadow-2xl flex items-start gap-3"
          >
            {toast.tone === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0 mt-0.5" strokeWidth={1.75} />
            ) : (
              <AlertTriangle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  toast.tone === 'error' ? 'text-[#F43F5E]' : 'text-[#F59E0B]'
                }`}
                strokeWidth={1.75}
              />
            )}

            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="text-xs font-semibold text-[#F1F5F9]">{toast.title}</div>
              <div className="text-xs text-[#94A3B8] leading-snug">{toast.detail}</div>
              {toast.digest && (
                <div className="pt-1 flex items-center gap-1 text-[11px] font-mono text-[#10B981]">
                  <ShieldCheck className="w-3 h-3 shrink-0" strokeWidth={1.75} />
                  <span>SHA-256 {shortHash(toast.digest, 10, 8)}</span>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
              className="p-1 text-[#64748B] hover:text-[#F1F5F9] rounded transition-colors shrink-0"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
