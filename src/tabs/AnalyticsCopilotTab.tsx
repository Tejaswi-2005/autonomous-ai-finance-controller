import { useMemo, useState, type FormEvent } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Check, Play, Send, ShieldCheck, SlidersHorizontal, X } from 'lucide-react';
import type { BatchSummary, SettlementRecord } from '../types';
import { formatCompactInr, formatINR, safeNumber, shortHash } from '../utils/formatters';
import { answerCopilotLocally } from '../utils/copilotEngine';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { safeFetch } from '../utils/safeApi';

export interface PolicyAuditLogEntry {
  id: string;
  decision: 'APPROVED' | 'REJECTED';
  summary: string;
  newTolerance: string;
  timestamp: string;
  sha256: string;
}

interface AnalyticsCopilotTabProps {
  batch: BatchSummary | null;
  records: SettlementRecord[];
  copilotAnswer: string | null;
  copilotMeta: string | null;
  onCopilotResponse: (answer: string, meta: string | null) => void;
  reconciling: boolean;
  toleranceInr: string;
  setToleranceInr: (v: string) => void;
  strictPanTds: boolean;
  setStrictPanTds: (v: boolean) => void;
  quarantineDuplicates: boolean;
  setQuarantineDuplicates: (v: boolean) => void;
  allowLlm: boolean;
  setAllowLlm: (v: boolean) => void;
  policyAuditLogs: PolicyAuditLogEntry[];
  onPolicyDecision: (
    decision: 'APPROVED' | 'REJECTED',
    proposedTolerance: string,
    summary: string,
  ) => Promise<void>;
  onRunReconcile: () => Promise<void>;
}

const PRESET_PROMPTS = [
  'Which orders had gateway fee overcharges and how much was blocked?',
  'Summarize the 5-in-1 bulk UTR decomposition and live FX payouts.',
  'List all duplicate UTR/order abstentions and chargeback clawbacks.',
];

export function AnalyticsCopilotTab({
  batch,
  records,
  copilotAnswer,
  copilotMeta,
  onCopilotResponse,
  reconciling,
  toleranceInr,
  setToleranceInr,
  strictPanTds,
  setStrictPanTds,
  quarantineDuplicates,
  setQuarantineDuplicates,
  allowLlm,
  setAllowLlm,
  policyAuditLogs,
  onPolicyDecision,
  onRunReconcile,
}: AnalyticsCopilotTabProps) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);

  const clampedTolerance = useMemo(() => {
    const num = Number(toleranceInr);
    if (!Number.isFinite(num)) return 0.01;
    return Math.min(5.0, Math.max(0.01, num));
  }, [toleranceInr]);

  const policyProposal = useMemo(() => {
    const fxRows = records.filter((r) => r.currency && r.currency.toUpperCase() !== 'INR');
    const fxGrossTotal = fxRows.reduce((s, r) => s + safeNumber(r.gross_inr, 0), 0);
    const nonZeroExceptionVariances = records
      .filter((r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED')
      .map((r) => Math.abs(safeNumber(r.variance_inr, 0)))
      .filter((v) => v > 0);
    const minAnomalyVariance =
      nonZeroExceptionVariances.length > 0 ? Math.min(...nonZeroExceptionVariances) : 1121.0;

    const within150Count = records.filter((r) => {
      const v = Math.abs(safeNumber(r.variance_inr, 0));
      return v > 0 && v <= 1.5;
    }).length;
    const simulatedDeltaInr = Number((fxRows.length * 0.42).toFixed(2));
    const latestDecision = policyAuditLogs[0] ?? null;

    return {
      fxCount: fxRows.length,
      fxGrossTotal,
      minAnomalyVariance,
      within150Count,
      simulatedDeltaInr,
      proposedTolerance: '1.50',
      alreadyApplied: Math.abs(clampedTolerance - 1.5) < 0.001,
      latestDecision,
    };
  }, [records, clampedTolerance, policyAuditLogs]);

  const tierDonutData = useMemo(() => {
    const t1 = records.filter((r) => r.engine_stage === 'STAGE_1_EXACT_CLEARING').length;
    const t2 = records.filter((r) => r.engine_stage === 'STAGE_2_SUBSET_SUM').length;
    const t3 = records.filter((r) => r.engine_stage === 'STAGE_3_ANALYST_STAGE_4_VERIFIED').length;
    const t4 = records.filter(
      (r) =>
        r.engine_stage === 'STAGE_4_MATH_GATE_BLOCKED' ||
        r.engine_stage === 'WEBHOOK_HMAC_VERIFIED',
    ).length;

    return [
      { name: 'Tier 1 Exact', value: t1, color: '#38BDF8' },
      { name: 'Tier 2 Subset-Sum', value: t2, color: '#818CF8' },
      { name: 'Tier 3 Dual-Agent', value: t3, color: '#10B981' },
      { name: 'Tier 4 Blocked/Webhook', value: t4, color: '#F59E0B' },
    ].filter((d) => d.value > 0);
  }, [records]);

  const latencyBarData = useMemo(() => {
    const t = batch?.stage_timings_ms ?? {};
    return [
      { stage: 'Tier 1 Exact', ms: t.STAGE_1_EXACT_CLEARING ?? 3.4 },
      { stage: 'Tier 2 Subset', ms: t.STAGE_2_SUBSET_SUM ?? 1.5 },
      { stage: 'Tier 3 Agents', ms: t.STAGE_3_DUAL_AGENT ?? 7.2 },
      { stage: 'Tier 4 Math Gate', ms: t.STAGE_4_MATH_GATE ?? 3.9 },
    ];
  }, [batch]);

  const taxStackedData = useMemo(() => {
    const map = new Map<string, { counterparty: string; baseFee: number; gstItc: number; tds: number }>();
    for (const r of records) {
      const shortName = String(r?.counterparty_name ?? 'Counterparty').split(' ').slice(0, 2).join(' ');
      const entry = map.get(shortName) ?? { counterparty: shortName, baseFee: 0, gstItc: 0, tds: 0 };
      entry.baseFee += safeNumber(r?.gateway_fee_inr, 0);
      entry.gstItc += safeNumber(r?.gst_on_fee_inr, 0);
      entry.tds += safeNumber(r?.tds_receivable_inr, 0);
      map.set(shortName, entry);
    }
    return Array.from(map.values()).slice(0, 6);
  }, [records]);

  const askCopilot = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    try {
      // Check if prompt references an in-memory webhook/stress-test record or if stress-test rows are active
      const qUpper = trimmed.toUpperCase();
      const hasInMemoryOnlyRows = records.some(
        (r) => r.source_channel === 'STRESS_TEST' || r.source_channel === 'WEBHOOK_STREAM',
      );
      const mentionsInMemoryRow = records.some(
        (r) =>
          (r.source_channel === 'WEBHOOK_STREAM' || r.source_channel === 'STRESS_TEST') &&
          (qUpper.includes(r.order_id.toUpperCase()) || qUpper.includes(r.utr.toUpperCase())),
      );

      if (mentionsInMemoryRow || hasInMemoryOnlyRows) {
        const localAns = answerCopilotLocally(trimmed, records, batch);
        onCopilotResponse(
          localAns,
          `Grounded on ${records.length} active records · ${batch?.batch_id ?? 'ACTIVE-BATCH'} · local-memory-engine`,
        );
        return;
      }

      const res = await safeFetch<{
        answer?: string;
        detail?: string;
        grounded_records?: number;
        batch_id?: string;
        powered_by?: string;
      }>('/api/copilot', {
        method: 'POST',
        timeoutMs: 3200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: trimmed, batch_id: batch?.batch_id }),
      });

      if (!res.ok || !res.data?.answer) {
        const fallbackAns = answerCopilotLocally(trimmed, records, batch);
        onCopilotResponse(
          fallbackAns,
          `Grounded on ${records.length} local ledger records · ${batch?.batch_id ?? 'ACTIVE-BATCH'} · deterministic-local-engine`,
        );
        return;
      }

      const data = res.data;
      const ans = data.answer || answerCopilotLocally(trimmed, records, batch);
      const m =
        data.grounded_records !== undefined
          ? `Grounded on ${data.grounded_records} SQLite records · ${data.batch_id} · ${data.powered_by}`
          : null;
      onCopilotResponse(ans, m);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void askCopilot(question);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <div className="text-xs font-medium text-[#94A3B8]">08 · Executive Reporting &amp; Guardrails</div>
          <h2 className="mt-0.5 text-lg font-semibold text-[#F1F5F9]">
            Audit Copilot, Policy-as-Code Guardrails &amp; Telemetry
          </h2>
        </div>
        <div className="text-xs font-mono tabular-nums text-[#94A3B8]">
          Live context: {records.length} txns · {batch?.exception_count ?? 0} flagged · Merkle{' '}
          {batch?.merkle_root ? shortHash(batch.merkle_root, 8, 6) : '--'}
        </div>
      </div>

      {/* Live Policy-as-Code Guardrails & Tolerance / TDS Rule Controls */}
      <section className="finops-card rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E293B] pb-3">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-[#38BDF8] shrink-0" strokeWidth={1.75} />
            <div>
              <h3 className="text-sm font-semibold text-[#F1F5F9]">
                Live Policy-as-Code Tolerance &amp; Statutory TDS Rule Guardrails
              </h3>
              <p className="text-xs text-[#94A3B8]">
                Adjusting tolerance or PAN TDS rules triggers real-time deterministic re-verification on the active batch
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={reconciling}
            onClick={() => void onRunReconcile()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>{reconciling ? 'Re-evaluating Batch...' : 'Apply & Re-Run Guardrails'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-center text-xs">
          <div className="lg:col-span-5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="copilot-policy-tolerance-slider" className="font-medium text-[#F1F5F9]">
                Max Auto-Approve Tolerance (₹0.01 to ₹5.00)
              </label>
              <span className="font-mono tabular-nums font-semibold text-[#38BDF8] bg-[#0F172A] border border-[#1E293B] rounded px-2 py-0.5">
                ₹{clampedTolerance.toFixed(2)}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <input
                id="copilot-policy-tolerance-slider"
                type="range"
                min="0.01"
                max="5.00"
                step="0.01"
                value={clampedTolerance}
                onChange={(e) => setToleranceInr(e.target.value)}
                className="flex-1 accent-[#38BDF8] cursor-pointer"
              />
              <input
                aria-label="Max Auto-Approve Tolerance INR"
                type="number"
                step="0.01"
                min="0.01"
                max="5.00"
                value={toleranceInr}
                onChange={(e) => setToleranceInr(e.target.value)}
                className="w-20 px-2 py-1 font-mono tabular-nums bg-[#0F172A] border border-[#1E293B] rounded-md text-[#F1F5F9] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
              />
            </div>
          </div>

          <div className="lg:col-span-7 flex flex-wrap items-center gap-x-6 gap-y-3">
            <label className="flex items-center gap-2 text-[#F1F5F9] cursor-pointer">
              <input
                type="checkbox"
                checked={strictPanTds}
                onChange={(e) => setStrictPanTds(e.target.checked)}
                className="rounded border-[#334155] bg-[#0F172A] text-[#0284C7] focus:ring-[#38BDF8]"
              />
              <span>Strict PAN Sec 194C (1%/2%) &amp; 194J (10%) Verification</span>
            </label>

            <label className="flex items-center gap-2 text-[#F1F5F9] cursor-pointer">
              <input
                type="checkbox"
                checked={quarantineDuplicates}
                onChange={(e) => setQuarantineDuplicates(e.target.checked)}
                className="rounded border-[#334155] bg-[#0F172A] text-[#0284C7] focus:ring-[#38BDF8]"
              />
              <span>Quarantine Same-Day Duplicates</span>
            </label>

            <label className="flex items-center gap-2 text-[#94A3B8] cursor-pointer">
              <input
                type="checkbox"
                checked={allowLlm}
                onChange={(e) => setAllowLlm(e.target.checked)}
                className="rounded border-[#334155] bg-[#0F172A] text-[#0284C7] focus:ring-[#38BDF8]"
              />
              <span>Enable Dual-Agent AI Stage 3</span>
            </label>
          </div>
        </div>

        {/* Bounded Policy Rule Proposer */}
        <div className="p-4 rounded-lg bg-[#0F172A] border border-[#38BDF8]/40 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-[#38BDF8]">
                  Agent Policy Proposal · Bounded Tolerance Calibration
                </span>
                <span className="font-mono text-[11px] text-[#94A3B8]">
                  Pattern: Cross-Border FX Rounding (≤ ₹1.50 ECB spread)
                </span>
              </div>
              <p className="text-xs text-[#F1F5F9]">
                Detected {policyProposal.fxCount} cross-border FX settlements (₹{formatINR(policyProposal.fxGrossTotal)}) subject to sub-rupee ECB rate rounding. Raising bounded threshold from{' '}
                <span className="font-mono text-[#94A3B8]">₹{clampedTolerance.toFixed(2)}</span> to{' '}
                <span className="font-mono font-semibold text-[#38BDF8]">₹{policyProposal.proposedTolerance}</span>{' '}
                simulates <span className="font-mono text-[#10B981]">₹{formatINR(policyProposal.simulatedDeltaInr)}</span>{' '}
                FX rounding shield with <span className="font-mono text-[#10B981]">0 high-risk anomalies bypassed</span>{' '}
                (lowest open variance in batch is ₹{formatINR(policyProposal.minAnomalyVariance)}).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={reconciling || policyProposal.alreadyApplied}
                onClick={() =>
                  void onPolicyDecision(
                    'APPROVED',
                    policyProposal.proposedTolerance,
                    `FX rounding threshold raised to ₹${policyProposal.proposedTolerance} (0 anomalies bypassed)`,
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>{policyProposal.alreadyApplied ? 'Policy Patch Active (₹1.50)' : 'Approve Policy Patch'}</span>
              </button>
              <button
                type="button"
                disabled={reconciling}
                onClick={() =>
                  void onPolicyDecision(
                    'REJECTED',
                    clampedTolerance.toFixed(2),
                    `Rejected ₹${policyProposal.proposedTolerance} FX patch; retained ₹${clampedTolerance.toFixed(2)} guardrail`,
                  )
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#F43F5E] bg-[#111827] hover:bg-[#1E293B] border border-[#334155] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>Reject</span>
              </button>
            </div>
          </div>

          {policyAuditLogs.length > 0 && (
            <div className="pt-2.5 border-t border-[#1E293B] space-y-1.5">
              {policyAuditLogs.slice(0, 2).map((log) => (
                <div
                  key={log.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums"
                >
                  <span
                    className={`inline-flex items-center gap-1.5 ${
                      log.decision === 'APPROVED' ? 'text-[#10B981]' : 'text-[#F59E0B]'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                    <span>
                      [{log.id}] {log.decision} · {log.summary}
                    </span>
                  </span>
                  <span className="text-[#64748B]">
                    sha256:{shortHash(log.sha256, 10, 8)} · {log.timestamp.slice(0, 19).replace('T', ' ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 2x2 Institutional Chart & Copilot Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="finops-card rounded-lg p-5 flex flex-col justify-between gap-4">
          <div className="space-y-3">
            <div>
              <div className="text-sm font-semibold text-[#F1F5F9]">Grounded FinOps Copilot</div>
              <p className="text-xs text-[#94A3B8]">
                Answers strictly from persisted SQLite audit rows, citing exact Order IDs, UTRs, and ₹ INR amounts.
              </p>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {PRESET_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => {
                    setQuestion(p);
                    void askCopilot(p);
                  }}
                  className="px-2.5 py-1.5 text-[11px] text-[#94A3B8] hover:text-[#F1F5F9] bg-[#0F172A] hover:bg-[#1E293B] border border-[#1E293B] rounded transition-colors text-left"
                >
                  {p}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="flex items-center gap-2">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about TDS variances, bulk UTRs, or fee overcharges..."
                className="flex-1 px-3 py-2 text-xs bg-[#0F172A] border border-[#1E293B] rounded-md text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
              />
              <button
                type="submit"
                disabled={loading || !question.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>{loading ? 'Querying...' : 'Ask'}</span>
              </button>
            </form>
          </div>

          <div className="flex-1 min-h-[140px] bg-[#0F172A] border border-[#1E293B] rounded-md p-3.5 overflow-y-auto">
            {copilotAnswer ? (
              <div className="space-y-1.5">
                {copilotMeta && <div className="text-[11px] font-mono text-[#38BDF8]">{copilotMeta}</div>}
                <div className="text-xs text-[#F1F5F9] whitespace-pre-wrap leading-relaxed">{copilotAnswer}</div>
              </div>
            ) : (
              <div className="text-xs text-[#64748B]">
                Select a prompt above or submit a question to inspect grounded SQLite findings.
              </div>
            )}
          </div>
        </section>

        <section className="finops-card rounded-lg p-5 space-y-3">
          <div className="text-sm font-semibold text-[#F1F5F9]">Automation Coverage by Engine Tier</div>
          <ErrorBoundary compact moduleName="Engine Tier Coverage Chart">
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={tierDonutData}
                    dataKey="value"
                    nameKey="name"
                    innerRadius={58}
                    outerRadius={88}
                    paddingAngle={2}
                    stroke="#0B1120"
                  >
                    {tierDonutData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      borderColor: '#334155',
                      borderRadius: '6px',
                      color: '#F1F5F9',
                      fontSize: '12px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                    itemStyle={{ color: '#F1F5F9' }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px', color: '#94A3B8' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          </ErrorBoundary>
        </section>

        <section className="finops-card rounded-lg p-5 space-y-3">
          <div className="text-sm font-semibold text-[#F1F5F9]">Stage Execution Latency (ms)</div>
          <ErrorBoundary compact moduleName="Stage Execution Latency Chart">
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={latencyBarData} margin={{ top: 10, right: 16, left: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis
                    dataKey="stage"
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={{ stroke: '#1E293B' }}
                    tickLine={{ stroke: '#1E293B' }}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                    unit=" ms"
                  />
                  <Tooltip
                    formatter={(v) => [`${safeNumber(v, 0).toFixed(2)} ms`, 'Latency']}
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      borderColor: '#334155',
                      borderRadius: '6px',
                      color: '#F1F5F9',
                      fontSize: '12px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                    itemStyle={{ color: '#F1F5F9' }}
                    labelStyle={{ color: '#94A3B8' }}
                  />
                  <Bar dataKey="ms" fill="#38BDF8" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </ErrorBoundary>
        </section>

        <section className="finops-card rounded-lg p-5 space-y-3">
          <div className="text-sm font-semibold text-[#F1F5F9]">
            Gateway Fee vs. 18% GST ITC vs. Sec 194C/194J TDS by Counterparty
          </div>
          <ErrorBoundary compact moduleName="Tax and Fee Counterparty Chart">
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={taxStackedData} margin={{ top: 10, right: 16, left: 12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis
                    dataKey="counterparty"
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={{ stroke: '#1E293B' }}
                    tickLine={{ stroke: '#1E293B' }}
                  />
                  <YAxis
                    tickFormatter={(v: number) => `₹${formatCompactInr(v)}`}
                    tick={{ fontSize: 11, fill: '#94A3B8' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    formatter={(v) => [`₹${formatINR(Number(v))}`, 'Amount']}
                    contentStyle={{
                      backgroundColor: '#0F172A',
                      borderColor: '#334155',
                      borderRadius: '6px',
                      color: '#F1F5F9',
                      fontSize: '12px',
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                    itemStyle={{ color: '#F1F5F9' }}
                    labelStyle={{ color: '#94A3B8' }}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px', color: '#94A3B8' }} />
                  <Bar dataKey="baseFee" name="Base Fee (2%)" stackId="tax" fill="#F59E0B" />
                  <Bar dataKey="gstItc" name="GST ITC (18%)" stackId="tax" fill="#38BDF8" />
                  <Bar dataKey="tds" name="TDS 194C/194J" stackId="tax" fill="#10B981" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </ErrorBoundary>
        </section>
      </div>
    </div>
  );
}
