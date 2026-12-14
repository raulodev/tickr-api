import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ClsService } from 'nestjs-cls';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/prisma/prisma.service.js';
import {
  ScopedPrismaClient,
  TENANT_DB,
} from '../../src/prisma/tenant-db.provider.js';

describe('Tenant isolation (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let db: ScopedPrismaClient;
  let cls: ClsService;

  let tenantA: string;
  let tenantB: string;
  let projectA: string;
  let projectB: string;

  // `return await` matters: Prisma queries are lazy and must run
  // inside the context, not when someone awaits them later.
  const asTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
    cls.runWith({ tenantId }, async () => await fn());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
    db = app.get<ScopedPrismaClient>(TENANT_DB);
    cls = app.get(ClsService);
  });

  beforeEach(async () => {
    await prisma.project.deleteMany();
    await prisma.membership.deleteMany();
    await prisma.user.deleteMany();
    await prisma.tenant.deleteMany();

    const a = await prisma.tenant.create({
      data: { name: 'A', slug: 'a-test' },
    });
    const b = await prisma.tenant.create({
      data: { name: 'B', slug: 'b-test' },
    });
    tenantA = a.id;
    tenantB = b.id;
    projectA = (
      await prisma.project.create({
        data: { tenantId: a.id, name: 'Proyecto A', key: 'PA' },
      })
    ).id;
    projectB = (
      await prisma.project.create({
        data: { tenantId: b.id, name: 'Proyecto B', key: 'PB' },
      })
    ).id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('lists only the projects of the active tenant', async () => {
    const projects = await asTenant(tenantA, () => db.project.findMany());
    expect(projects.map((p) => p.id)).toEqual([projectA]);
    expect(await asTenant(tenantA, () => db.project.count())).toBe(1);
  });

  it('does not find a project of another tenant by id', async () => {
    expect(
      await asTenant(tenantA, () =>
        db.project.findUnique({ where: { id: projectB } }),
      ),
    ).toBeNull();
    expect(
      await asTenant(tenantA, () =>
        db.project.findFirst({ where: { id: projectB } }),
      ),
    ).toBeNull();
  });

  it('cannot modify or delete projects of another tenant', async () => {
    await expect(
      asTenant(tenantA, () =>
        db.project.update({ where: { id: projectB }, data: { name: 'hack' } }),
      ),
    ).rejects.toThrow();
    await expect(
      asTenant(tenantA, () => db.project.delete({ where: { id: projectB } })),
    ).rejects.toThrow();

    const { count } = await asTenant(tenantA, () =>
      db.project.updateMany({
        where: { id: projectB },
        data: { name: 'hack' },
      }),
    );
    expect(count).toBe(0);

    const intact = await prisma.project.findUniqueOrThrow({
      where: { id: projectB },
    });
    expect(intact.name).toBe('Proyecto B');
  });

  it('does not allow filtering by a foreign tenantId', async () => {
    const result = await asTenant(tenantA, () =>
      db.project.findMany({ where: { tenantId: tenantB } }),
    );
    expect(result.map((p) => p.id)).toEqual([projectA]); // the context tenant wins
  });

  it('rejects creating a project for another tenant', async () => {
    await expect(
      asTenant(tenantA, () =>
        db.project.create({ data: { tenantId: tenantB, name: 'X', key: 'X' } }),
      ),
    ).rejects.toThrow(/Tenant mismatch/);
  });

  it('does not allow moving a project to another tenant with update', async () => {
    await asTenant(tenantA, () =>
      db.project.update({
        where: { id: projectA },
        data: { tenantId: tenantB },
      }),
    );
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectA },
    });
    expect(project.tenantId).toBe(tenantA);
  });

  it('fails without a tenant context instead of returning everything', async () => {
    await expect(db.project.findMany()).rejects.toThrow();
  });
});
