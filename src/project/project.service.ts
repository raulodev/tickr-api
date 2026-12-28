import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { type AuthUser } from '../auth/auth-user.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  InjectTenantDb,
  type ScopedPrismaClient,
} from '../prisma/tenant-db.provider.js';
import { ProjectAccessService } from './project-access.service.js';
import { t } from '../i18n/t.js';
import { CreateProjectDto } from './dto/create-project.dto.js';
import { ListProjectsQueryDto } from './dto/list-projects-query.dto.js';
import { UpdateProjectDto } from './dto/update-project.dto.js';
import { UpdateProjectReadmeDto } from './dto/update-project-readme.dto.js';

@Injectable()
export class ProjectService {
  constructor(
    @InjectTenantDb() private db: ScopedPrismaClient,
    private access: ProjectAccessService,
  ) {}

  async list(
    user: AuthUser,
    { page, limit, includeArchived }: ListProjectsQueryDto,
  ) {
    const allowed = await this.access.accessibleProjectIds(user);
    const where: Prisma.ProjectWhereInput = {
      ...(allowed === null ? {} : { id: { in: allowed } }),
      // Archived projects stay hidden unless the caller asks for them.
      ...(includeArchived ? {} : { archivedAt: null }),
    };
    const [data, total] = await Promise.all([
      this.db.project.findMany({
        where,
        // The readme can hold base64 images: do not send it in the list.
        omit: { readme: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.db.project.count({ where }),
    ]);
    return { data, meta: { total, page, limit } };
  }

  async findOne(user: AuthUser, id: string) {
    // An id from another tenant is not found either: the extension filters by the active tenant
    const project = await this.db.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundException(t('project.NOT_FOUND'));
    await this.access.assertProjectAccess(user, id);
    return project;
  }

  async create(tenantId: string, dto: CreateProjectDto) {
    try {
      return await this.db.project.create({
        data: { name: dto.name, key: dto.key, tenantId },
      });
    } catch (e) {
      // The unique constraint (tenantId, key) is the real guarantee, even with concurrent requests
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(t('project.KEY_ALREADY_EXISTS'));
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdateProjectDto) {
    await this.getOrFail(id);
    return this.db.project.update({ where: { id }, data: { name: dto.name } });
  }

  async remove(id: string) {
    await this.getOrFail(id);
    await this.db.project.delete({ where: { id } });
  }

  async archive(id: string) {
    await this.getOrFail(id);
    return this.db.project.update({
      where: { id },
      data: { archivedAt: new Date() },
      omit: { readme: true },
    });
  }

  async unarchive(id: string) {
    await this.getOrFail(id);
    return this.db.project.update({
      where: { id },
      data: { archivedAt: null },
      omit: { readme: true },
    });
  }

  async findReadme(user: AuthUser, id: string) {
    const project = await this.getAccessibleOrFail(user, id);
    return { readme: project.readme ?? null };
  }

  async updateReadme(user: AuthUser, id: string, dto: UpdateProjectReadmeDto) {
    await this.getAccessibleOrFail(user, id);
    const project = await this.db.project.update({
      where: { id },
      data: { readme: dto.readme },
      select: { readme: true },
    });
    return { readme: project.readme ?? null };
  }

  async removeReadme(user: AuthUser, id: string) {
    await this.getAccessibleOrFail(user, id);
    await this.db.project.update({
      where: { id },
      data: { readme: null },
      select: { id: true },
    });
  }

  private async getAccessibleOrFail(user: AuthUser, id: string) {
    const project = await this.getOrFail(id);
    await this.access.assertProjectAccess(user, id);
    return project;
  }

  private async getOrFail(id: string) {
    const project = await this.db.project.findUnique({ where: { id } });
    if (!project) throw new NotFoundException(t('project.NOT_FOUND'));
    return project;
  }
}
