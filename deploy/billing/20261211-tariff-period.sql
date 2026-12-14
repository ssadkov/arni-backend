BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "AccountBudget"
    ADD COLUMN "planId" TEXT,
    ADD COLUMN "paidUntil" TIMESTAMP(3),
    ADD COLUMN "periodEndsAt" TIMESTAMP(3),
    ADD COLUMN "periodInvoiceId" TEXT;

ALTER TABLE "BudgetReservation"
    ADD COLUMN "periodWalletId" TEXT REFERENCES "BudgetWallet"("id") ON DELETE NO ACTION ON UPDATE CASCADE,
    ADD COLUMN "periodMicros" INTEGER NOT NULL DEFAULT 0;

COMMIT;
