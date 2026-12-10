import type {
  IssueLabel,
  IssuePriority,
  IssueStatus,
} from '../generated/prisma/client.js';

export type IssueChange = {
  type:
    | 'STATUS_CHANGED'
    | 'PRIORITY_CHANGED'
    | 'ASSIGNEE_CHANGED'
    | 'LABELS_CHANGED';
  oldValue: string | null;
  newValue: string | null;
};

type Tracked = {
  status?: IssueStatus;
  priority?: IssuePriority;
  assigneeId?: string | null;
  labels?: IssueLabel[];
};

/** Las etiquetas se guardan en el evento como una lista ordenada separada por comas. */
export const formatLabels = (labels: IssueLabel[]) =>
  labels.length > 0 ? [...labels].sort().join(',') : null;

/** Compara los campos con seguimiento. `undefined` significa "no tocar". */
export function diffIssue(
  current: Required<Tracked>,
  dto: Tracked,
): IssueChange[] {
  const changes: IssueChange[] = [];

  if (dto.status !== undefined && dto.status !== current.status) {
    changes.push({
      type: 'STATUS_CHANGED',
      oldValue: current.status,
      newValue: dto.status,
    });
  }
  if (dto.priority !== undefined && dto.priority !== current.priority) {
    changes.push({
      type: 'PRIORITY_CHANGED',
      oldValue: current.priority,
      newValue: dto.priority,
    });
  }
  if (dto.assigneeId !== undefined && dto.assigneeId !== current.assigneeId) {
    changes.push({
      type: 'ASSIGNEE_CHANGED',
      oldValue: current.assigneeId,
      newValue: dto.assigneeId,
    });
  }
  if (dto.labels !== undefined) {
    const oldValue = formatLabels(current.labels);
    const newValue = formatLabels(dto.labels);
    if (oldValue !== newValue) {
      changes.push({ type: 'LABELS_CHANGED', oldValue, newValue });
    }
  }
  return changes;
}
