import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service.js';
import { MEMBERSHIP_ORDER_BY } from '../common/membership-order.js';
import { generateSlug } from '../common/slug.js';
import { Prisma, Role } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AddMemberDto } from './dto/add-member.dto.js';
import { ChangeRoleDto } from './dto/change-role.dto.js';
import { CreateTenantDto } from './dto/create-tenant.dto.js';
import { DeleteTenantResponseDto } from './dto/delete-tenant-response.dto.js';
import { SetTenantPinnedDto } from './dto/set-tenant-pinned.dto.js';
import { UpdateTenantDto } from './dto/update-tenant.dto.js';
import {
  MemberProjectsResponseDto,
  UpdateMemberProjectsDto,
} from '../project/dto/member-projects.dto.js';

const memberInclude = {
  user: { select: { id: true, email: true, name: true } },
} as const;

const toMember = (m: {
  role: Role;
  user: { id: string; email: string; name: string | null };
}) => ({
  userId: m.user.id,
  email: m.user.email,
  name: m.user.name,
  role: m.role,
});

@Injectable()
export class TenantService {
  constructor(
    private prisma: PrismaService,
    private auth: AuthService,
  ) {}

  async create(userId: string, dto: CreateTenantDto) {
    const membership = await this.prisma.membership.create({
      data: {
        role: Role.ADMIN,
        user: { connect: { id: userId } },
        tenant: { create: { name: dto.name, slug: generateSlug(dto.name) } },
      },
      include: { tenant: { select: { id: true, name: true, slug: true } } },
    });

    return {
      organization: {
        ...membership.tenant,
        role: membership.role,
        pinned: false,
      },
      ...(await this.auth.issueToken(userId, membership)),
    };
  }

  async list(userId: string) {
    const memberships = await this.prisma.membership.findMany({
      where: { userId },
      orderBy: MEMBERSHIP_ORDER_BY,
      include: { tenant: { select: { id: true, name: true, slug: true } } },
    });

    return memberships.map((membership) => ({
      ...membership.tenant,
      role: membership.role,
      pinned: membership.pinned,
    }));
  }

  async rename(tenantId: string, userId: string, dto: UpdateTenantDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockTenant(tx, tenantId);

      const membership = await tx.membership.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
        select: { role: true, pinned: true },
      });
      if (!membership) throw new NotFoundException(t('tenant.NOT_FOUND'));

      const tenant = await tx.tenant.update({
        where: { id: tenantId },
        data: { name: dto.name, slug: generateSlug(dto.name) },
        select: { id: true, name: true, slug: true },
      });

      return {
        ...tenant,
        role: membership.role,
        pinned: membership.pinned,
      };
    });
  }

  async remove(
    tenantId: string,
    userId: string,
  ): Promise<DeleteTenantResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await this.lockTenant(tx, tenantId);

      const tenant = await tx.tenant.findUnique({
        where: { id: tenantId },
        select: { id: true },
      });
      if (!tenant) throw new NotFoundException(t('tenant.NOT_FOUND'));

      await tx.tenant.delete({ where: { id: tenantId } });

      // The old token pointed to the deleted organization: give the user a
      // token for their next organization, if any is left.
      const next = await tx.membership.findFirst({
        where: { userId },
        orderBy: MEMBERSHIP_ORDER_BY,
      });
      if (!next) return { access_token: null };

      return this.auth.issueToken(userId, next);
    });
  }

  async setPinned(
    userId: string,
    tenantId: string,
    dto: SetTenantPinnedDto,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Serializes pin changes of the same user: only one organization stays pinned.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      await this.lockTenant(tx, tenantId);

      const membership = await tx.membership.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
        select: {
          id: true,
          role: true,
          tenant: { select: { id: true, name: true, slug: true } },
        },
      });
      if (!membership) throw new NotFoundException(t('tenant.NOT_FOUND'));

      await tx.membership.updateMany({
        where: { userId, pinned: true },
        data: { pinned: false },
      });
      await tx.membership.update({
        where: { id: membership.id },
        data: { pinned: dto.pinned },
      });

      return {
        ...membership.tenant,
        role: membership.role,
        pinned: dto.pinned,
      };
    });
  }

  async listMembers(tenantId: string) {
    const members = await this.prisma.membership.findMany({
      where: { tenantId },
      orderBy: { createdAt: 'asc' },
      include: { user: { select: { id: true, email: true, name: true } } },
    });
    return members.map((m) => toMember(m));
  }

  async addMember(tenantId: string, dto: AddMemberDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email },
    });
    if (!user) throw new NotFoundException(t('tenant.USER_NOT_FOUND'));

    const existing = await this.prisma.membership.findUnique({
      where: { userId_tenantId: { userId: user.id, tenantId } },
    });
    if (existing) throw new ConflictException(t('tenant.ALREADY_MEMBER'));

    const membership = await this.prisma.membership.create({
      data: { userId: user.id, tenantId, role: dto.role ?? Role.MEMBER },
    });
    return {
      userId: user.id,
      email: user.email,
      name: user.name,
      role: membership.role,
    };
  }

  async removeMember(tenantId: string, userId: string, actorId: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockTenant(tx, tenantId);

      const target = await tx.membership.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
      });
      if (!target) throw new NotFoundException(t('tenant.MEMBER_NOT_FOUND'));

      if (target.role === Role.ADMIN) {
        const admins = await tx.membership.count({
          where: { tenantId, role: Role.ADMIN },
        });
        if (admins <= 1) throw new ConflictException(t('tenant.LAST_ADMIN'));
      }

      const assigned = await tx.issue.findMany({
        where: { tenantId, assigneeId: userId },
        select: { id: true },
      });
      if (assigned.length > 0) {
        await tx.issueEvent.createMany({
          data: assigned.map(({ id }) => ({
            tenantId,
            issueId: id,
            actorId,
            type: 'ASSIGNEE_CHANGED' as const,
            oldValue: userId,
            newValue: null,
          })),
        });
        await tx.issue.updateMany({
          where: { tenantId, assigneeId: userId },
          data: { assigneeId: null },
        });
      }
      await tx.projectMember.deleteMany({ where: { tenantId, userId } });
      await tx.membership.delete({ where: { id: target.id } });
    });
  }

  async changeRole(tenantId: string, userId: string, dto: ChangeRoleDto) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockTenant(tx, tenantId);

      const target = await tx.membership.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
        include: memberInclude,
      });
      if (!target) throw new NotFoundException(t('tenant.MEMBER_NOT_FOUND'));

      if (target.role === dto.role) return toMember(target); // no change

      if (target.role === Role.ADMIN) {
        const admins = await tx.membership.count({
          where: { tenantId, role: Role.ADMIN },
        });
        if (admins <= 1) throw new ConflictException(t('tenant.LAST_ADMIN'));
      }

      // An administrator sees every project; assigned projects are only for members.
      if (dto.role === Role.ADMIN) {
        await tx.projectMember.deleteMany({ where: { tenantId, userId } });
      }

      const updated = await tx.membership.update({
        where: { id: target.id },
        data: { role: dto.role },
        include: memberInclude,
      });
      return toMember(updated);
    });
  }

  async getMemberProjects(
    tenantId: string,
    userId: string,
  ): Promise<MemberProjectsResponseDto> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_tenantId: { userId, tenantId } },
      select: { role: true },
    });
    if (!membership) throw new NotFoundException(t('tenant.MEMBER_NOT_FOUND'));

    // Administrators always have access to every project of the organization.
    if (membership.role === Role.ADMIN) {
      const projects = await this.prisma.project.findMany({
        where: { tenantId },
        select: { id: true },
      });
      return { projectIds: projects.map(({ id }) => id) };
    }

    const rows = await this.prisma.projectMember.findMany({
      where: { tenantId, userId },
      orderBy: { createdAt: 'asc' },
      select: { projectId: true },
    });
    return { projectIds: rows.map(({ projectId }) => projectId) };
  }

  async setMemberProjects(
    tenantId: string,
    userId: string,
    dto: UpdateMemberProjectsDto,
  ): Promise<MemberProjectsResponseDto> {
    const projectIds = [...new Set(dto.projectIds)];

    return this.prisma.$transaction(async (tx) => {
      await this.lockTenant(tx, tenantId);

      const target = await tx.membership.findUnique({
        where: { userId_tenantId: { userId, tenantId } },
        select: { role: true },
      });
      if (!target) throw new NotFoundException(t('tenant.MEMBER_NOT_FOUND'));
      if (target.role === Role.ADMIN) {
        throw new BadRequestException(t('project.ADMIN_ALWAYS_HAS_ACCESS'));
      }

      const projects = await tx.project.findMany({
        where: { tenantId, id: { in: projectIds } },
        select: { id: true },
      });
      if (projects.length !== projectIds.length) {
        throw new NotFoundException(t('project.NOT_FOUND'));
      }

      await tx.projectMember.deleteMany({ where: { tenantId, userId } });
      if (projectIds.length > 0) {
        await tx.projectMember.createMany({
          data: projectIds.map((projectId) => ({
            tenantId,
            projectId,
            userId,
          })),
        });
      }

      return { projectIds };
    });
  }

  /** Serializes member changes in an organization:
   * it prevents leaving it without administrators under concurrency */
  private lockTenant(tx: Prisma.TransactionClient, tenantId: string) {
    return tx.$queryRaw`SELECT id FROM "Tenant" WHERE id = ${tenantId} FOR UPDATE`;
  }
}
