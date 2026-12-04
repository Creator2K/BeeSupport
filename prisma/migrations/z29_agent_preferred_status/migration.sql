ALTER TABLE "User" ADD COLUMN "preferredStatus" "AgentStatus" NOT NULL DEFAULT 'ONLINE';
-- Older records have only the effective status. Start from their last stored value.
UPDATE "User" SET "preferredStatus" = status WHERE status <> 'ONLINE';
