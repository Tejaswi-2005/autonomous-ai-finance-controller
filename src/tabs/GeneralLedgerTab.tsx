import { useMemo, useState } from 'react';
import { Calculator, Download, FileSpreadsheet, GitCompare, Search, ShieldCheck } from 'lucide-react';
import type { BatchSummary, SettlementRecord } from '../types';
import { formatINR, safeNumber, safePercent, shortHash } from '../utils/formatters';
import { TAccountDrawer } from '../components/TAccountDrawer';
import { TaxRuleInspectorModal } from '../components/TaxRuleInspectorModal';

interface GeneralLedgerTabProps {
  batch: BatchSummary | null;
  records: SettlementRecord[];
}

export function GeneralLedgerTab({ batch, records }: GeneralLedgerTabProps) {
  const [selectedRecord, setSelectedRecord] = useState<SettlementRecord | null>(null);
  const [search, setSearch] = useState('');
  const [taxModalOpen, setTaxModalOpen] = useState(false);
  const [showSnapshotDiff, setShowSnapshotDiff] = useState(false);

  const snapshotComparison = useMemo(() => {
    let currentSuspense = 0;
    let currentApprovedVar = 0;
    let currentDisputedRec = 0;

    for (const r of records) {
      const postings = Array.isArray(r?.gl_postings) ? r.gl_postings : [];
      for (const p of postings) {
        const amt = safeNumber(p?.amount_inr, 0);
        if (p?.account_code === '2190') currentSuspense += amt;
        if (p?.account_code === '5190') currentApprovedVar += amt;
        if (p?.account_code === '1430') currentDisputedRec += amt;
      }
    }

    const currentVerified = records.filter(
      (r) => r.status === 'VERIFIED' || r.status === 'CONTROLLER_APPROVED',
    ).length;
    const currentOpen = records.filter(
      (r) => r.status === 'EXCEPTION' || r.status === 'DISPUTED',
    ).length;
    const currentMerkle = batch?.merkle_root ?? '--';

    const init = batch?.initial_snapshot;
    const initialVerified = init?.verified_count ?? currentVerified;
    const initialOpen = init?.exception_count ?? currentOpen;
    const initialSuspense = safeNumber(init?.suspense_balance_inr, currentSuspense);
    const initialApprovedVar = safeNumber(init?.approved_variance_inr, currentApprovedVar);
    const initialDisputedRec = safeNumber(init?.disputed_receivable_inr, currentDisputedRec);
    const initialMerkle = init?.merkle_root ?? currentMerkle;

    const merkleChanged =
      initialMerkle !== '--' && currentMerkle !== '--' && initialMerkle !== currentMerkle;
    const suspenseCleared = initialSuspense - currentSuspense;
    const resolvedCount = Math.max(0, currentVerified - initialVerified);

    return {
      initialVerified,
      currentVerified,
      initialOpen,
      currentOpen,
      initialSuspense,
      currentSuspense,
      suspenseCleared,
      initialApprovedVar,
      currentApprovedVar,
      initialDisputedRec,
      currentDisputedRec,
      initialMerkle,
      currentMerkle,
      merkleChanged,
      resolvedCount,
      capturedAt: init?.captured_at ?? null,
    };
  }, [batch, records]);

  const filteredRecords = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return records;
    return records.filter(
      (r) =>
        String(r.order_id ?? '').toLowerCase().includes(q) ||
        String(r.counterparty_name ?? '').toLowerCase().includes(q) ||
        String(r.utr ?? '').toLowerCase().includes(q) ||
        String(r.gstin ?? '').toLowerCase().includes(q),
    );
  }, [records, search]);

  const exportUrl = batch ? `/api/export-xlsx?batch_id=${encodeURIComponent(batch.batch_id)}` : '/api/export-xlsx';

  const statutoryReadiness = useMemo(() => {
    let claimableGst = 0;
    let claimableTds = 0;
    let claimableCount = 0;
    let holdbackGst = 0;
    let holdbackTds = 0;
    let holdbackCount = 0;

    for (const r of records) {
      const gst = safeNumber(r.gst_on_fee_inr, 0);
      const tds = safeNumber(r.tds_receivable_inr, 0);
      const isReady = r.status === 'VERIFIED' || r.status === 'CONTROLLER_APPROVED';
      if (isReady) {
        claimableGst += gst;
        claimableTds += tds;
        claimableCount += 1;
      } else {
        holdbackGst += gst;
        holdbackTds += tds;
        holdbackCount += 1;
      }
    }

    const totalClaimable = claimableGst + claimableTds;
    const totalHoldback = holdbackGst + holdbackTds;
    const totalTax = totalClaimable + totalHoldback;
    const readyPct = safePercent(totalClaimable, totalTax, 100);

    return {
      claimableGst,
      claimableTds,
      totalClaimable,
      claimableCount,
      holdbackGst,
      holdbackTds,
      totalHoldback,
      holdbackCount,
      readyPct,
    };
  }, [records]);

  const handleDownloadTaxScheduleCsv = () => {
    const headers = [
      'Batch ID',
      'Order ID',
      'Counterparty',
      'GSTIN',
      'PAN TDS Section',
      'UTR',
      'Ledger Status',
      'Filing Eligibility',
      'Gross INR',
      'Gateway MDR Fee INR',
      'GSTR-2B 18% GST ITC INR',
      'Form 26AS TDS Receivable INR',
      'Leaf SHA-256',
    ];
    const escapeCsv = (val: unknown) => {
      const s = String(val ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const rows = records.map((r) => {
      const isReady = r.status === 'VERIFIED' || r.status === 'CONTROLLER_APPROVED';
      return [
        r.batch_id,
        r.order_id,
        r.counterparty_name,
        r.gstin,
        r.pan_category,
        r.utr,
        r.status,
        isReady ? 'AUDIT_READY_CLAIMABLE' : 'HOLDBACK_AT_RISK',
        safeNumber(r.gross_inr, 0).toFixed(2),
        safeNumber(r.gateway_fee_inr, 0).toFixed(2),
        safeNumber(r.gst_on_fee_inr, 0).toFixed(2),
        safeNumber(r.tds_receivable_inr, 0).toFixed(2),
        r.leaf_sha256,
      ]
        .map(escapeCsv)
        .join(',');
    });
    const csvContent = [headers.map(escapeCsv).join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `icai_gstr2b_form26as_${batch?.batch_id ?? 'active'}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Ledger Control Header & Batch Snapshot Diff */}
      <section className="finops-card rounded-lg p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[#1E293B] pb-4">
          <div>
            <div className="text-xs font-medium text-[#94A3B8]">05 · ICAI Double-Entry Bookkeeping</div>
            <h2 className="mt-0.5 text-lg font-semibold text-[#F1F5F9]">
              Searchable General Ledger, Tax Rule Simulator &amp; Compliance Pack
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setTaxModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#F1F5F9] bg-[#0F172A] hover:bg-[#1E293B] border border-[#334155] rounded-md transition-colors whitespace-nowrap"
            >
              <Calculator className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.75} />
              <span>Tax &amp; TDS Rule Inspector</span>
            </button>

            <button
              type="button"
              onClick={() => setShowSnapshotDiff((prev) => !prev)}
              aria-pressed={showSnapshotDiff}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border rounded-md transition-colors whitespace-nowrap ${
                showSnapshotDiff
                  ? 'text-[#38BDF8] bg-[#0284C7]/15 border-[#38BDF8]/40'
                  : 'text-[#F1F5F9] bg-[#0F172A] hover:bg-[#1E293B] border-[#334155]'
              }`}
            >
              <GitCompare className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Batch Audit Snapshot</span>
            </button>

            <a
              href={exportUrl}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Export Multi-Tab Compliance Pack (.xlsx)</span>
            </a>
          </div>
        </div>

        {/* Batch Snapshot & Diff Comparison (Before vs. After Controller Sign-Off) */}
        {showSnapshotDiff && (
          <div className="rounded-lg border border-[#1E293B] bg-[#0F172A] p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#F1F5F9]">
                  Batch Audit Snapshot · Initial Automated Run vs. Post-Controller Resolution
                </div>
                <div className="text-[11px] text-[#94A3B8]">
                  Tracks suspense reclassification from 2190 Unreconciled Suspense and cryptographic Merkle root changes after sign-off
                </div>
              </div>
              <span
                className={`px-2 py-0.5 text-[11px] font-mono font-semibold border rounded whitespace-nowrap ${
                  snapshotComparison.merkleChanged
                    ? 'text-[#10B981] bg-[#10B981]/15 border-[#10B981]/30'
                    : 'text-[#94A3B8] bg-[#111827] border-[#334155]'
                }`}
              >
                {snapshotComparison.merkleChanged ? 'MERKLE ROOT RECOMPUTED' : 'BASELINE SNAPSHOT INTACT'}
              </span>
            </div>

            <div className="overflow-x-auto bg-[#111827] border border-[#1E293B] rounded-md">
              <table className="w-full text-xs">
                <thead className="bg-[#0B1120] text-[#94A3B8] border-b border-[#1E293B]">
                  <tr>
                    <th className="text-left font-medium px-4 py-2">Audit Control Metric</th>
                    <th className="text-right font-medium px-4 py-2">Initial Automated Run</th>
                    <th className="text-right font-medium px-4 py-2">Post-Controller Resolution</th>
                    <th className="text-right font-medium px-4 py-2">Net Diff / Proof Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1E293B] font-mono tabular-nums">
                  <tr>
                    <td className="px-4 py-2.5 font-sans font-medium text-[#F1F5F9]">
                      Verified / Controller-Approved Count
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#94A3B8]">{snapshotComparison.initialVerified}</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-[#10B981]">
                      {snapshotComparison.currentVerified}
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#10B981]">
                      {snapshotComparison.resolvedCount > 0 ? `+${snapshotComparison.resolvedCount} cleared` : '0 delta'}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-sans font-medium text-[#F1F5F9]">
                      Open Exceptions &amp; Disputes
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#94A3B8]">{snapshotComparison.initialOpen}</td>
                    <td className="px-4 py-2.5 text-right font-semibold text-[#F59E0B]">
                      {snapshotComparison.currentOpen}
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#94A3B8]">
                      {snapshotComparison.currentOpen - snapshotComparison.initialOpen === 0
                        ? '0 delta'
                        : `${snapshotComparison.currentOpen - snapshotComparison.initialOpen}`}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-sans font-medium text-[#F1F5F9]">
                      2190 Unreconciled Suspense Balance
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#94A3B8]">
                      ₹{formatINR(snapshotComparison.initialSuspense)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold text-[#F1F5F9]">
                      ₹{formatINR(snapshotComparison.currentSuspense)}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-semibold ${
                        snapshotComparison.suspenseCleared > 0 ? 'text-[#10B981]' : 'text-[#64748B]'
                      }`}
                    >
                      {snapshotComparison.suspenseCleared > 0
                        ? `-₹${formatINR(snapshotComparison.suspenseCleared)} cleared`
                        : '₹0.00 delta'}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-sans font-medium text-[#F1F5F9]">
                      5190 Approved Variance / 1430 Dispute GL
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#94A3B8]">
                      ₹{formatINR(snapshotComparison.initialApprovedVar + snapshotComparison.initialDisputedRec)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold text-[#38BDF8]">
                      ₹{formatINR(snapshotComparison.currentApprovedVar + snapshotComparison.currentDisputedRec)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#38BDF8]">
                      +₹
                      {formatINR(
                        Math.max(
                          0,
                          snapshotComparison.currentApprovedVar +
                            snapshotComparison.currentDisputedRec -
                            (snapshotComparison.initialApprovedVar + snapshotComparison.initialDisputedRec),
                        ),
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-sans font-medium text-[#F1F5F9]">
                      Cryptographic Merkle Root (SHA-256)
                    </td>
                    <td className="px-4 py-2.5 text-right text-[#94A3B8]" title={snapshotComparison.initialMerkle}>
                      {shortHash(snapshotComparison.initialMerkle, 8, 6)}
                    </td>
                    <td
                      className="px-4 py-2.5 text-right font-semibold text-[#38BDF8]"
                      title={snapshotComparison.currentMerkle}
                    >
                      {shortHash(snapshotComparison.currentMerkle, 8, 6)}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-semibold ${
                        snapshotComparison.merkleChanged ? 'text-[#10B981]' : 'text-[#64748B]'
                      }`}
                    >
                      {snapshotComparison.merkleChanged ? 'Recomputed' : 'Matches Baseline'}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Statutory Tax Audit Readiness (GSTR-2B & Form 26AS) */}
      <section className="finops-card rounded-lg p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#1E293B] pb-4">
          <div>
            <div className="text-xs font-medium text-[#94A3B8]">
              Indian Statutory Filing Readiness · GSTR-2B (Acct 1410) &amp; Form 26AS (Acct 1420)
            </div>
            <h3 className="mt-0.5 text-base font-semibold text-[#F1F5F9]">
              Statutory Tax Audit Readiness (GSTR-2B &amp; Form 26AS)
            </h3>
          </div>

          <button
            type="button"
            disabled={records.length === 0}
            onClick={handleDownloadTaxScheduleCsv}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>Download GST/TDS Filing Schedule (.csv)</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="p-4 rounded-lg bg-[#0F172A] border border-[#10B981]/35 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#10B981]">Audit-Ready Claimable Credit (₹)</span>
              <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums">
                {statutoryReadiness.claimableCount} VERIFIED entries ({statutoryReadiness.readyPct.toFixed(1)}%)
              </span>
            </div>
            <div className="text-2xl font-mono font-bold tabular-nums text-[#10B981]">
              ₹{formatINR(statutoryReadiness.totalClaimable)}
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#1E293B] text-[11px] font-mono tabular-nums">
              <div>
                <div className="text-[#64748B]">GSTR-2B 18% GST ITC</div>
                <div className="text-[#F1F5F9] font-semibold">₹{formatINR(statutoryReadiness.claimableGst)}</div>
              </div>
              <div>
                <div className="text-[#64748B]">Form 26AS TDS (194C/J)</div>
                <div className="text-[#F1F5F9] font-semibold">₹{formatINR(statutoryReadiness.claimableTds)}</div>
              </div>
            </div>
          </div>

          <div className="p-4 rounded-lg bg-[#0F172A] border border-[#F59E0B]/35 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-[#F59E0B]">Holdback / At-Risk Credit (₹)</span>
              <span className="font-mono text-[11px] text-[#94A3B8] tabular-nums">
                {statutoryReadiness.holdbackCount} quarantined / disputed entries
              </span>
            </div>
            <div className="text-2xl font-mono font-bold tabular-nums text-[#F59E0B]">
              ₹{formatINR(statutoryReadiness.totalHoldback)}
            </div>
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#1E293B] text-[11px] font-mono tabular-nums">
              <div>
                <div className="text-[#64748B]">Holdback GST ITC</div>
                <div className="text-[#F1F5F9] font-semibold">₹{formatINR(statutoryReadiness.holdbackGst)}</div>
              </div>
              <div>
                <div className="text-[#64748B]">At-Risk TDS Credit</div>
                <div className="text-[#F1F5F9] font-semibold">₹{formatINR(statutoryReadiness.holdbackTds)}</div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Double-Entry Ledger Table & Merkle Proof */}
      <section className="finops-card rounded-lg overflow-hidden">
        <div className="p-5 border-b border-[#1E293B] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-[#F1F5F9]">
              Audited Ledger &amp; T-Account Inspector
            </h3>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-[#94A3B8]">
              <span>Click any row to open the balanced Debit/Credit T-Account drawer</span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 font-mono text-[#10B981]">
                <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>Merkle {batch?.merkle_root ? shortHash(batch.merkle_root, 10, 8) : '--'}</span>
              </span>
            </div>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter Order, UTR, GSTIN..."
              className="pl-8 pr-3 py-1.5 text-xs border border-[#1E293B] rounded-md bg-[#0F172A] text-[#F1F5F9] placeholder-[#64748B] focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
            />
          </div>
        </div>

        <div className="overflow-x-auto max-h-[540px]">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-[#0F172A] text-[#94A3B8] border-b border-[#1E293B]">
              <tr>
                <th className="text-left font-medium px-4 py-2.5">Order ID</th>
                <th className="text-left font-medium px-4 py-2.5">Counterparty</th>
                <th className="text-left font-medium px-4 py-2.5">UTR</th>
                <th className="text-right font-medium px-4 py-2.5">Gross (₹)</th>
                <th className="text-right font-medium px-4 py-2.5">Fee + GST (₹)</th>
                <th className="text-right font-medium px-4 py-2.5">TDS (₹)</th>
                <th className="text-right font-medium px-4 py-2.5">Settled (₹)</th>
                <th className="text-left font-medium px-4 py-2.5">Leaf SHA-256</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1E293B]">
              {filteredRecords.map((rec) => (
                <tr
                  key={rec.id}
                  onClick={() => setSelectedRecord(rec)}
                  className="hover:bg-[#0284C7]/10 cursor-pointer transition-colors"
                >
                  <td className="px-4 py-2.5 font-mono tabular-nums font-medium text-[#38BDF8] whitespace-nowrap">
                    {rec.order_id}
                  </td>
                  <td className="px-4 py-2.5 text-[#F1F5F9] max-w-[200px] truncate">{rec.counterparty_name}</td>
                  <td className="px-4 py-2.5 font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">{rec.utr}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#F1F5F9] whitespace-nowrap">
                    {formatINR(rec.gross_inr)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                    {formatINR(safeNumber(rec.gateway_fee_inr, 0) + safeNumber(rec.gst_on_fee_inr, 0))}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#F59E0B] whitespace-nowrap">
                    {formatINR(rec.tds_receivable_inr)}
                  </td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums font-medium text-[#10B981] whitespace-nowrap">
                    {formatINR(rec.settled_inr)}
                  </td>
                  <td className="px-4 py-2.5 font-mono tabular-nums text-[11px] text-[#64748B] whitespace-nowrap">
                    {shortHash(rec.leaf_sha256, 8, 6)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <TAccountDrawer record={selectedRecord} onClose={() => setSelectedRecord(null)} />
      <TaxRuleInspectorModal open={taxModalOpen} onClose={() => setTaxModalOpen(false)} />
    </div>
  );
}
