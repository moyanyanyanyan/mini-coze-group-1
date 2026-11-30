ALTER TABLE "KnowledgeChunk"
  ADD COLUMN "imageBytes" BYTEA,
  ADD COLUMN "imageMimeType" TEXT,
  ADD COLUMN "visualLocation" JSONB;
