import { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { AlertTriangle, Check, CheckCircle2, Copy, FileText, Send, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { RecoveryTicket, SettlementRecord } from '../types';
import { classifyAnomaly, formatCompactInr, formatINR, safeNumber, safePercent, shortHash } from '../utils/formatters';
import { ErrorBoundary } from '../components/ErrorBoundary';

function isAmbiguousDuplicate(rec: SettlementRecord): boolean {
  const code = String(rec.reason_code || '').toUpperCase();
  const utr = String(rec.utr || '').toUpperCase();
  const notes = String(rec.auditor_notes || '').toUpperCase();
  return (
    code.includes('DUPLICATE') ||
    code.includes('ABSTAIN') ||
    code.includes('REPLAY') ||
    utr.includes('REPLAY') ||
    utr.includes('DUP') ||
    notes.includes('DUPLICATE') ||
    notes.includes('ABSTAIN')
  );
}

interface ExceptionQueueTabProps {
  records: SettlementRecord[];
  recoveryTickets: RecoveryTicket[];
  selectedId?: number | null;
  onSelectId?: (id: number | null) => void;
  onResolve: (
    auditId: number,
    action: 'CONTROLLER_APPROVED' | 'DISPUTED' | 'RECOVERY_SUBMITTED',
    note: string,
  ) => Promise<void>;
}

const CATEGORY_COLORS: Record<string, string> = {
  FEE_DISCREPANCY: '#F59E0B',
  CHARGEBACK_CLAWBACK: '#F43F5E',
  ORPHAN_LEDGER: '#818CF8',
  AMBIGUOUS_DUPLICATE: '#38BDF8',
};

export function ExceptionQueueTab({
  records,
  recoveryTickets,
  selectedId: controlledSelectedId,
  onSelectId,
  onResolve,
}: ExceptionQueueTabProps) {
  const anomalies = useMemo(
    () =>
      records.filter(
        (r) =>
          r.status === 'EXCEPTION' ||
          r.status === 'DISPUTED' ||
          r.status === 'CONTROLLER_APPROVED' ||
          r.status === 'RECOVERY_SUBMITTED',
      ),
    [records],
  );

  const openQueue = useMemo(
    () => anomalies.filter((r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED'),
    [anomalies],
  );

  const [localSelectedId, setLocalSelectedId] = useState<number | null>(null);
  const selectedId = controlledSelectedId !== undefined ? controlledSelectedId : localSelectedId;
  const setSelectedId = (id: number | null) => {
    if (onSelectId) {
      onSelectId(id);
    } else {
      setLocalSelectedId(id);
    }
  };

  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState(false);

  const activeRecord = useMemo(() => {
    if (selectedId) {
      const found = anomalies.find((a) => a.id === selectedId);
      if (found) return found;
    }
    return openQueue[0] ?? anomalies[0] ?? null;
  }, [anomalies, openQueue, selectedId]);

  const duplicateAbstentions = useMemo(
    () => anomalies.filter((r) => isAmbiguousDuplicate(r)),
    [anomalies],
  );

  const activeAbstentionDetails = useMemo(() => {
    if (!activeRecord || !isAmbiguousDuplicate(activeRecord)) return null;

    const sameUtrCollisions = records.filter(
      (r) => r.id !== activeRecord.id && r.utr === activeRecord.utr,
    );
    const sameOrderCollisions = records.filter(
      (r) => r.id !== activeRecord.id && r.order_id === activeRecord.order_id,
    );

    const isSameDayGstinDup =
      sameUtrCollisions.length === 0 &&
      sameOrderCollisions.length === 0 &&
      String(activeRecord.order_id || '').includes('DUP');

    const collisionType =
      sameUtrCollisions.length > 0
        ? 'Duplicate UTR Replay Collision (Multiple Orders Claiming Same Bank UTR)'
        : isSameDayGstinDup
          ? `Same-Day Identical Amount Collision (GSTIN ${activeRecord.gstin} · ₹${formatINR(activeRecord.gross_inr)})`
          : 'Same-Day Duplicate Order Collision (Single Order Settled Across Multiple UTRs)';

    const stoppingRule =
      sameUtrCollisions.length > 0
        ? 'Rule DUP-01 · Injective UTR-to-Order Cardinality Guard: count(orders per UTR) > 1'
        : isSameDayGstinDup
          ? 'Rule DUP-02 · Same-Day Counterparty GSTIN + Exact Amount Guard: count(same_day_gstin_amt) > 1'
          : 'Rule DUP-02 · Single-Settlement Order Guard: count(UTRs per order_id) > 1';

    const collidingSiblings = sameUtrCollisions.length > 0 ? sameUtrCollisions : sameOrderCollisions;

    return {
      collisionType,
      stoppingRule,
      collidingSiblings,
    };
  }, [activeRecord, records]);

  const scatterPoints = useMemo(() => {
    return anomalies.map((rec) => {
      const info = classifyAnomaly(rec);
      return {
        id: rec.id,
        order_id: rec.order_id,
        counterparty: rec.counterparty_name,
        category: info.category,
        exposure: Number(info.exposureInr.toFixed(2)),
        severity: info.severity,
        status: rec.status,
      };
    });
  }, [anomalies]);

  const disputeNotice = useMemo(() => {
    if (!activeRecord) return '';
    return [
      `FORMAL SETTLEMENT DISPUTE / VARIANCE NOTICE`,
      `Order ID: ${activeRecord.order_id} | UTR: ${activeRecord.utr}`,
      `Counterparty: ${activeRecord.counterparty_name} (GSTIN: ${activeRecord.gstin})`,
      `Reason Code: ${activeRecord.reason_code}`,
      `Expected Net Settlement: INR ${formatINR(activeRecord.expected_net_inr)}`,
      `Actual Nodal Bank Credit: INR ${formatINR(activeRecord.settled_inr)}`,
      `Detected Variance: INR ${formatINR(activeRecord.variance_inr)}`,
      `Control Finding: ${activeRecord.auditor_notes}`,
      `Leaf SHA-256 Proof: ${activeRecord.leaf_sha256}`,
    ].join('\n');
  }, [activeRecord]);

  const recoveryClaimPacket = useMemo(() => {
    if (!activeRecord) return null;
    const info = classifyAnomaly(activeRecord);
    const utrUpper = String(activeRecord.utr || '').toUpperCase();
    const codeUpper = String(activeRecord.reason_code || '').toUpperCase();
    const notesUpper = String(activeRecord.auditor_notes || '').toUpperCase();
    const isFeeItem =
      info.category === 'FEE_DISCREPANCY' ||
      utrUpper.includes('FEE_ERR') ||
      codeUpper.includes('FEE') ||
      notesUpper.includes('GATEWAY FEE');
    const isChargebackItem =
      info.category === 'CHARGEBACK_CLAWBACK' ||
      codeUpper.includes('CHARGEBACK') ||
      utrUpper.includes('CHGBK') ||
      notesUpper.includes('CLAWBACK');

    if (!isFeeItem && !isChargebackItem) return null;

    const gross = safeNumber(activeRecord.gross_inr, 0);
    const contractedFee = safeNumber(activeRecord.gateway_fee_inr, 0);
    const variance = Math.abs(safeNumber(activeRecord.variance_inr, 0));
    const claimAmount = variance > 0 ? variance : Math.abs(safeNumber(activeRecord.settled_inr, 0));

    const contractedRatePct = gross > 0 ? ((contractedFee / gross) * 100).toFixed(2) : '2.00';
    const billedFeeApprox = isFeeItem ? contractedFee + claimAmount / 1.18 : 0;
    const billedRatePct =
      isFeeItem && gross > 0 ? ((billedFeeApprox / gross) * 100).toFixed(2) : '100.00';

    const existingTicket = recoveryTickets.find((t) => t.auditId === activeRecord.id) ?? null;

    return {
      claimType: isFeeItem ? 'FEE_DISCREPANCY' : 'CHARGEBACK_CLAWBACK',
      label: isFeeItem ? 'Razorpay MDR Fee Overcharge Clawback' : 'Chargeback Settlement Reversal Claim',
      rateComparison: isFeeItem
        ? `Contracted ${contractedRatePct}% MDR vs. Billed ${billedRatePct}% MDR (+18% GST differential)`
        : `Unauthorized Debit Clawback (₹${formatINR(Math.abs(safeNumber(activeRecord.settled_inr, 0)))} reversed)`,
      claimAmount,
      existingTicket,
    };
  }, [activeRecord, recoveryTickets]);

  const handleDecision = async (
    action: 'CONTROLLER_APPROVED' | 'DISPUTED' | 'RECOVERY_SUBMITTED',
  ) => {
    if (!activeRecord) return;
    setSubmitting(true);
    try {
      const customNote =
        action === 'RECOVERY_SUBMITTED' && recoveryClaimPacket
          ? `${recoveryClaimPacket.label}: ₹${formatINR(recoveryClaimPacket.claimAmount)} (${recoveryClaimPacket.rateComparison})${note ? ` · ${note}` : ''}`
          : note;
      await onResolve(activeRecord.id, action, customNote);
      setNote('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyNotice = async () => {
    if (!disputeNotice) return;
    try {
      await navigator.clipboard.writeText(disputeNotice);
      setCopiedNotice(true);
      setTimeout(() => setCopiedNotice(false), 1800);
    } catch {
      // Clipboard fallback ignored if blocked
    }
  };

  return (
    <div className="space-y-6">
      {/* Visual Centerpiece: Exposure x Risk Quadrant Scatter Matrix */}
      <section className="finops-card rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#1E293B] pb-4">
          <div>
            <div className="text-xs font-medium text-[#94A3B8]">07 · Anomaly &amp; Dispute Resolution</div>
            <h2 className="mt-0.5 text-lg font-semibold text-[#F1F5F9]">
              Exposure × Risk Quadrant Scatter Matrix
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs text-[#94A3B8]">
            {Object.entries(CATEGORY_COLORS).map(([cat, color]) => (
              <span key={cat} className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
                <span>{cat.replace(/_/g, ' ')}</span>
              </span>
            ))}
          </div>
        </div>

        <ErrorBoundary compact moduleName="Exposure Scatter Matrix">
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ScatterChart margin={{ top: 12, right: 20, bottom: 12, left: 12 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis
                  type="number"
                  dataKey="exposure"
                  name="Exposure (₹)"
                  tickFormatter={(v: number) => `₹${formatCompactInr(v)}`}
                  tick={{ fontSize: 11, fill: '#94A3B8' }}
                  axisLine={{ stroke: '#1E293B' }}
                  tickLine={{ stroke: '#1E293B' }}
                />
                <YAxis
                  type="number"
                  dataKey="severity"
                  name="Risk Severity"
                  domain={[40, 100]}
                  tick={{ fontSize: 11, fill: '#94A3B8' }}
                  axisLine={{ stroke: '#1E293B' }}
                  tickLine={{ stroke: '#1E293B' }}
                />
                <ZAxis range={[90, 220]} />
                <Tooltip
                  cursor={{ strokeDasharray: '3 3', stroke: '#334155' }}
                  formatter={(val, name) =>
                    name === 'Exposure (₹)' ? [`₹${formatINR(Number(val))}`, name] : [val, name]
                  }
                  content={({ active, payload }) => {
                    if (!active || !payload?.length) return null;
                    const pt = payload[0].payload as (typeof scatterPoints)[number];
                    return (
                      <div className="bg-[#0F172A] border border-[#334155] rounded-md p-2.5 shadow-xl text-xs space-y-1">
                        <div className="font-mono tabular-nums font-semibold text-[#38BDF8]">{pt.order_id}</div>
                        <div className="text-[#94A3B8]">{pt.counterparty}</div>
                        <div className="font-mono tabular-nums text-[#F1F5F9]">
                          Exposure: ₹{formatINR(pt.exposure)} · Risk {pt.severity}/100
                        </div>
                      </div>
                    );
                  }}
                />
                <Scatter
                  data={scatterPoints}
                  onClick={(point) => {
                    const id = (point as { id?: number })?.id;
                    if (id) setSelectedId(id);
                  }}
                  className="cursor-pointer"
                >
                  {scatterPoints.map((pt) => (
                    <Cell
                      key={pt.id}
                      fill={CATEGORY_COLORS[pt.category] ?? '#38BDF8'}
                      stroke={activeRecord?.id === pt.id ? '#F1F5F9' : '#0B1120'}
                      strokeWidth={activeRecord?.id === pt.id ? 2.5 : 1}
                    />
                  ))}
                </Scatter>
              </ScatterChart>
            </ResponsiveContainer>
          </div>
        </ErrorBoundary>
      </section>

      {/* Queue List + Controller Resolution Workbench */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <section className="lg:col-span-5 finops-card rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-[#1E293B] flex items-center justify-between bg-[#0F172A]">
            <h3 className="text-sm font-semibold text-[#F1F5F9]">Quarantined Anomalies</h3>
            <span className="text-xs font-mono text-[#94A3B8] tabular-nums">
              {openQueue.length} open · {anomalies.length} total
            </span>
          </div>

          <div className="divide-y divide-[#1E293B] max-h-[520px] overflow-y-auto">
            {anomalies.map((rec) => {
              const info = classifyAnomaly(rec);
              const isSelected = activeRecord?.id === rec.id;
              return (
                <button
                  key={rec.id}
                  type="button"
                  onClick={() => setSelectedId(rec.id)}
                  className={`w-full text-left px-4 py-3 transition-colors ${
                    isSelected ? 'bg-[#0284C7]/15 border-l-2 border-l-[#38BDF8]' : 'hover:bg-[#0F172A]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-mono tabular-nums font-semibold text-[#38BDF8]">{rec.order_id}</span>
                    <span
                      className={`font-mono font-medium ${
                        rec.status === 'CONTROLLER_APPROVED' || rec.status === 'RECOVERY_SUBMITTED'
                          ? 'text-[#10B981]'
                          : rec.status === 'DISPUTED'
                            ? 'text-[#F43F5E]'
                            : 'text-[#F59E0B]'
                      }`}
                    >
                      {rec.status}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-[#F1F5F9] truncate">{rec.counterparty_name}</div>
                  <div className="mt-1 flex items-center justify-between text-[11px] font-mono text-[#64748B]">
                    <span>{info.category}</span>
                    <span className="tabular-nums text-[#F1F5F9]">Exposure ₹{formatINR(info.exposureInr)}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section className="lg:col-span-7 finops-card rounded-lg p-6 space-y-5">
          {!activeRecord ? (
            <div className="text-xs text-[#64748B] py-8 text-center">No anomalies in queue.</div>
          ) : (
            <>
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1E293B] pb-4">
                <div>
                  <div className="flex items-center gap-2 text-xs text-[#94A3B8] font-mono">
                    <span className="text-[#38BDF8] font-semibold">{activeRecord.order_id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeRecord.utr}</span>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#F59E0B]">{activeRecord.reason_code}</span>
                  </div>
                  <h3 className="mt-1 text-base font-semibold text-[#F1F5F9]">
                    Controller Resolution Workbench · {activeRecord.counterparty_name}
                  </h3>
                </div>

                {!activeAbstentionDetails && duplicateAbstentions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedId(duplicateAbstentions[0].id)}
                    className="px-3 py-1.5 text-xs font-medium text-[#38BDF8] bg-[#0F172A] hover:bg-[#1E293B] border border-[#38BDF8]/40 rounded-md transition-colors whitespace-nowrap"
                  >
                    Inspect Ambiguous Duplicate ({duplicateAbstentions.length})
                  </button>
                )}
              </div>

              {/* Explicit "Why the Agent Abstained" Panel for Ambiguous Duplicates */}
              {activeAbstentionDetails && (
                <div className="p-4 bg-[#0F172A] border border-[#38BDF8]/40 rounded-lg space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#38BDF8]">
                      <ShieldAlert className="w-4 h-4 text-[#38BDF8] shrink-0" strokeWidth={1.75} />
                      <span>Why the Agent Abstained — Deterministic Stopping Rule</span>
                    </div>
                    <span className="text-[11px] font-mono text-[#F59E0B]">
                      ABSTENTION_REQUIRED · Human Controller Sign-Off Enforced
                    </span>
                  </div>

                  <p className="text-xs text-[#F1F5F9] leading-relaxed">
                    Although <span className="font-mono text-[#10B981]">expected_net_paise === settled_paise</span>{' '}
                    (₹{formatINR(activeRecord.variance_inr)} arithmetic delta), Stage 4 refused auto-clearing into
                    Account 1010 because arithmetic equality is non-injective when ledger keys collide. Auto-matching
                    here would risk double-crediting revenue or misapplying a replayed UTR.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 bg-[#111827] border border-[#1E293B] rounded-md">
                      <div className="text-[11px] text-[#64748B]">Collision Pattern Detected</div>
                      <div className="mt-1 font-medium text-[#F1F5F9]">{activeAbstentionDetails.collisionType}</div>
                    </div>
                    <div className="p-3 bg-[#111827] border border-[#1E293B] rounded-md">
                      <div className="text-[11px] text-[#64748B]">Deterministic Stopping Rule Fired</div>
                      <div className="mt-1 font-mono text-[11px] text-[#38BDF8]">
                        {activeAbstentionDetails.stoppingRule}
                      </div>
                    </div>
                  </div>

                  {activeAbstentionDetails.collidingSiblings.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                      <span className="text-[11px] text-[#94A3B8]">Colliding Sibling Record(s):</span>
                      {activeAbstentionDetails.collidingSiblings.map((sib) => (
                        <button
                          key={`sib-${sib.id}-${sib.utr}`}
                          type="button"
                          onClick={() => setSelectedId(sib.id)}
                          className="px-2.5 py-1 text-[11px] font-mono text-[#F1F5F9] bg-[#111827] hover:bg-[#1E293B] border border-[#334155] rounded transition-colors"
                        >
                          {sib.order_id} · {sib.utr} (₹{formatINR(sib.settled_inr)})
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Paisa-Variance Ruler */}
              <div className="p-4 bg-[#0F172A] border border-[#1E293B] rounded-md space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#F1F5F9]">Paisa-Variance Ruler</span>
                  <span className="font-mono font-semibold text-[#F43F5E] tabular-nums">
                    Variance ₹{formatINR(activeRecord.variance_inr)}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                  <div>
                    <div className="text-[11px] text-[#64748B]">Expected Net</div>
                    <div className="font-semibold text-[#F1F5F9]">₹{formatINR(activeRecord.expected_net_inr)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#64748B]">Bank Settled</div>
                    <div className="font-semibold text-[#F1F5F9]">₹{formatINR(activeRecord.settled_inr)}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#64748B]">Delta (Paise)</div>
                    <div className="font-semibold text-[#F43F5E]">
                      {Math.round(safeNumber(activeRecord.variance_inr, 0) * 100).toLocaleString('en-IN')} p
                    </div>
                  </div>
                </div>
                <div className="h-2 bg-[#1E293B] rounded-full overflow-hidden flex">
                  <div
                    className="h-full bg-[#10B981]"
                    style={{
                      width: `${Math.max(
                        10,
                        Math.min(
                          92,
                          safeNumber(activeRecord.expected_net_inr, 0) > 0
                            ? safePercent(
                                Math.max(0, safeNumber(activeRecord.settled_inr, 0)),
                                activeRecord.expected_net_inr,
                                20,
                              )
                            : 20,
                        ),
                      )}%`,
                    }}
                  />
                  <div className="h-full bg-[#F43F5E] flex-1" />
                </div>
              </div>

              {/* Auto-Assemble Razorpay Recovery Claim Panel for FEE_DISCREPANCY & CHARGEBACK_CLAWBACK */}
              {recoveryClaimPacket && (
                <div className="p-4 bg-[#0F172A] border border-[#10B981]/35 rounded-lg space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#10B981]">
                      <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" strokeWidth={1.75} />
                      <span>Auto-Assemble Razorpay Recovery Claim</span>
                    </div>
                    <span className="font-mono text-[11px] text-[#94A3B8]">
                      {recoveryClaimPacket.claimType}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                    <div className="p-2.5 bg-[#111827] border border-[#1E293B] rounded">
                      <div className="text-[10px] text-[#64748B]">Order / UTR Reference</div>
                      <div className="mt-0.5 font-mono font-semibold text-[#38BDF8] truncate">
                        {activeRecord.order_id} · {activeRecord.utr}
                      </div>
                    </div>
                    <div className="p-2.5 bg-[#111827] border border-[#1E293B] rounded">
                      <div className="text-[10px] text-[#64748B]">Counterparty GSTIN</div>
                      <div className="mt-0.5 font-mono text-[#F1F5F9]">{activeRecord.gstin}</div>
                    </div>
                    <div className="p-2.5 bg-[#111827] border border-[#1E293B] rounded">
                      <div className="text-[10px] text-[#64748B]">Exact ₹ Recovery Amount</div>
                      <div className="mt-0.5 font-mono font-bold tabular-nums text-[#10B981]">
                        ₹{formatINR(recoveryClaimPacket.claimAmount)}
                      </div>
                    </div>
                  </div>

                  <div className="p-2.5 bg-[#111827] border border-[#1E293B] rounded text-[11px] space-y-1 font-mono">
                    <div className="text-[#F1F5F9]">{recoveryClaimPacket.rateComparison}</div>
                    <div className="text-[#64748B] truncate">
                      Leaf SHA-256 Digest: {activeRecord.leaf_sha256}
                    </div>
                  </div>

                  {activeRecord.status === 'RECOVERY_SUBMITTED' ? (
                    <div className="flex items-center justify-between gap-2 p-2.5 bg-[#10B981]/15 border border-[#10B981]/30 rounded text-xs font-mono text-[#10B981]">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                        <span>
                          RECOVERY_SUBMITTED ·{' '}
                          {recoveryClaimPacket.existingTicket
                            ? `${recoveryClaimPacket.existingTicket.ticketId} (${recoveryClaimPacket.existingTicket.submittedAt.slice(0, 19).replace('T', ' ')} UTC)`
                            : 'Logged to 1430 Recovery Receivable'}
                        </span>
                      </span>
                      <span className="font-semibold tabular-nums">
                        ₹{formatINR(recoveryClaimPacket.claimAmount)}
                      </span>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <span className="text-[11px] text-[#94A3B8]">
                        Posts claim to Acct 1430 &amp; updates ₹ Recovered / Claimed on 01 Treasury Pulse
                      </span>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleDecision('RECOVERY_SUBMITTED')}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-[#070B14] bg-[#10B981] hover:bg-[#34D399] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" strokeWidth={1.75} />
                        <span>Submit Recovery Claim</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Formal Dispute Notice Generator */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
                    <FileText className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.75} />
                    <span>Formal Gateway / Vendor Dispute Notice</span>
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyNotice}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-[#F1F5F9] bg-[#0F172A] hover:bg-[#1E293B] border border-[#334155] rounded transition-colors"
                  >
                    <Copy className="w-3 h-3 text-[#94A3B8]" strokeWidth={1.75} />
                    <span>{copiedNotice ? 'Copied' : 'Copy Notice'}</span>
                  </button>
                </div>
                <pre className="p-3 bg-[#0F172A] border border-[#1E293B] rounded-md text-[11px] font-mono text-[#94A3B8] whitespace-pre-wrap leading-relaxed">
                  {disputeNotice}
                </pre>
              </div>

              {/* Controller Sign-off Actions */}
              <div className="space-y-3 border-t border-[#1E293B] pt-4">
                <input
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Enter Controller sign-off justification or gateway ticket ID..."
                  className="w-full px-3 py-2 text-xs bg-[#0F172A] border border-[#1E293B] rounded-md text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
                />
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleDecision('CONTROLLER_APPROVED')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                  >
                    <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>Approve with Variance Journal</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleDecision('DISPUTED')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-[#F43F5E] bg-[#F43F5E]/15 hover:bg-[#F43F5E]/25 border border-[#F43F5E]/30 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>Raise Gateway Dispute</span>
                  </button>
                </div>
              </div>

              {/* Immutable Audit Timeline */}
              <div className="border-t border-[#1E293B] pt-4 space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                  <ShieldCheck className="w-4 h-4 text-[#10B981]" strokeWidth={1.75} />
                  <span>Immutable Audit Timeline (SHA-256 Leaf Commits)</span>
                </div>
                <div className="space-y-2 max-h-40 overflow-y-auto text-xs">
                  {anomalies.slice(0, 6).map((item) => (
                    <div
                      key={`tl-${item.id}`}
                      className="flex items-center justify-between gap-3 px-3 py-2 bg-[#0F172A] border border-[#1E293B] rounded"
                    >
                      <div className="min-w-0 truncate">
                        <span className="font-mono font-semibold text-[#38BDF8]">{item.order_id}</span>
                        <span className="text-[#94A3B8]"> · {item.status} · {item.reason_code}</span>
                      </div>
                      <span className="font-mono text-[11px] text-[#10B981] shrink-0">
                        {shortHash(item.leaf_sha256, 8, 6)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
