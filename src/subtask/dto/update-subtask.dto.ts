import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class UpdateSubtaskDto {
  @ApiProperty({ required: false })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({
    message: i18nValidationMessage('validation.SUBTASK_CONTENT_REQUIRED'),
  })
  @MinLength(1, {
    message: i18nValidationMessage('validation.SUBTASK_CONTENT_REQUIRED'),
  })
  @MaxLength(500, {
    message: i18nValidationMessage('validation.SUBTASK_CONTENT_MAX_LENGTH'),
  })
  content?: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean({
    message: i18nValidationMessage('validation.SUBTASK_COMPLETED_INVALID'),
  })
  completed?: boolean;
}
