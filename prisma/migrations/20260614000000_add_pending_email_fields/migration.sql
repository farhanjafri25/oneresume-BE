-- AlterTable
ALTER TABLE "users" ADD COLUMN "pendingEmail" TEXT;
ALTER TABLE "users" ADD COLUMN "pendingEmailOtp" TEXT;
ALTER TABLE "users" ADD COLUMN "pendingEmailOtpExpiresAt" TIMESTAMP(3);
