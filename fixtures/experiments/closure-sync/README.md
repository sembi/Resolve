# closure-sync learning experiment (synthetic)

Small, separate source extract used only by the judge "Learn" step. It is outside the INV-NQ-11 November totals.

- `events.jsonl` – Relaydesk product events for two December tickets. Both closures were mirrored by the
  `closure-sync` connector, so the product records show `actor = sync_service`, not who really closed the ticket.
- `helpdesk_audit.csv` – the original help-desk audit row for each ticket, with the real final closer.
- `connectors.csv` – connector versions. A simulated upgrade to v2 is a per-workspace control in the app.

No file here says which tickets are billable. The rule that the help-desk audit is authoritative for
closure-sync v1 only exists after an Operations reviewer confirms it in the app.
