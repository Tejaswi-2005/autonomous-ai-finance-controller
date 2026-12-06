import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Calculator, CheckCircle2, Scale, X } from 'lucide-react';
import { formatINR, safeNumber, safePercent } from '../utils/formatters';

interface TaxRuleInspectorModalProps {
  open: boolean;
  onClose: () => void;
}

type PanRuleKey = 'COMPANY_2PCT' | 'INDIVIDUAL_1PCT' | 'TECH_10PCT';

const PAN_RULES: Array<{
  key: PanRuleKey;
  label: string;
  section: string;
  rate: number;
  panHint: string;
}> = [
  {
    key: 'COMPANY_2PCT',
    label: 'Company 2% u/s 194C',
    section: 'Sec 194C Corporate',
    rate: 0.02,
    panHint: 'PAN 4th char C · Contractor / Logistics',
  },
  {
    key: 'INDIVIDUAL_1PCT',
    label: 'Individual/HUF 1% u/s 194C',
    section: 'Sec 194C Individual/HUF',
    rate: 0.01,
    panHint: 'PAN 4th char P/H · Sole Prop / HUF',
  },
  {
    key: 'TECH_10PCT',
    label: 'Technical/SaaS 10% u/s 194J',
    section: 'Sec 194J Fees for Tech',
    rate: 0.1,
    panHint: 'Cloud / SaaS / Engineering Services',
  },
];

const AMOUNT_PRESETS = [50000, 125000, 250000, 1000000];

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function TaxRuleInspectorModal({ open, onClose }: TaxRuleInspectorModalProps) {
  const [amountInput, setAmountInput] = useState('250000');
  const [selectedRule, setSelectedRule] = useState<PanRuleKey>('TECH_10PCT');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const rule = PAN_RULES.find((r) => r.key === selectedRule) ?? PAN_RULES[0];

  const calc = useMemo(() => {
    const gross = Math.max(0, round2(safeNumber(amountInput, 0)));
    const gatewayFee = round2(gross * 0.02);
    const gstItc = round2(gatewayFee * 0.18);
    const tdsReceivable = round2(gross * rule.rate);
    const netSettled = round2(gross - gatewayFee - gstItc - tdsReceivable);
    const totalDebits = round2(Math.max(0, netSettled) + gatewayFee + gstItc + tdsReceivable);
    const totalCredits = round2(gross);
    const isBalanced = Math.abs(totalDebits - totalCredits) < 0.01;
    const effectiveDeductionPct = safePercent(gatewayFee + gstItc + tdsReceivable, gross, 0);

    const debits = [
      {
        code: '1010',
        name: '1010 Razorpay Nodal Bank',
        note: 'Net T+1 bank settlement credit',
        amount: Math.max(0, netSettled),
      },
      {
        code: '5120',
        name: '5120 Payment Gateway Charges',
        note: 'Razorpay 2.00% contracted MDR',
        amount: gatewayFee,
      },
      {
        code: '1410',
        name: '1410 GST Input Tax Credit 18%',
        note: '18% CGST/SGST on gateway MDR',
        amount: gstItc,
      },
      {
        code: '1420',
        name: '1420 TDS Receivable 194C/194J',
        note: `${(rule.rate * 100).toFixed(0)}% statutory deduction (${rule.section})`,
        amount: tdsReceivable,
      },
    ];

    const credits = [
      {
        code: '1200',
        name: '1200 Trade Receivables',
        note: 'Gross invoice settlement obligation',
        amount: totalCredits,
      },
    ];

    return {
      gross,
      gatewayFee,
      gstItc,
      tdsReceivable,
      netSettled,
      totalDebits,
      totalCredits,
      isBalanced,
      effectiveDeductionPct,
      debits,
      credits,
    };
  }, [amountInput, rule]);

  return (
    <AnimatePresence>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tax-rule-inspector-title"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={onClose}
            className="fixed inset-0 bg-[#070B14]/75 backdrop-blur-[2px]"
          />

          <motion.div
            initial={{ opacity: 0, scale: 0.98, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 w-full max-w-3xl bg-[#111827] border border-[#1E293B] border-t border-t-slate-700/60 rounded-lg shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
          >
            <div className="px-6 py-4 border-b border-[#1E293B] flex items-center justify-between gap-4 bg-[#0F172A]">
              <div className="flex items-center gap-2.5">
                <Calculator className="w-4 h-4 text-[#38BDF8] shrink-0" strokeWidth={1.75} />
                <div>
                  <div className="text-[11px] font-medium text-[#94A3B8]">
                    ICAI Statutory Tax &amp; Gateway MDR Simulator
                  </div>
                  <h3 id="tax-rule-inspector-title" className="text-base font-semibold text-[#F1F5F9]">
                    Tax &amp; TDS Rule Inspector (Sec 194C / 194J / 18% GST ITC)
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Tax and TDS Rule Inspector"
                className="p-1.5 text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#1E293B] rounded-md transition-colors"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="p-6 space-y-5 overflow-y-auto">
              {/* Inputs: Amount & PAN Category */}
              <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
                <div className="md:col-span-5 space-y-2">
                  <label htmlFor="tax-calc-gross" className="block text-xs font-semibold text-[#F1F5F9]">
                    Gross Invoice Value (₹ INR)
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-[#64748B]">
                      ₹
                    </span>
                    <input
                      id="tax-calc-gross"
                      type="number"
                      min="0"
                      step="0.01"
                      value={amountInput}
                      onChange={(e) => setAmountInput(e.target.value)}
                      className="w-full pl-7 pr-3 py-2 text-sm font-mono tabular-nums font-semibold bg-[#0F172A] text-[#F1F5F9] border border-[#1E293B] rounded-md focus:outline-none focus:ring-2 focus:ring-[#38BDF8]"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {AMOUNT_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAmountInput(String(preset))}
                        className={`px-2 py-1 text-[11px] font-mono tabular-nums border rounded transition-colors ${
                          Number(amountInput) === preset
                            ? 'border-[#0284C7] bg-[#0284C7]/20 text-[#38BDF8] font-semibold'
                            : 'border-[#1E293B] bg-[#0F172A] text-[#94A3B8] hover:text-[#F1F5F9] hover:border-[#334155]'
                        }`}
                      >
                        ₹{preset.toLocaleString('en-IN')}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="md:col-span-7 space-y-2">
                  <div className="text-xs font-semibold text-[#F1F5F9]">Indian PAN Statutory TDS Category</div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {PAN_RULES.map((item) => {
                      const active = selectedRule === item.key;
                      return (
                        <button
                          key={item.key}
                          type="button"
                          onClick={() => setSelectedRule(item.key)}
                          className={`text-left p-2.5 rounded-md border transition-colors ${
                            active
                              ? 'border-[#0284C7] bg-[#0284C7]/15'
                              : 'border-[#1E293B] bg-[#0F172A] hover:border-[#334155]'
                          }`}
                        >
                          <div className={`text-xs font-semibold ${active ? 'text-[#38BDF8]' : 'text-[#F1F5F9]'}`}>
                            {item.label}
                          </div>
                          <div className="mt-1 text-[11px] text-[#94A3B8] leading-snug">{item.panHint}</div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Razorpay Fee + GST + TDS Breakdown Strip */}
              <div className="p-4 rounded-md bg-[#0F172A] border border-[#1E293B] grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs font-mono tabular-nums">
                <div>
                  <div className="text-[11px] font-sans text-[#94A3B8]">Gross Invoice</div>
                  <div className="mt-1 font-semibold text-[#F1F5F9]">₹{formatINR(calc.gross)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-[#94A3B8]">Razorpay MDR (2%)</div>
                  <div className="mt-1 font-semibold text-[#F59E0B]">-₹{formatINR(calc.gatewayFee)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-[#94A3B8]">GST on Fee (18% ITC)</div>
                  <div className="mt-1 font-semibold text-[#F59E0B]">-₹{formatINR(calc.gstItc)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-[#94A3B8]">
                    TDS ({(rule.rate * 100).toFixed(0)}%)
                  </div>
                  <div className="mt-1 font-semibold text-[#38BDF8]">-₹{formatINR(calc.tdsReceivable)}</div>
                </div>
                <div>
                  <div className="text-[11px] font-sans text-[#94A3B8]">Net Nodal Bank</div>
                  <div className="mt-1 font-semibold text-[#10B981]">₹{formatINR(calc.netSettled)}</div>
                </div>
              </div>

              {/* Instant Balanced Double-Entry Journal Preview */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="inline-flex items-center gap-1.5 font-semibold text-[#F1F5F9]">
                    <Scale className="w-3.5 h-3.5 text-[#38BDF8]" strokeWidth={1.75} />
                    <span>Balanced Double-Entry Journal Preview</span>
                  </div>
                  <div className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[#10B981]">
                    <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                    <span>
                      Dr ₹{formatINR(calc.totalDebits)} = Cr ₹{formatINR(calc.totalCredits)} ·{' '}
                      {calc.effectiveDeductionPct.toFixed(2)}% deductions
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 border border-[#1E293B] rounded-lg overflow-hidden bg-[#0F172A]">
                  <div className="border-b md:border-b-0 md:border-r border-[#1E293B]">
                    <div className="bg-[#0B1120] px-3.5 py-2 border-b border-[#1E293B] flex items-center justify-between text-xs font-semibold text-[#94A3B8]">
                      <span>Debit (Dr) Postings</span>
                      <span className="font-mono tabular-nums text-[#38BDF8]">₹{formatINR(calc.totalDebits)}</span>
                    </div>
                    <div className="divide-y divide-[#1E293B] text-xs">
                      {calc.debits.map((line) => (
                        <div key={line.code} className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-medium text-[#F1F5F9] truncate">{line.name}</div>
                            <div className="text-[11px] text-[#64748B] truncate">{line.note}</div>
                          </div>
                          <span className="font-mono tabular-nums font-semibold text-[#F1F5F9] shrink-0">
                            ₹{formatINR(line.amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col justify-between">
                    <div>
                      <div className="bg-[#0B1120] px-3.5 py-2 border-b border-[#1E293B] flex items-center justify-between text-xs font-semibold text-[#94A3B8]">
                        <span>Credit (Cr) Postings</span>
                        <span className="font-mono tabular-nums text-[#10B981]">₹{formatINR(calc.totalCredits)}</span>
                      </div>
                      <div className="divide-y divide-[#1E293B] text-xs">
                        {calc.credits.map((line) => (
                          <div key={line.code} className="px-3.5 py-2.5 flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="font-medium text-[#F1F5F9] truncate">{line.name}</div>
                              <div className="text-[11px] text-[#64748B] truncate">{line.note}</div>
                            </div>
                            <span className="font-mono tabular-nums font-semibold text-[#F1F5F9] shrink-0">
                              ₹{formatINR(line.amount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="m-3.5 p-3 rounded-md bg-[#0B1120] border border-[#1E293B] text-[11px] text-[#94A3B8] space-y-1">
                      <div className="font-semibold text-[#F1F5F9]">Deterministic Math-Gate Invariant</div>
                      <div className="font-mono tabular-nums text-[#38BDF8]">
                        Expected Net = Gross − (Gross × 2%) − (Fee × 18%) − (Gross × {(rule.rate * 100).toFixed(0)}%)
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
