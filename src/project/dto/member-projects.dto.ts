import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsUUID } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class MemberProjectsResponseDto {
  @ApiProperty({ type: [String] })
  projectIds!: string[];
}

export class UpdateMemberProjectsDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID('all', {
    each: true,
    message: i18nValidationMessage('validation.PROJECT_ID_INVALID'),
  })
  projectIds!: string[];
}
