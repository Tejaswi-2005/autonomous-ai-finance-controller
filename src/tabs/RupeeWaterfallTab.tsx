import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Calculator, Download } from 'lucide-react';
import type { BatchSummary, SettlementRecord } from '../types';
import { formatCompactInr, formatINR, safeNumber, safePercent } from '../utils/formatters';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { TaxRuleInspectorModal } from '../components/TaxRuleInspectorModal';

interface RupeeWaterfallTabProps {
  batch: BatchSummary | null;
  records: SettlementRecord[];
}

export function RupeeWaterfallTab({ batch, records }: RupeeWaterfallTabProps) {
  const [taxModalOpen, setTaxModalOpen] = useState(false);

  const summary = useMemo(() => {
    const gross = records.reduce((s, r) => s + safeNumber(r?.gross_inr, 0), 0);
    const fee = records.reduce((s, r) => s + safeNumber(r?.gateway_fee_inr, 0), 0);
    const gst = records.reduce((s, r) => s + safeNumber(r?.gst_on_fee_inr, 0), 0);
    const tds = records.reduce((s, r) => s + safeNumber(r?.tds_receivable_inr, 0), 0);
    const settled = records.reduce((s, r) => s + safeNumber(r?.settled_inr, 0), 0);
    const expectedNet = gross - fee - gst - tds;
    const variance = Math.max(0, expectedNet - settled);

    const step2 = Math.max(0, gross - fee);
    const step3 = Math.max(0, step2 - gst);
    const step4 = Math.max(0, step3 - tds);

    const waterfallData = [
      { name: 'Gross Volume', base: 0, value: Math.max(0, gross), display: gross, fill: '#38BDF8' },
      { name: 'Gateway Fee (2%)', base: step2, value: Math.max(0, fee), display: -fee, fill: '#F59E0B' },
      { name: 'GST ITC (18%)', base: step3, value: Math.max(0, gst), display: -gst, fill: '#818CF8' },
      { name: 'TDS 194C/J', base: step4, value: Math.max(0, tds), display: -tds, fill: '#F59E0B' },
      { name: 'Variances', base: Math.max(0, settled), value: variance, display: -variance, fill: '#F43F5E' },
      { name: 'Net Nodal Bank', base: 0, value: Math.max(0, settled), display: settled, fill: '#10B981' },
    ];

    const counterpartyMap = new Map<
      string,
      { counterparty: string; baseFee: number; gstItc: number; tds: number }
    >();
    for (const r of records) {
      const shortName = String(r?.counterparty_name ?? 'Counterparty').split(' ').slice(0, 2).join(' ');
      const entry = counterpartyMap.get(shortName) ?? {
        counterparty: shortName,
        baseFee: 0,
        gstItc: 0,
        tds: 0,
      };
      entry.baseFee += safeNumber(r?.gateway_fee_inr, 0);
      entry.gstItc += safeNumber(r?.gst_on_fee_inr, 0);
      entry.tds += safeNumber(r?.tds_receivable_inr, 0);
      counterpartyMap.set(shortName, entry);
    }

    return {
      gross,
      fee,
      gst,
      tds,
      settled,
      variance,
      waterfallData,
      taxStackedData: Array.from(counterpartyMap.values()).slice(0, 6),
    };
  }, [records]);

  const exportUrl = batch ? `/api/export-xlsx?batch_id=${encodeURIComponent(batch.batch_id)}` : '/api/export-xlsx';

  return (
    <div className="space-y-6">
      {/* Main Gross-to-Net Rupee Waterfall Card */}
      <section className="finops-card rounded-lg p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-[#1E293B] pb-4">
          <div>
            <div className="text-xs font-medium text-[#94A3B8]">04 · Cash-Flow &amp; Tax Breakdown</div>
            <h2 className="mt-0.5 text-lg font-semibold text-[#F1F5F9]">
              Gross-to-Net Rupee Waterfall (2% Gateway Fees · 18% GST ITC · Sec 194C/194J TDS)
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

            <a
              href={exportUrl}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-md transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Export Waterfall (.xlsx)</span>
            </a>
          </div>
        </div>

        {/* 4 Deduction Breakdown Tiles */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-md bg-[#0F172A] border border-[#1E293B]">
            <div className="text-xs text-[#94A3B8]">2% Gateway MDR Charges</div>
            <div className="mt-1.5 text-lg font-mono font-semibold tabular-nums text-[#F59E0B]">
              -₹{formatINR(summary.fee)}
            </div>
            <div className="mt-0.5 text-[11px] font-mono text-[#64748B] tabular-nums">
              {safePercent(summary.fee, summary.gross, 0).toFixed(2)}% of gross · Acct 5120
            </div>
          </div>

          <div className="p-3.5 rounded-md bg-[#0F172A] border border-[#1E293B]">
            <div className="text-xs text-[#94A3B8]">18% GST Input Tax Credit</div>
            <div className="mt-1.5 text-lg font-mono font-semibold tabular-nums text-[#818CF8]">
              -₹{formatINR(summary.gst)}
            </div>
            <div className="mt-0.5 text-[11px] font-mono text-[#64748B] tabular-nums">
              18% on MDR · Recoverable ITC Acct 1410
            </div>
          </div>

          <div className="p-3.5 rounded-md bg-[#0F172A] border border-[#1E293B]">
            <div className="text-xs text-[#94A3B8]">Sec 194C / 194J TDS Withheld</div>
            <div className="mt-1.5 text-lg font-mono font-semibold tabular-nums text-[#F59E0B]">
              -₹{formatINR(summary.tds)}
            </div>
            <div className="mt-0.5 text-[11px] font-mono text-[#64748B] tabular-nums">
              {safePercent(summary.tds, summary.gross, 0).toFixed(2)}% statutory TDS · Acct 1420
            </div>
          </div>

          <div className="p-3.5 rounded-md bg-[#0F172A] border border-[#1E293B]">
            <div className="text-xs text-[#94A3B8]">Net Nodal Bank Credit</div>
            <div className="mt-1.5 text-lg font-mono font-semibold tabular-nums text-[#10B981]">
              ₹{formatINR(summary.settled)}
            </div>
            <div className="mt-0.5 text-[11px] font-mono text-[#64748B] tabular-nums">
              {safePercent(summary.settled, summary.gross, 0).toFixed(2)}% net yield · Acct 1010
            </div>
          </div>
        </div>

        <ErrorBoundary compact moduleName="Gross-to-Net Waterfall Chart">
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.waterfallData} margin={{ top: 12, right: 16, left: 16, bottom: 4 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fontSize: 12, fill: '#94A3B8' }}
                  axisLine={{ stroke: '#1E293B' }}
                  tickLine={{ stroke: '#1E293B' }}
                />
                <YAxis
                  tickFormatter={(val: number) => `₹${formatCompactInr(val)}`}
                  tick={{ fontSize: 11, fill: '#94A3B8' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  formatter={(_value, _name, item) => {
                    const payload = item?.payload as { display?: number } | undefined;
                    const amt = safeNumber(payload?.display, 0);
                    return [`₹${formatINR(amt)}`, 'Cash-Flow Impact'];
                  }}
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
                <Bar dataKey="base" stackId="wf" fill="transparent" />
                <Bar dataKey="value" stackId="wf" radius={[4, 4, 0, 0]}>
                  {summary.waterfallData.map((entry) => (
                    <Cell key={entry.name} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ErrorBoundary>
      </section>

      {/* Counterparty Tax & MDR Deductions Breakdown */}
      <section className="finops-card rounded-lg p-6 space-y-4">
        <div className="border-b border-[#1E293B] pb-3">
          <div className="text-xs font-medium text-[#94A3B8]">Counterparty Statutory Attribution</div>
          <h3 className="mt-0.5 text-base font-semibold text-[#F1F5F9]">
            Gateway Fee vs. 18% GST ITC vs. Sec 194C/194J TDS by Counterparty
          </h3>
        </div>

        <ErrorBoundary compact moduleName="Tax and Fee Counterparty Chart">
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={summary.taxStackedData} margin={{ top: 10, right: 16, left: 12, bottom: 4 }}>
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

      <TaxRuleInspectorModal open={taxModalOpen} onClose={() => setTaxModalOpen(false)} />
    </div>
  );
}
