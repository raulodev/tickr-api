import { describe, expect, it } from 'vitest';
import { diffIssue } from '../../src/issue/issue-history.js';

describe('diffIssue', () => {
  const current = {
    status: 'OPEN',
    priority: 'MEDIUM',
    assigneeId: null,
    labels: [],
  } as const;

  it('records nothing when no tracked field is sent', () => {
    expect(diffIssue(current, {})).toEqual([]);
  });

  it('records nothing when the sent value is the one it already has', () => {
    expect(
      diffIssue(current, {
        status: 'OPEN',
        priority: 'MEDIUM',
        assigneeId: null,
      }),
    ).toEqual([]);
  });

  it('records the status change with the old and the new value', () => {
    expect(diffIssue(current, { status: 'DONE' })).toEqual([
      { type: 'STATUS_CHANGED', oldValue: 'OPEN', newValue: 'DONE' },
    ]);
  });

  it('records one event per field that changes, in a fixed order', () => {
    expect(
      diffIssue(current, {
        assigneeId: 'user-2',
        priority: 'HIGH',
        status: 'IN_PROGRESS',
      }),
    ).toEqual([
      { type: 'STATUS_CHANGED', oldValue: 'OPEN', newValue: 'IN_PROGRESS' },
      { type: 'PRIORITY_CHANGED', oldValue: 'MEDIUM', newValue: 'HIGH' },
      { type: 'ASSIGNEE_CHANGED', oldValue: null, newValue: 'user-2' },
    ]);
  });

  it('records the assignment, the change and the removal of the assignee', () => {
    expect(diffIssue(current, { assigneeId: 'user-2' })).toEqual([
      { type: 'ASSIGNEE_CHANGED', oldValue: null, newValue: 'user-2' },
    ]);
    expect(
      diffIssue({ ...current, assigneeId: 'user-2' }, { assigneeId: 'user-3' }),
    ).toEqual([
      { type: 'ASSIGNEE_CHANGED', oldValue: 'user-2', newValue: 'user-3' },
    ]);
    expect(
      diffIssue({ ...current, assigneeId: 'user-2' }, { assigneeId: null }),
    ).toEqual([
      { type: 'ASSIGNEE_CHANGED', oldValue: 'user-2', newValue: null },
    ]);
  });

  it('records the added and removed labels in a sorted list', () => {
    expect(diffIssue(current, { labels: ['BUG', 'FEATURE'] })).toEqual([
      { type: 'LABELS_CHANGED', oldValue: null, newValue: 'BUG,FEATURE' },
    ]);
    expect(
      diffIssue({ ...current, labels: ['BUG', 'FEATURE'] }, { labels: ['BUG'] }),
    ).toEqual([
      { type: 'LABELS_CHANGED', oldValue: 'BUG,FEATURE', newValue: 'BUG' },
    ]);
    expect(
      diffIssue({ ...current, labels: ['BUG'] }, { labels: [] }),
    ).toEqual([{ type: 'LABELS_CHANGED', oldValue: 'BUG', newValue: null }]);
  });

  it('does not record labels when the list is the same, regardless of order', () => {
    expect(
      diffIssue(
        { ...current, labels: ['BUG', 'FEATURE'] },
        { labels: ['FEATURE', 'BUG'] },
      ),
    ).toEqual([]);
  });

  it('ignores untracked fields', () => {
    expect(
      diffIssue(current, { title: 'Nuevo', description: 'Texto' } as never),
    ).toEqual([]);
  });
});
