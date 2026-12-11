-- CreateEnum
CREATE TYPE "SprintStatus" AS ENUM ('ACTIVE', 'COMPLETED');

-- CreateTable
CREATE TABLE "AgileBoard" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "wipLimit" INTEGER NOT NULL DEFAULT 10,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgileBoard_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sprint" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "durationWeeks" INTEGER NOT NULL,
    "status" "SprintStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Sprint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SprintItem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sprintId" TEXT NOT NULL,
    "issueId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SprintItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgileBoard_projectId_key" ON "AgileBoard"("projectId");

-- CreateIndex
CREATE INDEX "AgileBoard_tenantId_idx" ON "AgileBoard"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "AgileBoard_tenantId_projectId_key" ON "AgileBoard"("tenantId", "projectId");

-- CreateIndex
CREATE UNIQUE INDEX "AgileBoard_tenantId_id_key" ON "AgileBoard"("tenantId", "id");

-- CreateIndex
CREATE INDEX "Sprint_tenantId_boardId_idx" ON "Sprint"("tenantId", "boardId");

-- CreateIndex
CREATE UNIQUE INDEX "Sprint_boardId_number_key" ON "Sprint"("boardId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "Sprint_tenantId_id_key" ON "Sprint"("tenantId", "id");

-- CreateIndex
CREATE INDEX "SprintItem_tenantId_sprintId_idx" ON "SprintItem"("tenantId", "sprintId");

-- CreateIndex
CREATE INDEX "SprintItem_issueId_idx" ON "SprintItem"("issueId");

-- CreateIndex
CREATE UNIQUE INDEX "SprintItem_sprintId_issueId_key" ON "SprintItem"("sprintId", "issueId");

-- AddForeignKey
ALTER TABLE "AgileBoard" ADD CONSTRAINT "AgileBoard_tenantId_projectId_fkey" FOREIGN KEY ("tenantId", "projectId") REFERENCES "Project"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Sprint" ADD CONSTRAINT "Sprint_tenantId_boardId_fkey" FOREIGN KEY ("tenantId", "boardId") REFERENCES "AgileBoard"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SprintItem" ADD CONSTRAINT "SprintItem_tenantId_sprintId_fkey" FOREIGN KEY ("tenantId", "sprintId") REFERENCES "Sprint"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SprintItem" ADD CONSTRAINT "SprintItem_tenantId_issueId_fkey" FOREIGN KEY ("tenantId", "issueId") REFERENCES "Issue"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Un solo sprint activo por tablero, incluso con peticiones simultáneas
CREATE UNIQUE INDEX "Sprint_active_per_board" ON "Sprint"("boardId") WHERE "status" = 'ACTIVE';
