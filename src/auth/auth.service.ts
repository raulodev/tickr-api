import {
  ConflictException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'node:crypto';
import { MEMBERSHIP_ORDER_BY } from '../common/membership-order.js';
import { generateSlug } from '../common/slug.js';
import { Prisma, Role } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshDto } from './dto/refresh.dto.js';
import {
  generateToken,
  hashToken,
  REFRESH_TOKEN_TTL_MS,
  REVOKED_RETENTION_MS,
} from './refresh-token.js';
import { AuthProviderFactory } from './providers/auth-provider.factory.js';

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private jwt: JwtService,
  ) {}

  /**
   *
   * This method is to register or login accounts
   */
  async login(dto: LoginDto) {
    const provider = AuthProviderFactory.getProvider(dto.provider);

    const isValid = await provider.isCredentialsValid({
      oAuthToken: dto.oAuthToken,
      email: dto.email,
    });

    if (!isValid) throw new ForbiddenException(t('auth.AUTHENTICATION_FAILED'));

    const exists = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });

    if (!exists) {
      const slug = generateSlug('Default');

      await this.prisma.$transaction(async (tx) => {
        const tenant = await tx.tenant.create({
          data: { name: 'Default', slug },
        });
        return tx.user.create({
          data: {
            email: dto.email,
            name: dto.name,
            memberships: { create: { tenantId: tenant.id, role: Role.ADMIN } },
          },
          include: { memberships: true },
        });
      });
    }

    const membershipsInclude = {
      orderBy: MEMBERSHIP_ORDER_BY,
      include: { tenant: { select: { id: true, name: true, slug: true } } },
    } as const;
    let user = await this.prisma.user.findUniqueOrThrow({
      where: { email: dto.email },
      include: { memberships: membershipsInclude },
    });

    // A user can lose their last organization when an admin deletes it.
    if (user.memberships.length === 0) {
      await this.prisma.$transaction(async (tx) => {
        const tenant = await tx.tenant.create({
          data: { name: 'Default', slug: generateSlug('Default') },
        });
        await tx.membership.create({
          data: { userId: user.id, tenantId: tenant.id, role: Role.ADMIN },
        });
      });
      user = await this.prisma.user.findUniqueOrThrow({
        where: { email: dto.email },
        include: { memberships: membershipsInclude },
      });
    }

    const [membership] = user.memberships;

    await this.purgeStaleTokens(user.id);
    return {
      ...(await this.startSession(user.id, membership)),
      organizations: user.memberships.map((m) => ({
        id: m.tenant.id,
        name: m.tenant.name,
        slug: m.tenant.slug,
        role: m.role,
        pinned: m.pinned,
      })),
    };
  }

  async switchTenant(userId: string, tenantId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_tenantId: { userId, tenantId } },
    });
    if (!membership) throw new ForbiddenException(t('auth.NOT_A_MEMBER'));

    return this.signToken(userId, membership);
  }

  private async signToken(
    userId: string,
    membership: { tenantId: string; role: Role },
  ) {
    const payload = {
      sub: userId,
      tenantId: membership.tenantId,
      role: membership.role,
    };
    return { access_token: await this.jwt.signAsync(payload) };
  }

  async issueToken(
    userId: string,
    membership: { tenantId: string; role: Role },
  ) {
    return this.signToken(userId, membership);
  }

  async refresh(dto: RefreshDto) {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(dto.refreshToken) },
    });
    if (!stored)
      throw new UnauthorizedException(t('auth.INVALID_REFRESH_TOKEN'));

    if (stored.revokedAt) {
      // A used or revoked token that comes back: possible theft. The whole session is closed.
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException(t('auth.INVALID_REFRESH_TOKEN'));
    }
    if (stored.expiresAt <= new Date()) {
      throw new UnauthorizedException(t('auth.INVALID_REFRESH_TOKEN'));
    }

    // The organization is resolved before consuming the token: if it fails, the client can retry
    const membership = await this.resolveMembership(
      stored.userId,
      dto.tenantId,
    );

    // Atomic rotation: only one request can consume this token
    const refresh_token = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.refreshToken.updateMany({
        where: { id: stored.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (count === 0) return null; // another request consumed it first
      return this.createRefreshToken(tx, stored.userId, stored.familyId);
    });

    if (!refresh_token) {
      await this.revokeFamily(stored.familyId);
      throw new UnauthorizedException(t('auth.INVALID_REFRESH_TOKEN'));
    }
    return {
      ...(await this.issueToken(stored.userId, membership)),
      refresh_token,
    };
  }

  /** Closes the session that the token belongs to. Idempotent: an unknown token is not an error. */
  async logout(refreshToken: string) {
    const stored = await this.prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(refreshToken) },
    });
    if (stored) await this.revokeFamily(stored.familyId);
  }

  async logoutAll(userId: string) {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async deleteAccount(userId: string) {
    const password = await bcrypt.hash(randomUUID(), 10);
    const email = `deleted-${randomUUID()}@anonymized.invalid`;
    const now = new Date();

    await this.prisma.$transaction(async (tx) => {
      const currentMemberships = await tx.membership.findMany({
        where: { userId },
        select: { tenantId: true },
      });
      const tenantIds = [
        ...new Set(currentMemberships.map(({ tenantId }) => tenantId)),
      ].sort();

      for (const tenantId of tenantIds) {
        await tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenantId} FOR UPDATE`;
      }

      const memberships = await tx.membership.findMany({
        where: { userId },
        select: { tenantId: true, role: true },
      });
      for (const membership of memberships) {
        if (membership.role !== Role.ADMIN) continue;

        const adminCount = await tx.membership.count({
          where: { tenantId: membership.tenantId, role: Role.ADMIN },
        });
        if (adminCount <= 1)
          throw new ConflictException(t('tenant.LAST_ADMIN'));
      }

      const assignedIssues = await tx.issue.findMany({
        where: { assigneeId: userId },
        select: { id: true, tenantId: true },
      });
      if (assignedIssues.length > 0) {
        await tx.issueEvent.createMany({
          data: assignedIssues.map(({ id, tenantId }) => ({
            tenantId,
            issueId: id,
            actorId: userId,
            type: 'ASSIGNEE_CHANGED' as const,
            oldValue: userId,
            newValue: null,
          })),
        });
      }
      await tx.issue.updateMany({
        where: { assigneeId: userId },
        data: { assigneeId: null },
      });
      await tx.projectMember.deleteMany({ where: { userId } });
      await tx.membership.deleteMany({ where: { userId } });
      await tx.refreshToken.deleteMany({ where: { userId } });
      await tx.authToken.deleteMany({ where: { userId } });
      await tx.user.update({
        where: { id: userId },
        data: {
          email,
          name: null,
          password,
          emailVerifiedAt: null,
          passwordChangedAt: now,
        },
      });
    });
  }

  private async startSession(
    userId: string,
    membership: { tenantId: string; role: Role },
  ) {
    const refresh_token = await this.createRefreshToken(
      this.prisma,
      userId,
      randomUUID(),
    );
    return { ...(await this.issueToken(userId, membership)), refresh_token };
  }

  private async createRefreshToken(
    db: Prisma.TransactionClient,
    userId: string,
    familyId: string,
  ) {
    const token = generateToken();
    await db.refreshToken.create({
      data: {
        userId,
        familyId,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      },
    });
    return token;
  }

  private async resolveMembership(userId: string, tenantId?: string) {
    if (tenantId) {
      const membership = await this.prisma.membership.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
      });
      if (!membership) throw new ForbiddenException(t('auth.NOT_A_MEMBER'));
      return membership;
    }
    const first = await this.prisma.membership.findFirst({
      where: { userId },
      orderBy: MEMBERSHIP_ORDER_BY,
    });
    if (!first) throw new ForbiddenException(t('auth.NO_ORGANIZATION'));
    return first;
  }

  private revokeFamily(familyId: string) {
    return this.prisma.refreshToken.updateMany({
      where: { familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private purgeStaleTokens(userId: string) {
    const now = Date.now();
    return this.prisma.refreshToken.deleteMany({
      where: {
        userId,
        OR: [
          { expiresAt: { lt: new Date(now) } },
          { revokedAt: { lt: new Date(now - REVOKED_RETENTION_MS) } },
        ],
      },
    });
  }
}
