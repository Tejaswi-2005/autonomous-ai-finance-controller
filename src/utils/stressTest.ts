import type { GLPosting, SettlementRecord } from '../types';

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export async function sha256HexClient(input: string): Promise<string> {
  const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computeMerkleRootClient(leafHashes: string[]): Promise<string> {
  if (leafHashes.length === 0) return '';
  let layer = [...leafHashes];
  while (layer.length > 1) {
    if (layer.length % 2 === 1) {
      layer = [...layer, layer[layer.length - 1]];
    }
    const nextLayer: string[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      nextLayer.push(await sha256HexClient(`${layer[i]}|${layer[i + 1]}`));
    }
    layer = nextLayer;
  }
  return layer[0] ?? '';
}

function buildBalancedPostings(
  orderId: string,
  grossInr: number,
  feeInr: number,
  gstInr: number,
  tdsInr: number,
  settledInr: number,
): GLPosting[] {
  const postings: GLPosting[] = [
    {
      order_id: orderId,
      account_code: '1010',
      account_name: '1010 Razorpay Nodal Bank',
      side: settledInr >= 0 ? 'DEBIT' : 'CREDIT',
      amount_inr: Math.abs(round2(settledInr)),
    },
    {
      order_id: orderId,
      account_code: '5120',
      account_name: '5120 Payment Gateway Charges',
      side: 'DEBIT',
      amount_inr: round2(feeInr),
    },
    {
      order_id: orderId,
      account_code: '1410',
      account_name: '1410 GST Input Tax Credit 18%',
      side: 'DEBIT',
      amount_inr: round2(gstInr),
    },
    {
      order_id: orderId,
      account_code: '1420',
      account_name: '1420 TDS Receivable 194C/194J',
      side: 'DEBIT',
      amount_inr: round2(tdsInr),
    },
    {
      order_id: orderId,
      account_code: '1200',
      account_name: '1200 Trade Receivables',
      side: 'CREDIT',
      amount_inr: round2(grossInr),
    },
  ];

  const suspenseDelta = round2(grossInr - feeInr - gstInr - tdsInr - settledInr);
  if (Math.abs(suspenseDelta) >= 0.01) {
    postings.push({
      order_id: orderId,
      account_code: '2190',
      account_name: '2190 Unreconciled Suspense',
      side: suspenseDelta >= 0 ? 'DEBIT' : 'CREDIT',
      amount_inr: Math.abs(suspenseDelta),
    });
  }
  return postings;
}

export const STRESS_TEST_ORDER_PREFIXES = ['ORD-9001', 'ORD-9002-', 'ORD-9003', 'ORD-9004-DUP'];

export async function buildFourTrapStressTestRecords(batchId: string): Promise<SettlementRecord[]> {
  const nowIso = new Date().toISOString();
  const baseId = 900001;

  // Trap 1: ORD-9001 — ₹1,50,000 settlement with hidden 3% fee overcharge (contracted 2%) + 18% GST mismatch (₹1,770.00 leakage blocked)
  const trap1Gross = 150000;
  const trap1ContractFee = 3000;
  const trap1ContractGst = 540;
  const trap1Tds = 3000;
  const trap1ExpectedNet = 143460;
  const trap1Settled = 141690; // ₹4,500 (3% fee) + ₹810 (18% GST) + ₹3,000 (2% TDS) deducted
  const trap1Variance = 1770;

  // Trap 2: UTR-BULK-9002 — Single ₹96,000 bank credit bundling 5 orders decomposed via Stage 2 Subset-Sum
  const bulkNetSplits = [18400, 22150, 9800, 31000, 14650]; // Exact sum = ₹96,000.00

  // Trap 3: ORD-9003 — Technical SaaS payout (₹93,750 gross) where 2% Sec 194C (₹1,875) was deducted instead of 10% Sec 194J (₹9,375) => ₹7,500.00 TDS exposure
  const trap3Gross = 93750;
  const trap3Fee = 1875;
  const trap3Gst = 337.5;
  const trap3RequiredTds = 9375;
  const trap3ExpectedNet = 82162.5;
  const trap3Settled = 89662.5; // Short-deducted TDS by ₹7,500.00
  const trap3Variance = -7500;

  // Trap 4: ORD-9004-DUP — Same-day identical ₹45,000 duplicate order from same GSTIN triggering deterministic Stage 3 abstention
  const trap4Gross = 45000;
  const trap4Fee = 900;
  const trap4Gst = 162;
  const trap4Tds = 900;
  const trap4ExpectedNet = 43038;
  const trap4Settled = 0; // Abstained before clearing Account 1010
  const trap4Variance = 45000;

  const rawDrafts: Array<Omit<SettlementRecord, 'leaf_sha256'>> = [
    {
      id: baseId,
      batch_id: batchId,
      source_channel: 'STRESS_TEST',
      order_id: 'ORD-9001',
      counterparty_name: 'Godavari Agro Exports Pvt Ltd',
      gstin: '37AABCG4410P1Z2',
      pan_category: 'COMPANY_2PCT',
      utr: 'RZP_UTR_9001_FEE',
      currency: 'INR',
      fx_rate: 1.0,
      gross_inr: trap1Gross,
      gateway_fee_inr: trap1ContractFee,
      gst_on_fee_inr: trap1ContractGst,
      tds_receivable_inr: trap1Tds,
      expected_net_inr: trap1ExpectedNet,
      settled_inr: trap1Settled,
      variance_inr: trap1Variance,
      status: 'EXCEPTION',
      engine_stage: 'STAGE_4_MATH_GATE_BLOCKED',
      reason_code: 'GATEWAY_FEE_OVERCHARGE',
      analyst_notes: 'Billed 3.0% MDR (₹4,500) + 18% GST (₹810) vs contracted 2.0% MDR (₹3,000) + ₹540 GST.',
      auditor_notes:
        'Stage 4 Integer-Paise Gate blocked ₹1,770.00 fee + GST overcharge variance (1,43,46,000 p expected vs 1,41,69,000 p settled).',
      gl_postings: buildBalancedPostings(
        'ORD-9001',
        trap1Gross,
        trap1ContractFee,
        trap1ContractGst,
        trap1Tds,
        trap1Settled,
      ),
      created_at: nowIso,
    },
    ...bulkNetSplits.map((settledAmt, idx) => {
      const orderId = `ORD-9002-${idx + 1}`;
      const fee = round2(settledAmt * 0.02);
      const gst = round2(fee * 0.18);
      const tds = round2(settledAmt * 0.02);
      const gross = round2(settledAmt + fee + gst + tds);
      return {
        id: baseId + 1 + idx,
        batch_id: batchId,
        source_channel: 'STRESS_TEST',
        order_id: orderId,
        counterparty_name: 'Kiran E-Commerce Mart',
        gstin: '27AAACK9920M1Z8',
        pan_category: 'COMPANY_2PCT',
        utr: 'UTR-BULK-9002',
        currency: 'INR',
        fx_rate: 1.0,
        gross_inr: gross,
        gateway_fee_inr: fee,
        gst_on_fee_inr: gst,
        tds_receivable_inr: tds,
        expected_net_inr: settledAmt,
        settled_inr: settledAmt,
        variance_inr: 0,
        status: 'VERIFIED' as const,
        engine_stage: 'STAGE_2_SUBSET_SUM',
        reason_code: 'SUBSET_SUM_BULK_UTR_5IN1',
        analyst_notes: `Decomposed ₹96,000.00 bulk UTR-BULK-9002 via Stage 2 subset-sum paise solver (${idx + 1}/5: ₹${settledAmt.toLocaleString('en-IN')}).`,
        auditor_notes: 'Zero-drift 5-in-1 subset-sum decomposition verified at 0 paise variance.',
        gl_postings: buildBalancedPostings(orderId, gross, fee, gst, tds, settledAmt),
        created_at: nowIso,
      };
    }),
    {
      id: baseId + 10,
      batch_id: batchId,
      source_channel: 'STRESS_TEST',
      order_id: 'ORD-9003',
      counterparty_name: 'Deccan Cloud Services Pvt Ltd',
      gstin: '36AAACD8821K1Z4',
      pan_category: 'TECH_10PCT',
      utr: 'RZP_UTR_9003_TDS',
      currency: 'INR',
      fx_rate: 1.0,
      gross_inr: trap3Gross,
      gateway_fee_inr: trap3Fee,
      gst_on_fee_inr: trap3Gst,
      tds_receivable_inr: trap3RequiredTds,
      expected_net_inr: trap3ExpectedNet,
      settled_inr: trap3Settled,
      variance_inr: trap3Variance,
      status: 'EXCEPTION',
      engine_stage: 'STAGE_4_MATH_GATE_BLOCKED',
      reason_code: 'TDS_SECTION_MISMATCH',
      analyst_notes:
        'Technical SaaS payout settled with 2% Sec 194C (₹1,875) TDS instead of mandatory 10% Sec 194J (₹9,375).',
      auditor_notes:
        'Statutory Sec 194J violation detected: ₹7,500.00 TDS under-deduction blocked before GL posting.',
      gl_postings: buildBalancedPostings(
        'ORD-9003',
        trap3Gross,
        trap3Fee,
        trap3Gst,
        trap3RequiredTds,
        trap3Settled,
      ),
      created_at: nowIso,
    },
    {
      id: baseId + 11,
      batch_id: batchId,
      source_channel: 'STRESS_TEST',
      order_id: 'ORD-9004-DUP',
      counterparty_name: 'Apex Freight Logistics Pvt Ltd',
      gstin: '29AAACA7712N1Z1',
      pan_category: 'COMPANY_2PCT',
      utr: 'RZP_UTR_9004_DUP',
      currency: 'INR',
      fx_rate: 1.0,
      gross_inr: trap4Gross,
      gateway_fee_inr: trap4Fee,
      gst_on_fee_inr: trap4Gst,
      tds_receivable_inr: trap4Tds,
      expected_net_inr: trap4ExpectedNet,
      settled_inr: trap4Settled,
      variance_inr: trap4Variance,
      status: 'EXCEPTION',
      engine_stage: 'STAGE_3_ANALYST_STAGE_4_VERIFIED',
      reason_code: 'DUPLICATE_ABSTAIN_REVIEW',
      analyst_notes:
        'Same-day identical ₹45,000.00 duplicate order from GSTIN 29AAACA7712N1Z1; Stage 3 abstained from auto-matching.',
      auditor_notes:
        'Abstained under Rule DUP-02 (same-day identical GSTIN + ₹45,000.00 amount collision). Quarantined for Controller sign-off.',
      gl_postings: buildBalancedPostings(
        'ORD-9004-DUP',
        trap4Gross,
        trap4Fee,
        trap4Gst,
        trap4Tds,
        trap4Settled,
      ),
      created_at: nowIso,
    },
  ];

  return Promise.all(
    rawDrafts.map(async (rec) => ({
      ...rec,
      leaf_sha256: await sha256HexClient(
        `${rec.order_id}|${rec.utr}|${rec.gross_inr}|${rec.settled_inr}|${rec.status}|${rec.reason_code}`,
      ),
    })),
  );
}
