-- AlterTable
ALTER TABLE "driver_profiles" ADD COLUMN     "aiVerification" JSONB,
ADD COLUMN     "aiVerifiedAt" TIMESTAMP(3);
