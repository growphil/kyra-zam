-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "AssetExpenseType" AS ENUM ('CAPEX', 'OPEX');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable
ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "expenseType" "AssetExpenseType" NOT NULL DEFAULT 'CAPEX';

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CompanyAsset_expenseType_idx" ON "CompanyAsset"("expenseType");
