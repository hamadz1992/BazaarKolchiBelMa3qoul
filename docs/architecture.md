# Architecture

## Financial model

The application does not use a cash-register/session domain in 0.4.0.

- Sales store the payment method and paid amount.
- Sale payments are stored in `payments`.
- Customer debt payments are stored in `customer_payments`.
- Expenses are stored as operating expenses and are excluded from profit when cancelled.
- Returns affect sales/inventory and are audited; they do not require an open cash session.
- Financial reporting derives payment totals directly from the transactional tables.

The legacy `cash_sessions` and `cash_movements` tables are intentionally retained for backward compatibility with existing databases and backups, but no active application workflow reads or writes them.

## Transactions

Sales, payments, returns, customer-ledger rebalancing, and stock movements that belong to one business operation remain inside the same PostgreSQL transaction whenever the operation requires multiple writes.
