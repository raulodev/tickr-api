import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class UpdateProjectReadmeDto {
  @ApiProperty()
  @IsString({
    message: i18nValidationMessage('validation.PROJECT_README_INVALID'),
  })
  // Images are stored as base64 inside the readme markdown.
  @MaxLength(2_000_000, {
    message: i18nValidationMessage('validation.PROJECT_README_MAX_LENGTH'),
  })
  readme: string;
}
