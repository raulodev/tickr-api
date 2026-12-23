import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../src/auth/auth.service.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import { Role } from '../../src/generated/prisma/client.js';
import { AddMemberDto } from '../../src/tenant/dto/add-member.dto.js';
import { CreateTenantDto } from '../../src/tenant/dto/create-tenant.dto.js';
import { TenantService } from '../../src/tenant/tenant.service.js';

describe('TenantService', () => {
  let service: TenantService;

  const prisma = {
    $transaction: vi.fn(),
    membership: {
      create: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      count: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    issue: { updateMany: vi.fn(), findMany: vi.fn() },
    issueEvent: { createMany: vi.fn() },
    user: { findUnique: vi.fn() },
    tenant: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    project: { findMany: vi.fn(), deleteMany: vi.fn() },
    projectMember: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
  };
  const auth = { issueToken: vi.fn() };

  beforeEach(async () => {
    vi.resetAllMocks();
    const tx = { ...prisma, $queryRaw: vi.fn() };
    prisma.$transaction.mockImplementation((callback) => callback(tx));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TenantService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuthService, useValue: auth },
      ],
    }).compile();

    service = module.get<TenantService>(TenantService);
  });

  describe('create', () => {
    it('creates an admin membership, returns the organization and issues a token', async () => {
      const dto: CreateTenantDto = { name: 'Mi Empresa' };
      const membership = {
        tenantId: 'tenant-1',
        role: Role.ADMIN,
        tenant: {
          id: 'tenant-1',
          name: 'Mi Empresa',
          slug: 'mi-empresa-a1b2c3',
        },
      };
      const token = { access_token: 'signed-token' };
      prisma.membership.create.mockResolvedValue(membership);
      auth.issueToken.mockResolvedValue(token);

      const result = await service.create('user-1', dto);

      expect(prisma.membership.create).toHaveBeenCalledWith({
        data: {
          role: Role.ADMIN,
          user: { connect: { id: 'user-1' } },
          tenant: {
            create: {
              name: 'Mi Empresa',
              slug: expect.stringMatching(/^mi-empresa-[a-f0-9]{6}$/),
            },
          },
        },
        include: { tenant: { select: { id: true, name: true, slug: true } } },
      });
      expect(auth.issueToken).toHaveBeenCalledWith('user-1', membership);
      expect(result).toEqual({
        organization: {
          id: 'tenant-1',
          name: 'Mi Empresa',
          slug: 'mi-empresa-a1b2c3',
          role: Role.ADMIN,
          pinned: false,
        },
        ...token,
      });
    });
  });

  describe('listMembers', () => {
    it('returns member details in membership creation order', async () => {
      prisma.membership.findMany.mockResolvedValue([
        {
          user: { id: 'user-1', email: 'admin@test.com', name: 'Admin' },
          role: Role.ADMIN,
        },
        {
          user: { id: 'user-2', email: 'member@test.com', name: null },
          role: Role.MEMBER,
        },
      ]);

      const result = await service.listMembers('tenant-1');

      expect(prisma.membership.findMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1' },
        orderBy: { createdAt: 'asc' },
        include: { user: { select: { id: true, email: true, name: true } } },
      });
      expect(result).toEqual([
        {
          userId: 'user-1',
          email: 'admin@test.com',
          name: 'Admin',
          role: Role.ADMIN,
        },
        {
          userId: 'user-2',
          email: 'member@test.com',
          name: null,
          role: Role.MEMBER,
        },
      ]);
    });
  });

  describe('list', () => {
    it('returns the user organizations with the pinned one first', async () => {
      prisma.membership.findMany.mockResolvedValue([
        {
          role: Role.MEMBER,
          pinned: true,
          tenant: { id: 'tenant-2', name: 'Second', slug: 'second' },
        },
        {
          role: Role.ADMIN,
          pinned: false,
          tenant: { id: 'tenant-1', name: 'First', slug: 'first' },
        },
      ]);

      await expect(service.list('user-1')).resolves.toEqual([
        {
          id: 'tenant-2',
          name: 'Second',
          slug: 'second',
          role: Role.MEMBER,
          pinned: true,
        },
        {
          id: 'tenant-1',
          name: 'First',
          slug: 'first',
          role: Role.ADMIN,
          pinned: false,
        },
      ]);
      expect(prisma.membership.findMany).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        orderBy: [{ pinned: 'desc' }, { createdAt: 'asc' }],
        include: { tenant: { select: { id: true, name: true, slug: true } } },
      });
    });
  });

  describe('rename', () => {
    it('renames the organization and regenerates its slug', async () => {
      prisma.membership.findUnique.mockResolvedValue({
        role: Role.ADMIN,
        pinned: true,
      });
      prisma.tenant.update.mockResolvedValue({
        id: 'tenant-1',
        name: 'Renamed',
        slug: 'renamed-a1b2c3',
      });

      await expect(
        service.rename('tenant-1', 'user-1', { name: 'Renamed' }),
      ).resolves.toEqual({
        id: 'tenant-1',
        name: 'Renamed',
        slug: 'renamed-a1b2c3',
        role: Role.ADMIN,
        pinned: true,
      });
      expect(prisma.tenant.update).toHaveBeenCalledWith({
        where: { id: 'tenant-1' },
        data: {
          name: 'Renamed',
          slug: expect.stringMatching(/^renamed-[a-f0-9]{6}$/),
        },
        select: { id: true, name: true, slug: true },
      });
    });

    it('throws NotFoundException when the user is not a member', async () => {
      prisma.membership.findUnique.mockResolvedValue(null);

      await expect(
        service.rename('tenant-1', 'user-1', { name: 'Renamed' }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.tenant.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('deletes the organization and issues a token for the next organization', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ id: 'tenant-1' });
      prisma.membership.findFirst.mockResolvedValue({
        tenantId: 'tenant-2',
        role: Role.ADMIN,
      });
      auth.issueToken.mockResolvedValue({ access_token: 'next-token' });

      await expect(
        service.remove('tenant-1', 'user-1'),
      ).resolves.toEqual({ access_token: 'next-token' });
      expect(prisma.tenant.delete).toHaveBeenCalledWith({
        where: { id: 'tenant-1' },
      });
      expect(prisma.membership.findFirst).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        orderBy: [{ pinned: 'desc' }, { createdAt: 'asc' }],
      });
      expect(auth.issueToken).toHaveBeenCalledWith('user-1', {
        tenantId: 'tenant-2',
        role: Role.ADMIN,
      });
    });

    it('returns a null token when the user has no other organization', async () => {
      prisma.tenant.findUnique.mockResolvedValue({ id: 'tenant-1' });
      prisma.membership.findFirst.mockResolvedValue(null);

      await expect(
        service.remove('tenant-1', 'user-1'),
      ).resolves.toEqual({ access_token: null });
      expect(auth.issueToken).not.toHaveBeenCalled();
    });

    it('throws NotFoundException when the organization does not exist', async () => {
      prisma.tenant.findUnique.mockResolvedValue(null);

      await expect(
        service.remove('tenant-1', 'user-1'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.tenant.delete).not.toHaveBeenCalled();
    });
  });

  describe('setPinned', () => {
    it('pins an organization and unpins the rest of the user organizations', async () => {
      prisma.membership.findUnique.mockResolvedValue({
        id: 'membership-1',
        role: Role.ADMIN,
        tenant: { id: 'tenant-1', name: 'Acme', slug: 'acme' },
      });

      await expect(
        service.setPinned('user-1', 'tenant-1', { pinned: true }),
      ).resolves.toEqual({
        id: 'tenant-1',
        name: 'Acme',
        slug: 'acme',
        role: Role.ADMIN,
        pinned: true,
      });
      expect(prisma.membership.updateMany).toHaveBeenCalledWith({
        where: { userId: 'user-1', pinned: true },
        data: { pinned: false },
      });
      expect(prisma.membership.update).toHaveBeenCalledWith({
        where: { id: 'membership-1' },
        data: { pinned: true },
      });
    });

    it('unpins an organization', async () => {
      prisma.membership.findUnique.mockResolvedValue({
        id: 'membership-1',
        role: Role.MEMBER,
        tenant: { id: 'tenant-1', name: 'Acme', slug: 'acme' },
      });

      await expect(
        service.setPinned('user-1', 'tenant-1', { pinned: false }),
      ).resolves.toMatchObject({ pinned: false });
      expect(prisma.membership.update).toHaveBeenCalledWith({
        where: { id: 'membership-1' },
        data: { pinned: false },
      });
    });

    it('throws NotFoundException when the user is not a member', async () => {
      prisma.membership.findUnique.mockResolvedValue(null);

      await expect(
        service.setPinned('user-1', 'tenant-1', { pinned: true }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.membership.update).not.toHaveBeenCalled();
    });
  });

  describe('member projects', () => {
    it('returns the assigned projects of a member', async () => {
      prisma.membership.findUnique.mockResolvedValue({ role: Role.MEMBER });
      prisma.projectMember.findMany.mockResolvedValue([
        { projectId: 'project-1' },
      ]);

      await expect(
        service.getMemberProjects('tenant-1', 'user-2'),
      ).resolves.toEqual({ projectIds: ['project-1'] });
      expect(prisma.projectMember.findMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', userId: 'user-2' },
        orderBy: { createdAt: 'asc' },
        select: { projectId: true },
      });
    });

    it('an administrator has every project of the organization', async () => {
      prisma.membership.findUnique.mockResolvedValue({ role: Role.ADMIN });
      prisma.project.findMany.mockResolvedValue([
        { id: 'project-1' },
        { id: 'project-2' },
      ]);

      await expect(
        service.getMemberProjects('tenant-1', 'admin-1'),
      ).resolves.toEqual({ projectIds: ['project-1', 'project-2'] });
    });

    it('replaces the assigned projects of a member', async () => {
      prisma.membership.findUnique.mockResolvedValue({ role: Role.MEMBER });
      prisma.project.findMany.mockResolvedValue([
        { id: 'project-1' },
        { id: 'project-2' },
      ]);

      await expect(
        service.setMemberProjects('tenant-1', 'user-2', {
          projectIds: ['project-1', 'project-2', 'project-1'],
        }),
      ).resolves.toEqual({ projectIds: ['project-1', 'project-2'] });
      expect(prisma.projectMember.deleteMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', userId: 'user-2' },
      });
      expect(prisma.projectMember.createMany).toHaveBeenCalledWith({
        data: [
          { tenantId: 'tenant-1', projectId: 'project-1', userId: 'user-2' },
          { tenantId: 'tenant-1', projectId: 'project-2', userId: 'user-2' },
        ],
      });
    });

    it('rejects assigning projects to an administrator', async () => {
      prisma.membership.findUnique.mockResolvedValue({ role: Role.ADMIN });

      await expect(
        service.setMemberProjects('tenant-1', 'admin-1', {
          projectIds: ['project-1'],
        }),
      ).rejects.toThrow('project.ADMIN_ALWAYS_HAS_ACCESS');
      expect(prisma.projectMember.createMany).not.toHaveBeenCalled();
    });

    it('throws NotFoundException for an unknown project', async () => {
      prisma.membership.findUnique.mockResolvedValue({ role: Role.MEMBER });
      prisma.project.findMany.mockResolvedValue([]);

      await expect(
        service.setMemberProjects('tenant-1', 'user-2', {
          projectIds: ['project-1'],
        }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.projectMember.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('addMember', () => {
    const dto: AddMemberDto = { email: 'member@test.com' };
    const user = {
      id: 'user-2',
      email: 'member@test.com',
      name: 'Member',
    };

    it('adds a registered user with the default MEMBER role', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.membership.findUnique.mockResolvedValue(null);
      prisma.membership.create.mockResolvedValue({ role: Role.MEMBER });

      await expect(service.addMember('tenant-1', dto)).resolves.toEqual({
        userId: 'user-2',
        email: 'member@test.com',
        name: 'Member',
        role: Role.MEMBER,
      });
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: 'member@test.com' },
      });
      expect(prisma.membership.findUnique).toHaveBeenCalledWith({
        where: {
          userId_tenantId: { userId: 'user-2', tenantId: 'tenant-1' },
        },
      });
      expect(prisma.membership.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-2',
          tenantId: 'tenant-1',
          role: Role.MEMBER,
        },
      });
    });

    it('adds the user with the requested role', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.membership.findUnique.mockResolvedValue(null);
      prisma.membership.create.mockResolvedValue({ role: Role.ADMIN });

      const result = await service.addMember('tenant-1', {
        email: dto.email,
        role: Role.ADMIN,
      });

      expect(prisma.membership.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-2',
          tenantId: 'tenant-1',
          role: Role.ADMIN,
        },
      });
      expect(result.role).toBe(Role.ADMIN);
    });

    it('throws NotFoundException when the email is not registered', async () => {
      prisma.user.findUnique.mockResolvedValue(null);

      await expect(service.addMember('tenant-1', dto)).rejects.toThrow(
        NotFoundException,
      );
      expect(prisma.membership.findUnique).not.toHaveBeenCalled();
      expect(prisma.membership.create).not.toHaveBeenCalled();
    });

    it('throws ConflictException when the user is already a member', async () => {
      prisma.user.findUnique.mockResolvedValue(user);
      prisma.membership.findUnique.mockResolvedValue({ id: 'membership-1' });

      await expect(service.addMember('tenant-1', dto)).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.membership.create).not.toHaveBeenCalled();
    });
  });

  describe('removeMember', () => {
    it('deletes an existing non-admin membership', async () => {
      prisma.membership.findUnique.mockResolvedValue({
        id: 'membership-1',
        role: Role.MEMBER,
      });
      prisma.issue.findMany.mockResolvedValue([{ id: 'issue-1' }]);

      await expect(
        service.removeMember('tenant-1', 'user-2', 'user-1'),
      ).resolves.toBeUndefined();
      expect(prisma.membership.findUnique).toHaveBeenCalledWith({
        where: {
          userId_tenantId: { userId: 'user-2', tenantId: 'tenant-1' },
        },
      });
      expect(prisma.membership.count).not.toHaveBeenCalled();
      expect(prisma.issueEvent.createMany).toHaveBeenCalledWith({
        data: [
          {
            tenantId: 'tenant-1',
            issueId: 'issue-1',
            actorId: 'user-1',
            type: 'ASSIGNEE_CHANGED',
            oldValue: 'user-2',
            newValue: null,
          },
        ],
      });
      expect(prisma.projectMember.deleteMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', userId: 'user-2' },
      });
      expect(prisma.membership.delete).toHaveBeenCalledWith({
        where: { id: 'membership-1' },
      });
      expect(prisma.issue.updateMany).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', assigneeId: 'user-2' },
        data: { assigneeId: null },
      });
    });

    it('throws NotFoundException when the user is not a member', async () => {
      prisma.membership.findUnique.mockResolvedValue(null);

      await expect(
        service.removeMember('tenant-1', 'user-2', 'actor-1'),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.membership.delete).not.toHaveBeenCalled();
    });

    it('deletes an admin membership when another admin remains', async () => {
      prisma.membership.findUnique.mockResolvedValue({
        id: 'membership-1',
        role: Role.ADMIN,
      });
      prisma.membership.count.mockResolvedValue(2);
      prisma.issue.findMany.mockResolvedValue([]);

      await service.removeMember('tenant-1', 'user-2', 'actor-1');

      expect(prisma.membership.count).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1', role: Role.ADMIN },
      });
      expect(prisma.membership.delete).toHaveBeenCalledWith({
        where: { id: 'membership-1' },
      });
    });

    it('throws ConflictException instead of deleting the last admin', async () => {
      prisma.membership.findUnique.mockResolvedValue({
        id: 'membership-1',
        role: Role.ADMIN,
      });
      prisma.membership.count.mockResolvedValue(1);

      await expect(
        service.removeMember('tenant-1', 'user-2', 'actor-1'),
      ).rejects.toHaveProperty('status', 409);
      expect(prisma.membership.delete).not.toHaveBeenCalled();
    });
  });
});
