-- Indexes for admin dashboard time-range aggregations and operational alerts.
-- Safe to run again. Must run outside a transaction block (CREATE INDEX CONCURRENTLY).
-- Do not use `prisma db push`.

CREATE INDEX CONCURRENTLY IF NOT EXISTS "UsageLog_createdAt_idx"
    ON "UsageLog" ("createdAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "PaymentNotice_createdAt_idx"
    ON "PaymentNotice" ("createdAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "BudgetReservation_status_createdAt_idx"
    ON "BudgetReservation" ("status", "createdAt");

CREATE INDEX CONCURRENTLY IF NOT EXISTS "User_createdAt_idx"
    ON "User" ("createdAt");
