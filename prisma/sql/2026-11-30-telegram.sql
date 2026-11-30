CREATE TABLE "TelegramLink" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),
    "chatId" TEXT,
    "telegramUserId" TEXT,
    "telegramName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelegramLink_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TelegramLink_tokenHash_key" ON "TelegramLink"("tokenHash");
CREATE INDEX "TelegramLink_userId_createdAt_idx" ON "TelegramLink"("userId", "createdAt");

CREATE TABLE "TelegramBinding" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "activeKey" TEXT,
    "chatId" TEXT NOT NULL,
    "telegramUserId" TEXT NOT NULL,
    "telegramName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "TelegramBinding_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TelegramBinding_activeKey_key" ON "TelegramBinding"("activeKey");
CREATE INDEX "TelegramBinding_userId_createdAt_idx" ON "TelegramBinding"("userId", "createdAt");

CREATE TABLE "TelegramDelivery" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "retryAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TelegramDelivery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TelegramDelivery_userId_runId_bindingId_key" ON "TelegramDelivery"("userId", "runId", "bindingId");

CREATE TABLE "TelegramUpdate" (
    "updateId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelegramUpdate_pkey" PRIMARY KEY ("updateId")
);

ALTER TABLE "TelegramLink" ADD CONSTRAINT "TelegramLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramBinding" ADD CONSTRAINT "TelegramBinding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramDelivery" ADD CONSTRAINT "TelegramDelivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelegramDelivery" ADD CONSTRAINT "TelegramDelivery_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "TelegramBinding"("id") ON DELETE CASCADE ON UPDATE CASCADE;
