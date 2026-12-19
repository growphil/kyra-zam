-- AlterTable
ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "modeOfPurchase" TEXT;
ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "invoiceDocumentUrl" TEXT;
ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "invoiceDocumentName" TEXT;
