"""Realistic 65-record Indian B2B FinOps dataset generator."""

from __future__ import annotations

from typing import Any, Dict, List


COUNTERPARTIES = [
    ("Godavari Agro Exports Pvt Ltd", "37AABCG4410P1Z2", "COMPANY_2PCT", "GODA"),
    ("Deccan Cloud Services Pvt Ltd", "36AAACD8821K1Z4", "TECH_10PCT", "DECCAN"),
    ("Kiran E-Commerce Mart", "27AGHPK9921L1Z1", "INDIVIDUAL_1PCT", "KIRAN"),
    ("Apex Freight Logistics Pvt Ltd", "29AABCA7712N1Z8", "COMPANY_2PCT", "APEX"),
]


def _make_standard_record(
    idx: int,
    order_id: str,
    counterparty: tuple[str, str, str, str],
    gross_inr: float,
    utr: str,
    source_channel: str = "ERP_CSV_BATCH",
    lag_days: int = 1,
    fee_rate: float = 0.02,
    settled_override: float | None = None,
    currency: str = "INR",
    foreign_amount: float | None = None,
    track_live_fx: bool = False,
    is_bulk_utr: bool = False,
    bulk_utr_total_inr: float | None = None,
    force_stage_3: bool = False,
    event_type: str | None = None,
) -> Dict[str, Any]:
    name, gstin, pan_cat, code = counterparty
    tds_rate = {"COMPANY_2PCT": 0.02, "INDIVIDUAL_1PCT": 0.01, "TECH_10PCT": 0.10}[pan_cat]
    gateway_fee_inr = round(gross_inr * fee_rate, 2)
    gst_on_fee_inr = round(gateway_fee_inr * 0.18, 2)
    tds_receivable_inr = round(gross_inr * tds_rate, 2)
    expected_net = round(gross_inr - gateway_fee_inr - gst_on_fee_inr - tds_receivable_inr, 2)
    settled_inr = round(settled_override if settled_override is not None else expected_net, 2)

    return {
        "source_channel": source_channel,
        "order_id": order_id,
        "counterparty_name": name,
        "gstin": gstin,
        "pan_category": pan_cat,
        "utr": utr,
        "currency": currency,
        "fx_rate": 1.0,
        "foreign_amount": foreign_amount,
        "track_live_fx": track_live_fx,
        "billed_fee_rate": fee_rate,
        "gross_inr": gross_inr,
        "gateway_fee_inr": gateway_fee_inr,
        "gst_on_fee_inr": gst_on_fee_inr,
        "tds_receivable_inr": tds_receivable_inr,
        "settled_inr": settled_inr,
        "settlement_lag_days": lag_days,
        "is_bulk_utr": is_bulk_utr,
        "bulk_utr_total_inr": bulk_utr_total_inr,
        "force_stage_3": force_stage_3,
        "event_type": event_type,
        "bank_narration": f"RZP*{code}/{order_id}/T+{lag_days}",
    }


def generate_indian_finops_dataset(sec_entity_name: str = "GENPACT LTD / GLOBAL BENCHMARK") -> List[Dict[str, Any]]:
    """Build exactly 65 realistic Indian B2B transactions covering all 4 engine stages & audit edge cases."""
    records: List[Dict[str, Any]] = []

    # 1-42: Clean T+0 / T+1 / T+2 exact matches (including ORD-1036 and ORD-1051 for PDF 3-way match)
    clean_gross_amounts = [
        125000.00, 84500.00, 192400.00, 67200.00, 148000.00, 93250.00,
        215000.00, 54800.00, 112600.00, 76400.00, 164000.00, 88900.00,
        134500.00, 99000.00, 224000.00, 61500.00, 175200.00, 108400.00,
        142000.00, 79500.00, 186000.00, 91200.00, 158000.00, 64300.00,
        119000.00, 82400.00, 205000.00, 73800.00, 129500.00, 95600.00,
        146200.00, 68900.00, 189400.00, 102500.00, 137800.00,
        250000.00,  # Index 35 -> ORD-1036 (Deccan Cloud Services, TECH_10PCT, INV-ORD-1036.pdf)
        118000.00, 94500.00, 162000.00, 77400.00, 131200.00, 86400.00,
    ]
    for i, gross in enumerate(clean_gross_amounts):
        order_num = 1001 + i
        order_id = f"ORD-{order_num}"
        if order_id == "ORD-1036":
            cp = COUNTERPARTIES[1]  # Deccan Cloud Services Pvt Ltd (TECH_10PCT)
            utr = "RZP_UTR_2612041036"
            channel = "PDF_3WAY"
        else:
            cp = COUNTERPARTIES[i % len(COUNTERPARTIES)]
            utr = f"RZP_UTR_261204{order_num}"
            channel = "ERP_CSV_BATCH"

        records.append(
            _make_standard_record(
                idx=i,
                order_id=order_id,
                counterparty=cp,
                gross_inr=gross,
                utr=utr,
                source_channel=channel,
                lag_days=(i % 3),
            )
        )

    # 43-47 (5 records): Stage 2 5-in-1 lump-sum Razorpay bulk UTR decomposition
    bulk_utr = "UTR_BULK_RZP_884201"
    bulk_grosses = [45000.00, 62500.00, 38000.00, 74200.00, 51300.00]
    bulk_items = []
    for j, gross in enumerate(bulk_grosses):
        order_num = 1043 + j
        rec = _make_standard_record(
            idx=42 + j,
            order_id=f"ORD-{order_num}",
            counterparty=COUNTERPARTIES[j % len(COUNTERPARTIES)],
            gross_inr=gross,
            utr=bulk_utr,
            source_channel="ERP_CSV_BATCH",
            lag_days=1,
            is_bulk_utr=True,
        )
        bulk_items.append(rec)
    bulk_total = round(sum(float(x["settled_inr"]) for x in bulk_items), 2)
    for rec in bulk_items:
        rec["bulk_utr_total_inr"] = bulk_total
        records.append(rec)

    # 48-50 (3 records): Live cross-border FX payouts (USD, EUR, GBP -> INR via Frankfurter)
    fx_specs = [
        ("ORD-1048", "USD", 2400.00, COUNTERPARTIES[1], "RZP_FX_USD_26120501"),
        ("ORD-1049", "EUR", 1850.00, COUNTERPARTIES[0], "RZP_FX_EUR_26120502"),
        ("ORD-1050", "GBP", 1400.00, COUNTERPARTIES[3], "RZP_FX_GBP_26120503"),
    ]
    for k, (oid, curr, famt, cp, utr) in enumerate(fx_specs):
        records.append(
            _make_standard_record(
                idx=47 + k,
                order_id=oid,
                counterparty=cp,
                gross_inr=round(famt * 85.0, 2),
                utr=utr,
                source_channel="LIVE_FX_FEED",
                currency=curr,
                foreign_amount=famt,
                track_live_fx=True,
                force_stage_3=True,
            )
        )

    # 51: ORD-1051 (Godavari Agro Exports Pvt Ltd, COMPANY_2PCT, matches INV-ORD-1051.pdf)
    records.append(
        _make_standard_record(
            idx=50,
            order_id="ORD-1051",
            counterparty=COUNTERPARTIES[0],
            gross_inr=180000.00,
            utr="RZP_UTR_2612051051",
            source_channel="PDF_3WAY",
            lag_days=1,
        )
    )

    # 52-54 (3 records): SEC EDGAR benchmarked enterprise counterparty settlements (Stage 3 Analyst verified)
    sec_cp = (sec_entity_name[:120], "29AABCG1067E1Z5", "COMPANY_2PCT", "SEC_ENT")
    for m, gross in enumerate([310000.00, 275000.00, 420000.00]):
        records.append(
            _make_standard_record(
                idx=51 + m,
                order_id=f"ORD-{1052 + m}",
                counterparty=sec_cp,
                gross_inr=gross,
                utr=f"RZP_SEC_261205{m + 1}",
                source_channel="SEC_COUNTERPARTY",
                lag_days=1,
                force_stage_3=True,
            )
        )

    # 55-58 (4 records): Gateway Fee Overcharges (3.00% billed vs contracted 2.00%) -> Blocked by Stage 2/4
    overcharge_grosses = [150000.00, 210000.00, 95000.00, 184000.00]
    for n, gross in enumerate(overcharge_grosses):
        records.append(
            _make_standard_record(
                idx=54 + n,
                order_id=f"ORD-{1055 + n}",
                counterparty=COUNTERPARTIES[n % len(COUNTERPARTIES)],
                gross_inr=gross,
                utr=f"RZP_FEE_ERR_2612{n + 1}",
                source_channel="ERP_CSV_BATCH",
                fee_rate=0.03,
                force_stage_3=True,
            )
        )

    # 59-60 (2 records): Chargeback clawbacks -> DISPUTED
    for p, gross in enumerate([64000.00, 88500.00]):
        records.append(
            _make_standard_record(
                idx=58 + p,
                order_id=f"ORD-{1059 + p}",
                counterparty=COUNTERPARTIES[(p + 2) % len(COUNTERPARTIES)],
                gross_inr=gross,
                utr=f"RZP_CHGBK_2612{p + 1}",
                source_channel="WEBHOOK_STREAM",
                settled_override=-gross,
                force_stage_3=True,
                event_type="payment.dispute.created",
            )
        )

    # 61-62 (2 records): Duplicate UTR Replay attack / double bank credit reference -> Abstain
    records.append(
        _make_standard_record(
            idx=60,
            order_id="ORD-1061",
            counterparty=COUNTERPARTIES[0],
            gross_inr=115000.00,
            utr="RZP_UTR_REPLAY_9901",
            source_channel="ERP_CSV_BATCH",
            force_stage_3=True,
        )
    )
    records.append(
        _make_standard_record(
            idx=61,
            order_id="ORD-1062",
            counterparty=COUNTERPARTIES[0],
            gross_inr=115000.00,
            utr="RZP_UTR_REPLAY_9901",
            source_channel="ERP_CSV_BATCH",
            force_stage_3=True,
        )
    )

    # 63-64 (2 records): Same-day duplicate order ID abstention -> Abstain
    records.append(
        _make_standard_record(
            idx=62,
            order_id="ORD-1063",
            counterparty=COUNTERPARTIES[2],
            gross_inr=52000.00,
            utr="RZP_UTR_DUP_A1",
            source_channel="ERP_CSV_BATCH",
            force_stage_3=True,
        )
    )
    records.append(
        _make_standard_record(
            idx=63,
            order_id="ORD-1063",
            counterparty=COUNTERPARTIES[2],
            gross_inr=52000.00,
            utr="RZP_UTR_DUP_A2",
            source_channel="ERP_CSV_BATCH",
            force_stage_3=True,
        )
    )

    # 65 (1 record): Sec 194J TDS under-deduction variance (10% expected vs 2% deducted) -> Abstain
    rec_65 = _make_standard_record(
        idx=64,
        order_id="ORD-1065",
        counterparty=COUNTERPARTIES[1],  # Deccan Cloud Services (TECH_10PCT)
        gross_inr=140000.00,
        utr="RZP_UTR_TDS_1065",
        source_channel="ERP_CSV_BATCH",
        force_stage_3=True,
    )
    # Deduct only 2% TDS instead of 10%, creating an INR 11,200 compliance gap
    rec_65["tds_receivable_inr"] = 2800.00
    rec_65["settled_inr"] = round(140000.00 - rec_65["gateway_fee_inr"] - rec_65["gst_on_fee_inr"] - 2800.00, 2)
    records.append(rec_65)

    assert len(records) == 65, f"Expected 65 records, got {len(records)}"
    return records
