-- CreateEnum
CREATE TYPE "IssueLabel" AS ENUM ('BUG', 'FEATURE', 'DOCUMENTATION', 'ENHANCEMENT', 'QUESTION', 'DESIGN', 'PERFORMANCE', 'SECURITY', 'CHORE');

-- AlterEnum
ALTER TYPE "IssueEventType" ADD VALUE 'LABELS_CHANGED';

-- AlterTable
ALTER TABLE "Issue" ADD COLUMN     "labels" "IssueLabel"[] DEFAULT ARRAY[]::"IssueLabel"[];
