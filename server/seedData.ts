import type { RawSettlementInput } from './reconciler.ts';

type CounterpartyTuple = [string, string, 'COMPANY_2PCT' | 'INDIVIDUAL_1PCT' | 'TECH_10PCT', string];

const COUNTERPARTIES: CounterpartyTuple[] = [
  ['Godavari Agro Exports Pvt Ltd', '37AABCG4410P1Z2', 'COMPANY_2PCT', 'GODA'],
  ['Deccan Cloud Services Pvt Ltd', '36AAACD8821K1Z4', 'TECH_10PCT', 'DECCAN'],
  ['Kiran E-Commerce Mart', '27AGHPK9921L1Z1', 'INDIVIDUAL_1PCT', 'KIRAN'],
  ['Apex Freight Logistics Pvt Ltd', '29AABCA7712N1Z8', 'COMPANY_2PCT', 'APEX'],
];

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function makeStandardRecord(params: {
  order_id: string;
  counterparty: CounterpartyTuple;
  gross_inr: number;
  utr: string;
  source_channel?: string;
  lag_days?: number;
  fee_rate?: number;
  settled_override?: number;
  currency?: string;
  foreign_amount?: number;
  track_live_fx?: boolean;
  is_bulk_utr?: boolean;
  bulk_utr_total_inr?: number;
  force_stage_3?: boolean;
  event_type?: string | null;
}): RawSettlementInput {
  const [name, gstin, pan_cat, code] = params.counterparty;
  const tdsRate = pan_cat === 'TECH_10PCT' ? 0.10 : pan_cat === 'INDIVIDUAL_1PCT' ? 0.01 : 0.02;
  const feeRate = params.fee_rate ?? 0.02;
  const lagDays = params.lag_days ?? 1;

  const gateway_fee_inr = round2(params.gross_inr * feeRate);
  const gst_on_fee_inr = round2(gateway_fee_inr * 0.18);
  const tds_receivable_inr = round2(params.gross_inr * tdsRate);
  const expectedNet = round2(params.gross_inr - gateway_fee_inr - gst_on_fee_inr - tds_receivable_inr);
  const settled_inr = round2(params.settled_override ?? expectedNet);

  return {
    source_channel: params.source_channel ?? 'ERP_CSV_BATCH',
    order_id: params.order_id,
    counterparty_name: name,
    gstin,
    pan_category: pan_cat,
    utr: params.utr,
    currency: params.currency ?? 'INR',
    fx_rate: 1.0,
    foreign_amount: params.foreign_amount ?? null,
    track_live_fx: params.track_live_fx ?? false,
    billed_fee_rate: feeRate,
    gross_inr: params.gross_inr,
    gateway_fee_inr,
    gst_on_fee_inr,
    tds_receivable_inr,
    settled_inr,
    settlement_lag_days: lagDays,
    is_bulk_utr: params.is_bulk_utr ?? false,
    bulk_utr_total_inr: params.bulk_utr_total_inr ?? null,
    force_stage_3: params.force_stage_3 ?? false,
    event_type: params.event_type ?? null,
    bank_narration: `RZP*${code}/${params.order_id}/T+${lagDays}`,
  };
}

export function generateIndianFinopsDataset(secEntityName = 'GENPACT LTD / GLOBAL BENCHMARK'): RawSettlementInput[] {
  const records: RawSettlementInput[] = [];

  // 1-42: Clean T+0 / T+1 / T+2 exact matches (includes ORD-1036 for INV-ORD-1036.pdf)
  const cleanGrossAmounts = [
    125000.0, 84500.0, 192400.0, 67200.0, 148000.0, 93250.0,
    215000.0, 54800.0, 112600.0, 76400.0, 164000.0, 88900.0,
    134500.0, 99000.0, 224000.0, 61500.0, 175200.0, 108400.0,
    142000.0, 79500.0, 186000.0, 91200.0, 158000.0, 64300.0,
    119000.0, 82400.0, 205000.0, 73800.0, 129500.0, 95600.0,
    146200.0, 68900.0, 189400.0, 102500.0, 137800.0,
    250000.0, // ORD-1036 (Deccan Cloud Services Pvt Ltd, TECH_10PCT, INV-ORD-1036.pdf)
    118000.0, 94500.0, 162000.0, 77400.0, 131200.0, 86400.0,
  ];

  cleanGrossAmounts.forEach((gross, i) => {
    const orderNum = 1001 + i;
    const orderId = `ORD-${orderNum}`;
    const isPdfRef = orderId === 'ORD-1036';
    records.push(
      makeStandardRecord({
        order_id: orderId,
        counterparty: isPdfRef ? COUNTERPARTIES[1] : COUNTERPARTIES[i % COUNTERPARTIES.length],
        gross_inr: gross,
        utr: isPdfRef ? 'RZP_UTR_2612041036' : `RZP_UTR_261204${orderNum}`,
        source_channel: isPdfRef ? 'PDF_3WAY' : 'ERP_CSV_BATCH',
        lag_days: i % 3,
      }),
    );
  });

  // 43-47 (5 records): Stage 2 5-in-1 lump-sum Razorpay bulk UTR decomposition
  const bulkUtr = 'UTR_BULK_RZP_884201';
  const bulkGrosses = [45000.0, 62500.0, 38000.0, 74200.0, 51300.0];
  const bulkItems = bulkGrosses.map((gross, j) =>
    makeStandardRecord({
      order_id: `ORD-${1043 + j}`,
      counterparty: COUNTERPARTIES[j % COUNTERPARTIES.length],
      gross_inr: gross,
      utr: bulkUtr,
      source_channel: 'ERP_CSV_BATCH',
      lag_days: 1,
      is_bulk_utr: true,
    }),
  );
  const bulkTotal = round2(bulkItems.reduce((acc, item) => acc + item.settled_inr, 0));
  for (const item of bulkItems) {
    item.bulk_utr_total_inr = bulkTotal;
    records.push(item);
  }

  // 48-50 (3 records): Live cross-border FX payouts (USD, EUR, GBP -> INR via Frankfurter)
  const fxSpecs: Array<[string, string, number, CounterpartyTuple, string]> = [
    ['ORD-1048', 'USD', 2400.0, COUNTERPARTIES[1], 'RZP_FX_USD_26120501'],
    ['ORD-1049', 'EUR', 1850.0, COUNTERPARTIES[0], 'RZP_FX_EUR_26120502'],
    ['ORD-1050', 'GBP', 1400.0, COUNTERPARTIES[3], 'RZP_FX_GBP_26120503'],
  ];
  for (const [oid, curr, famt, cp, utr] of fxSpecs) {
    records.push(
      makeStandardRecord({
        order_id: oid,
        counterparty: cp,
        gross_inr: round2(famt * 85.0),
        utr,
        source_channel: 'LIVE_FX_FEED',
        currency: curr,
        foreign_amount: famt,
        track_live_fx: true,
        force_stage_3: true,
      }),
    );
  }

  // 51: ORD-1051 (Godavari Agro Exports Pvt Ltd, COMPANY_2PCT, matches INV-ORD-1051.pdf)
  records.push(
    makeStandardRecord({
      order_id: 'ORD-1051',
      counterparty: COUNTERPARTIES[0],
      gross_inr: 180000.0,
      utr: 'RZP_UTR_2612051051',
      source_channel: 'PDF_3WAY',
      lag_days: 1,
    }),
  );

  // 52-54 (3 records): SEC EDGAR benchmarked enterprise counterparty settlements
  const secCp: CounterpartyTuple = [secEntityName.slice(0, 120), '29AABCG1067E1Z5', 'COMPANY_2PCT', 'SEC_ENT'];
  [310000.0, 275000.0, 420000.0].forEach((gross, m) => {
    records.push(
      makeStandardRecord({
        order_id: `ORD-${1052 + m}`,
        counterparty: secCp,
        gross_inr: gross,
        utr: `RZP_SEC_261205${m + 1}`,
        source_channel: 'SEC_COUNTERPARTY',
        lag_days: 1,
        force_stage_3: true,
      }),
    );
  });

  // 55-58 (4 records): Gateway Fee Overcharges (3.00% billed vs contracted 2.00%)
  [150000.0, 210000.0, 95000.0, 184000.0].forEach((gross, n) => {
    records.push(
      makeStandardRecord({
        order_id: `ORD-${1055 + n}`,
        counterparty: COUNTERPARTIES[n % COUNTERPARTIES.length],
        gross_inr: gross,
        utr: `RZP_FEE_ERR_2612${n + 1}`,
        source_channel: 'ERP_CSV_BATCH',
        fee_rate: 0.03,
        force_stage_3: true,
      }),
    );
  });

  // 59-60 (2 records): Chargeback clawbacks
  [64000.0, 88500.0].forEach((gross, p) => {
    records.push(
      makeStandardRecord({
        order_id: `ORD-${1059 + p}`,
        counterparty: COUNTERPARTIES[(p + 2) % COUNTERPARTIES.length],
        gross_inr: gross,
        utr: `RZP_CHGBK_2612${p + 1}`,
        source_channel: 'WEBHOOK_STREAM',
        settled_override: -gross,
        force_stage_3: true,
        event_type: 'payment.dispute.created',
      }),
    );
  });

  // 61-62 (2 records): Duplicate UTR Replay
  records.push(
    makeStandardRecord({
      order_id: 'ORD-1061',
      counterparty: COUNTERPARTIES[0],
      gross_inr: 115000.0,
      utr: 'RZP_UTR_REPLAY_9901',
      source_channel: 'ERP_CSV_BATCH',
      force_stage_3: true,
    }),
  );
  records.push(
    makeStandardRecord({
      order_id: 'ORD-1062',
      counterparty: COUNTERPARTIES[0],
      gross_inr: 115000.0,
      utr: 'RZP_UTR_REPLAY_9901',
      source_channel: 'ERP_CSV_BATCH',
      force_stage_3: true,
    }),
  );

  // 63-64 (2 records): Same-day duplicate order abstention
  records.push(
    makeStandardRecord({
      order_id: 'ORD-1063',
      counterparty: COUNTERPARTIES[2],
      gross_inr: 52000.0,
      utr: 'RZP_UTR_DUP_A1',
      source_channel: 'ERP_CSV_BATCH',
      force_stage_3: true,
    }),
  );
  records.push(
    makeStandardRecord({
      order_id: 'ORD-1063',
      counterparty: COUNTERPARTIES[2],
      gross_inr: 52000.0,
      utr: 'RZP_UTR_DUP_A2',
      source_channel: 'ERP_CSV_BATCH',
      force_stage_3: true,
    }),
  );

  // 65 (1 record): Sec 194J TDS under-deduction variance (10% expected vs 2% deducted)
  const rec65 = makeStandardRecord({
    order_id: 'ORD-1065',
    counterparty: COUNTERPARTIES[1],
    gross_inr: 140000.0,
    utr: 'RZP_UTR_TDS_1065',
    source_channel: 'ERP_CSV_BATCH',
    force_stage_3: true,
  });
  rec65.tds_receivable_inr = 2800.0;
  rec65.settled_inr = round2(140000.0 - rec65.gateway_fee_inr - rec65.gst_on_fee_inr - 2800.0);
  records.push(rec65);

  return records;
}
