import { ApiProperty } from '@nestjs/swagger';
import { IsEnum, IsInt, IsUUID, Max, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { IssueStatus } from '../../generated/prisma/client.js';

export class MoveBoardIssueDto {
  @ApiProperty({ description: 'Sprint donde se mueve la tarea' })
  @IsUUID('all', { message: i18nValidationMessage('validation.ID_INVALID') })
  sprintId: string;

  @ApiProperty({ enum: IssueStatus, enumName: 'IssueStatus' })
  @IsEnum(IssueStatus, {
    message: i18nValidationMessage('validation.ISSUE_STATUS_INVALID'),
  })
  status: IssueStatus;

  @ApiProperty({ minimum: 0, maximum: 1000 })
  @IsInt({ message: i18nValidationMessage('validation.POSITION_INVALID') })
  @Min(0, { message: i18nValidationMessage('validation.POSITION_INVALID') })
  @Max(1000, { message: i18nValidationMessage('validation.POSITION_INVALID') })
  position: number;
}
