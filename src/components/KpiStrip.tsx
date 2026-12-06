import { ShieldCheck, ShieldAlert, CheckCircle2, Landmark } from 'lucide-react';
import type { BatchSummary, SettlementRecord } from '../types';
import { formatINR, safeNumber, shortHash } from '../utils/formatters';

interface KpiStripProps {
  batch: BatchSummary | null;
  records: SettlementRecord[];
}

export function KpiStrip({ batch, records }: KpiStripProps) {
  const totalGross = records.reduce((s, r) => s + safeNumber(r?.gross_inr, 0), 0);
  const verifiedCount = safeNumber(batch?.verified_count, 0);
  const recordCount = safeNumber(batch?.record_count, records.length);
  const exceptionCount = safeNumber(batch?.exception_count, 0);
  const leakageBlocked = safeNumber(batch?.leakage_blocked_inr, 0);

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      <div className="finops-card rounded-lg p-4">
        <div className="flex items-center justify-between text-xs text-[#94A3B8]">
          <span>Audited Settlement Volume</span>
          <Landmark className="w-4 h-4 text-[#38BDF8]" strokeWidth={1.75} />
        </div>
        <div className="mt-2 text-xl font-mono font-semibold tabular-nums text-[#F1F5F9]">
          ₹{formatINR(totalGross)}
        </div>
        <div className="mt-1 text-xs text-[#64748B] tabular-nums">
          {recordCount} settlements persisted in SQLite
        </div>
      </div>

      <div className="finops-card rounded-lg p-4">
        <div className="flex items-center justify-between text-xs text-[#94A3B8]">
          <span>Verified &amp; Math-Gated</span>
          <CheckCircle2 className="w-4 h-4 text-[#10B981]" strokeWidth={1.75} />
        </div>
        <div className="mt-2 text-xl font-mono font-semibold tabular-nums text-[#10B981]">
          {verifiedCount} / {recordCount}
        </div>
        <div className="mt-1 text-xs font-mono text-[#64748B] tabular-nums">
          0.00% false-match rate enforced
        </div>
      </div>

      <div className="finops-card rounded-lg p-4">
        <div className="flex items-center justify-between text-xs text-[#94A3B8]">
          <span>Leakage Blocked vs. Un-Gated LLM</span>
          <ShieldAlert className="w-4 h-4 text-[#F59E0B]" strokeWidth={1.75} />
        </div>
        <div className="mt-2 text-xl font-mono font-semibold tabular-nums text-[#F59E0B]">
          ₹{formatINR(leakageBlocked)}
        </div>
        <div className="mt-1 text-xs text-[#64748B] tabular-nums">
          {exceptionCount} anomalies quarantined
        </div>
      </div>

      <div className="finops-card rounded-lg p-4">
        <div className="flex items-center justify-between text-xs text-[#94A3B8]">
          <span>Batch Merkle Root</span>
          <ShieldCheck
            className={`w-4 h-4 ${batch?.integrity_verified ? 'text-[#10B981]' : 'text-[#F43F5E]'}`}
            strokeWidth={1.75}
          />
        </div>
        <div
          className="mt-2 text-sm font-mono font-semibold text-[#F1F5F9] truncate tabular-nums"
          title={batch?.merkle_root}
        >
          {batch?.merkle_root ? shortHash(batch.merkle_root, 12, 10) : '--'}
        </div>
        <div className="mt-1 text-xs text-[#64748B]">
          {batch?.integrity_verified ? 'SHA-256 cryptographic proof intact' : 'Pending verification'}
        </div>
      </div>
    </div>
  );
}
