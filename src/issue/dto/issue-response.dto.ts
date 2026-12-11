import { ApiProperty } from '@nestjs/swagger';
import {
  IssueLabel,
  IssuePriority,
  IssueStatus,
} from '../../generated/prisma/client.js';
import { IssueUserDto } from './issue-user.dto.js';

export class IssueResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  projectId!: string;

  @ApiProperty()
  number!: number;

  @ApiProperty()
  key!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ enum: IssueStatus, enumName: 'IssueStatus' })
  status!: IssueStatus;

  @ApiProperty({ enum: IssuePriority, enumName: 'IssuePriority' })
  priority!: IssuePriority;

  @ApiProperty({ enum: IssueLabel, enumName: 'IssueLabel', isArray: true })
  labels!: IssueLabel[];

  @ApiProperty()
  reporterId!: string;

  @ApiProperty({ type: String, nullable: true })
  assigneeId!: string | null;

  @ApiProperty({ type: () => IssueUserDto })
  reporter!: IssueUserDto;

  @ApiProperty({ type: () => IssueUserDto, nullable: true })
  assignee!: IssueUserDto | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}
