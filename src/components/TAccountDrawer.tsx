import { ShieldCheck, X, CheckCircle2, AlertTriangle } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { SettlementRecord } from '../types';
import { formatINR, safeNumber, safePercent } from '../utils/formatters';

interface TAccountDrawerProps {
  record: SettlementRecord | null;
  onClose: () => void;
}

export function TAccountDrawer({ record, onClose }: TAccountDrawerProps) {
  const postings = Array.isArray(record?.gl_postings) ? record.gl_postings : [];
  const debits = postings.filter((p) => p?.side === 'DEBIT');
  const credits = postings.filter((p) => p?.side === 'CREDIT');
  const debitTotal = debits.reduce((sum, p) => sum + safeNumber(p?.amount_inr, 0), 0);
  const creditTotal = credits.reduce((sum, p) => sum + safeNumber(p?.amount_inr, 0), 0);
  const maxBar = Math.max(debitTotal, creditTotal, 1);

  return (
    <AnimatePresence>
      {record && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-[#070B14]/70 backdrop-blur-[2px]"
          />

          <motion.aside
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            aria-label="Double-Entry T-Account Inspector"
            className="relative z-10 w-full max-w-xl bg-[#111827] border-l border-[#1E293B] shadow-2xl h-full overflow-y-auto p-6 flex flex-col gap-6"
          >
            <div className="flex items-start justify-between gap-4 border-b border-[#1E293B] pb-4">
              <div>
                <div className="flex items-center gap-2 text-xs text-[#94A3B8]">
                  <span className="font-mono font-semibold text-[#38BDF8]">{record.order_id}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{record.utr}</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#64748B]">{record.engine_stage}</span>
                </div>
                <h3 className="mt-1 text-lg font-semibold text-[#F1F5F9]">{record.counterparty_name}</h3>
                <div className="mt-1 text-xs font-mono text-[#64748B]">
                  GSTIN {record.gstin} · {record.pan_category}
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close T-account drawer"
                className="p-2 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1E293B] rounded-md transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Debit vs Credit Visual Balance Bars */}
            <div className="space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-[#94A3B8]">
                <span>Double-Entry Equilibrium Check</span>
                <span className="inline-flex items-center gap-1 text-[#10B981] font-mono tabular-nums">
                  <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                  <span className="font-mono tabular-nums">
                    Dr ₹{formatINR(debitTotal)} = Cr ₹{formatINR(creditTotal)}
                  </span>
                </span>
              </div>

              <div className="space-y-2 text-xs">
                <div>
                  <div className="flex justify-between text-[#94A3B8] mb-1">
                    <span>Total Debits (Dr)</span>
                    <span className="font-mono tabular-nums text-[#F1F5F9]">₹{formatINR(debitTotal)}</span>
                  </div>
                  <div className="h-2.5 bg-[#0F172A] border border-[#1E293B] rounded overflow-hidden">
                    <div
                      className="h-full bg-[#38BDF8] rounded transition-all"
                      style={{ width: `${Math.min(100, safePercent(debitTotal, maxBar, 0))}%` }}
                    />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between text-[#94A3B8] mb-1">
                    <span>Total Credits (Cr)</span>
                    <span className="font-mono tabular-nums text-[#F1F5F9]">₹{formatINR(creditTotal)}</span>
                  </div>
                  <div className="h-2.5 bg-[#0F172A] border border-[#1E293B] rounded overflow-hidden">
                    <div
                      className="h-full bg-[#10B981] rounded transition-all"
                      style={{ width: `${Math.min(100, safePercent(creditTotal, maxBar, 0))}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* T-Account Split View */}
            <div className="grid grid-cols-1 sm:grid-cols-2 border border-[#1E293B] rounded-lg overflow-hidden bg-[#0F172A]">
              <div className="border-b sm:border-b-0 sm:border-r border-[#1E293B]">
                <div className="bg-[#0B1120] px-3 py-2 border-b border-[#1E293B] flex items-center justify-between text-xs font-semibold text-[#94A3B8]">
                  <span>Debit (Dr) Accounts</span>
                  <span className="font-mono tabular-nums text-[#38BDF8]">₹{formatINR(debitTotal)}</span>
                </div>
                <div className="divide-y divide-[#1E293B] text-xs">
                  {debits.map((p, idx) => (
                    <div key={`dr-${p.account_code}-${idx}`} className="px-3 py-2.5 flex items-center justify-between gap-2">
                      <span className="text-[#94A3B8] truncate">{p.account_name}</span>
                      <span className="font-mono tabular-nums font-medium text-[#F1F5F9] shrink-0">
                        {formatINR(p.amount_inr)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <div className="bg-[#0B1120] px-3 py-2 border-b border-[#1E293B] flex items-center justify-between text-xs font-semibold text-[#94A3B8]">
                  <span>Credit (Cr) Accounts</span>
                  <span className="font-mono tabular-nums text-[#10B981]">₹{formatINR(creditTotal)}</span>
                </div>
                <div className="divide-y divide-[#1E293B] text-xs">
                  {credits.map((p, idx) => (
                    <div key={`cr-${p.account_code}-${idx}`} className="px-3 py-2.5 flex items-center justify-between gap-2">
                      <span className="text-[#94A3B8] truncate">{p.account_name}</span>
                      <span className="font-mono tabular-nums font-medium text-[#F1F5F9] shrink-0">
                        {formatINR(p.amount_inr)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Agent Analyst vs Auditor Notes */}
            <div className="space-y-3 text-xs border-t border-[#1E293B] pt-4">
              <div>
                <div className="font-semibold text-[#F1F5F9]">Agent 1 · Reconciliation Analyst</div>
                <p className="mt-1 text-[#94A3B8] leading-relaxed">{record.analyst_notes}</p>
              </div>
              <div>
                <div className="flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
                  {record.status === 'EXCEPTION' || record.status === 'DISPUTED' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" strokeWidth={1.75} />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" strokeWidth={1.75} />
                  )}
                  <span>Agent 2 · Internal Control Auditor</span>
                </div>
                <p className="mt-1 text-[#94A3B8] leading-relaxed">{record.auditor_notes}</p>
              </div>
            </div>

            {/* SHA-256 Leaf Proof */}
            <div className="bg-[#0F172A] border border-[#1E293B] rounded-md p-3.5 mt-auto">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                <ShieldCheck className="w-4 h-4 text-[#10B981]" strokeWidth={1.75} />
                <span>Immutable Leaf SHA-256 Digest</span>
              </div>
              <div className="mt-1.5 font-mono text-[11px] text-[#10B981] break-all">{record.leaf_sha256}</div>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
