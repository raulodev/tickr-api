-- Renombra el estado final y agrega el estado de verificación.
ALTER TYPE "IssueStatus" RENAME VALUE 'CLOSED' TO 'DONE';
ALTER TYPE "IssueStatus" ADD VALUE 'TO_VERIFY' BEFORE 'DONE';

-- Los eventos de historial guardan el valor como texto.
UPDATE "IssueEvent"
SET "oldValue" = 'DONE'
WHERE "type" = 'STATUS_CHANGED' AND "oldValue" = 'CLOSED';

UPDATE "IssueEvent"
SET "newValue" = 'DONE'
WHERE "type" = 'STATUS_CHANGED' AND "newValue" = 'CLOSED';
