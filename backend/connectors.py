"""Real external data connectors & Razorpay HMAC-SHA256 webhook verifier."""

from __future__ import annotations

import hashlib
import hmac
import os
from datetime import datetime, timezone
from typing import Any, Dict, Optional

import httpx

FRANKFURTER_USD_URL = "https://api.frankfurter.app/latest?from=USD&to=INR,EUR,GBP"
SEC_EDGAR_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK0001067491.json"

_CACHED_FX: Dict[str, Any] = {
    "base": "INR",
    "rates_to_inr": {
        "USD": 84.42,
        "EUR": 89.18,
        "GBP": 107.15,
        "INR": 1.0,
    },
    "as_of": "2026-12-05",
    "source": "Frankfurter Cached Benchmark",
    "live": False,
}

_CACHED_SEC: Dict[str, Any] = {
    "cik": "0001067491",
    "entity_name": "INFOSYS LIMITED",
    "metrics": {
        "Assets": {"val": 17419000000, "unit": "USD", "end": "2025-03-31", "form": "20-F"},
        "ProfitLoss": {"val": 3162000000, "unit": "USD", "end": "2025-03-31", "form": "20-F"},
        "CashAndCashEquivalents": {"val": 2861000000, "unit": "USD", "end": "2025-03-31", "form": "20-F"},
        "Revenue": {"val": 10939000000, "unit": "USD", "end": "2018-03-31", "form": "20-F"},
    },
    "source": "SEC EDGAR XBRL Cached Fallback",
    "live": False,
}


async def fetch_live_fx_rates() -> Dict[str, Any]:
    """Fetch live USD, EUR, GBP -> INR rates from Frankfurter (with cached fallback)."""
    global _CACHED_FX
    try:
        async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
            resp = await client.get(FRANKFURTER_USD_URL)
            resp.raise_for_status()
            data = resp.json()
            rates = data.get("rates", {})
            usd_to_inr = float(rates["INR"])
            usd_to_eur = float(rates["EUR"])
            usd_to_gbp = float(rates["GBP"])

            eur_to_inr = round(usd_to_inr / usd_to_eur, 4)
            gbp_to_inr = round(usd_to_inr / usd_to_gbp, 4)

            result = {
                "base": "INR",
                "rates_to_inr": {
                    "USD": round(usd_to_inr, 4),
                    "EUR": eur_to_inr,
                    "GBP": gbp_to_inr,
                    "INR": 1.0,
                },
                "as_of": data.get("date", datetime.now(timezone.utc).strftime("%Y-%m-%d")),
                "source": "https://api.frankfurter.app/latest?from=USD&to=INR",
                "live": True,
                "fetched_at": datetime.now(timezone.utc).isoformat(),
            }
            _CACHED_FX = result
            return result
    except Exception as exc:
        fallback = dict(_CACHED_FX)
        fallback["fallback_reason"] = str(exc)
        fallback["fetched_at"] = datetime.now(timezone.utc).isoformat()
        return fallback


def _extract_latest_fact(facts: Dict[str, Any], tag: str) -> Optional[Dict[str, Any]]:
    all_facts = facts.get("facts", {})
    for taxonomy in ("ifrs-full", "us-gaap"):
        tax_node = all_facts.get(taxonomy, {})
        node = tax_node.get(tag)
        if not node:
            continue
        usd_list = node.get("units", {}).get("USD", [])
        if not usd_list:
            continue
        annual = [
            item
            for item in usd_list
            if item.get("form") in ("20-F", "10-K", "10-Q", "6-K") and item.get("val") is not None
        ]
        pool = annual if annual else usd_list
        latest = sorted(pool, key=lambda x: (x.get("end", ""), x.get("filed", "")))[-1]
        return {
            "val": latest.get("val"),
            "unit": "USD",
            "end": latest.get("end"),
            "filed": latest.get("filed"),
            "form": latest.get("form"),
        }
    return None


async def fetch_sec_counterparty_facts() -> Dict[str, Any]:
    """Fetch live corporate financial facts from SEC EDGAR XBRL API."""
    global _CACHED_SEC
    headers = {
        "User-Agent": "FinOpsController/1.0 audit@finops.local",
        "Accept": "application/json",
    }
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            resp = await client.get(SEC_EDGAR_URL, headers=headers)
            resp.raise_for_status()
            payload = resp.json()

            metrics: Dict[str, Any] = {}
            for tag in (
                "Assets",
                "ProfitLoss",
                "CashAndCashEquivalents",
                "Revenue",
                "Revenues",
                "CashAndCashEquivalentsAtCarryingValue",
            ):
                fact = _extract_latest_fact(payload, tag)
                if fact:
                    metrics[tag] = fact

            result = {
                "cik": str(payload.get("cik", "0001067491")).zfill(10),
                "entity_name": payload.get("entityName", "SEC Registered Counterparty"),
                "metrics": metrics,
                "source": SEC_EDGAR_URL,
                "live": True,
                "fetched_at": datetime.now(timezone.utc).isoformat(),
            }
            _CACHED_SEC = result
            return result
    except Exception as exc:
        fallback = dict(_CACHED_SEC)
        fallback["fallback_reason"] = str(exc)
        fallback["fetched_at"] = datetime.now(timezone.utc).isoformat()
        return fallback


WEBHOOK_SECRET = "rzp_test_whsec_finops_2026"


def get_webhook_secret() -> str:
    return WEBHOOK_SECRET


def verify_razorpay_signature(
    raw_body: bytes,
    signature: str,
    secret: Optional[str] = None,
) -> bool:
    """Verify Razorpay X-Razorpay-Signature using constant-time hmac.compare_digest."""
    effective_secret = secret if secret is not None else get_webhook_secret()
    if not effective_secret or not signature:
        return False
    expected_sig = hmac.new(
        effective_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected_sig, signature.strip())


def compute_razorpay_signature(raw_body: bytes, secret: Optional[str] = None) -> str:
    """Generate HMAC-SHA256 signature for webhook payload verification."""
    effective_secret = secret if secret is not None else get_webhook_secret()
    return hmac.new(
        effective_secret.encode("utf-8"),
        raw_body,
        hashlib.sha256,
    ).hexdigest()
