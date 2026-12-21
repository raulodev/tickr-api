import { Injectable, NotFoundException } from '@nestjs/common';
import { type AuthUser } from '../auth/auth-user.js';
import { Prisma } from '../generated/prisma/client.js';
import { t } from '../i18n/t.js';
import {
  InjectTenantDb,
  type ScopedPrismaClient,
} from '../prisma/tenant-db.provider.js';
import { CreateSubtaskDto } from './dto/create-subtask.dto.js';
import { UpdateSubtaskDto } from './dto/update-subtask.dto.js';

@Injectable()
export class SubtaskService {
  constructor(@InjectTenantDb() private db: ScopedPrismaClient) {}

  async list(issueId: string) {
    await this.assertIssue(issueId);
    return this.db.subtask.findMany({
      where: { issueId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  async create(user: AuthUser, issueId: string, dto: CreateSubtaskDto) {
    await this.assertIssue(issueId);
    try {
      return await this.db.subtask.create({
        data: {
          tenantId: user.tenantId,
          issueId,
          content: dto.content,
        },
      });
    } catch (e) {
      // P2003: the issue disappeared between the check and the write (the composite key detects it)
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2003'
      ) {
        throw new NotFoundException(t('issue.NOT_FOUND'));
      }
      throw e;
    }
  }

  async update(id: string, dto: UpdateSubtaskDto) {
    await this.getOrFail(id);
    return this.db.subtask.update({
      where: { id },
      data: {
        ...(dto.content !== undefined ? { content: dto.content } : {}),
        ...(dto.completed !== undefined ? { completed: dto.completed } : {}),
      },
    });
  }

  async remove(id: string) {
    await this.getOrFail(id);
    await this.db.subtask.delete({ where: { id } });
  }

  private async getOrFail(id: string) {
    const subtask = await this.db.subtask.findUnique({ where: { id } });
    if (!subtask) throw new NotFoundException(t('subtask.NOT_FOUND'));
    return subtask;
  }

  private async assertIssue(issueId: string) {
    const issue = await this.db.issue.findUnique({
      where: { id: issueId },
      select: { id: true },
    });
    if (!issue) throw new NotFoundException(t('issue.NOT_FOUND'));
  }
}
