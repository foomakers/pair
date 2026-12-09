# Map the specialist report to the coupling contract

The native `report` contains a `level`, a `rationale`, and `relationships`. Translate levels `clear`, `acceptable`, `material`, and `blocking` to `balanced`, `tolerable`, `significant`, and `critical`, respectively.

Return `{"status":"ok","outputs":{"verdict":"…","findings":"…"}}`. Set `verdict` to the translated level followed by ` — ` and the rationale on one line. Set `findings` to one Markdown line per native relationship, using its translated level, exact left and right repository paths, dependency strength, team distance, volatility, and supporting note.

```text
- **Tolerable** `src/billing.ts` ↔ `src/checkout.ts` · strength contract · distance high · volatility low — Billing calls Checkout through its stable pricing interface.
```

Use the provided relationship data and preserve its evidence. Return an empty findings string for a balanced report with no relationships. Return a failure envelope with `status: "failed"` and a reason if the report cannot be translated.
