import { Prisma } from '../generated/prisma/client.js';

const MAX_TERMS = 5;
// Visible key of an issue: TKR-12 (the number is limited so it does not overflow the database Int)
const ISSUE_KEY = /^([a-z][a-z0-9]{1,9})-(\d{1,9})$/i;

/** Prisma does not escape LIKE wildcards: % and _ from the user must be treated as literal text */
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

export function buildSearchFilter(q: string): Prisma.IssueWhereInput {
  const terms = q.split(/\s+/).filter(Boolean).slice(0, MAX_TERMS);

  // All words must appear, each one in the title or in the description
  const text: Prisma.IssueWhereInput = {
    AND: terms.map((term): Prisma.IssueWhereInput => ({
      OR: [
        { title: { contains: escapeLike(term), mode: 'insensitive' } },
        { description: { contains: escapeLike(term), mode: 'insensitive' } },
      ],
    })),
  };

  const key = ISSUE_KEY.exec(q.trim());
  if (!key) return text;

  return {
    OR: [
      text,
      { number: Number(key[2]), project: { key: key[1].toUpperCase() } },
    ],
  };
}
