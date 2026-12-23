import type { Prisma } from '../generated/prisma/client.js';

/** The pinned organization of the user goes first; the rest keep creation order. */
export const MEMBERSHIP_ORDER_BY = [
  { pinned: 'desc' },
  { createdAt: 'asc' },
] satisfies Prisma.MembershipOrderByWithRelationInput[];
