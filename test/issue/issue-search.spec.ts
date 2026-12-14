import { describe, expect, it, vi } from 'vitest';
import { buildSearchFilter, escapeLike } from '../../src/issue/issue-search.js';

// Avoids loading the real Prisma client (here it is only used as a type)
vi.mock('../generated/prisma/client', () => ({ Prisma: {} }));

const textMatch = (term: string) => ({
  OR: [
    { title: { contains: term, mode: 'insensitive' } },
    { description: { contains: term, mode: 'insensitive' } },
  ],
});

describe('escapeLike', () => {
  it('escapes %, _ and the backslash', () => {
    expect(escapeLike('100%_\\')).toBe('100\\%\\_\\\\');
  });

  it('does not modify normal text', () => {
    expect(escapeLike('mobile login')).toBe('mobile login');
  });
});

describe('buildSearchFilter', () => {
  it('searches one word in title and description without case distinction', () => {
    expect(buildSearchFilter('login')).toEqual({ AND: [textMatch('login')] });
  });

  it('requires all words and ignores repeated spaces', () => {
    expect(buildSearchFilter('login   mobile  api')).toEqual({
      AND: [textMatch('login'), textMatch('mobile'), textMatch('api')],
    });
  });

  it('limits the number of words to 5', () => {
    const filter = buildSearchFilter('a b c d e f g');

    expect((filter.AND as unknown[]).length).toBe(5);
  });

  it('escapes the wildcards of each word', () => {
    expect(buildSearchFilter('100% snake_case')).toEqual({
      AND: [textMatch('100\\%'), textMatch('snake\\_case')],
    });
  });

  it('recognizes an issue key and also searches the text', () => {
    expect(buildSearchFilter('tkr-12')).toEqual({
      OR: [
        { AND: [textMatch('tkr-12')] },
        { number: 12, project: { key: 'TKR' } },
      ],
    });
  });

  it('normalizes the key to uppercase whatever the capitalization', () => {
    const filter = buildSearchFilter('TkR-7');

    expect(filter.OR).toContainEqual({ number: 7, project: { key: 'TKR' } });
  });

  it.each(['tkr-', 'tkr-abc', 'a-1', 'tkr-9999999999', 'error tkr-1'])(
    'does not treat "%s" as an issue key',
    (q) => {
      const filter = buildSearchFilter(q);

      expect(filter.OR).toBeUndefined();
      expect(filter.AND).toBeDefined();
    },
  );
});
