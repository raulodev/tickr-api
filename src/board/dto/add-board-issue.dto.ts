import { ApiProperty } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class AddBoardIssueDto {
  @ApiProperty()
  @IsUUID('all', { message: i18nValidationMessage('validation.ID_INVALID') })
  issueId: string;

  @ApiProperty({ description: 'Sprint que recibe la tarea' })
  @IsUUID('all', { message: i18nValidationMessage('validation.ID_INVALID') })
  sprintId: string;
}
