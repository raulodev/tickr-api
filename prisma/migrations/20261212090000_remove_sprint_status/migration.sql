-- DropIndex
DROP INDEX "Sprint_active_per_board";

-- AlterTable
ALTER TABLE "Sprint" DROP COLUMN "status";

-- DropEnum
DROP TYPE "SprintStatus";

-- CreateIndex
CREATE UNIQUE INDEX "Sprint_boardId_startsAt_key" ON "Sprint"("boardId", "startsAt");
