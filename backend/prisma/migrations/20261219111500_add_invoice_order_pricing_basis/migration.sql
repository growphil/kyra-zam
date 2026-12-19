-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "InvoicePricingBasis" AS ENUM ('AS_PER_CUSTOMS', 'AS_PER_PRICE');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable
ALTER TABLE "InvoiceOrder" ADD COLUMN IF NOT EXISTS "pricingBasis" "InvoicePricingBasis" NOT NULL DEFAULT 'AS_PER_CUSTOMS';
