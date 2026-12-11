-- AlterTable
ALTER TABLE "CompanyAsset" ADD COLUMN IF NOT EXISTS "imageUrls" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Backfill existing single imageUrl into imageUrls array
UPDATE "CompanyAsset"
SET "imageUrls" = ARRAY["imageUrl"]
WHERE "imageUrl" IS NOT NULL
  AND ("imageUrls" IS NULL OR array_length("imageUrls", 1) IS NULL);
