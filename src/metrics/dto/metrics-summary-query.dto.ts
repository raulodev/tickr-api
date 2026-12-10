import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class MetricsSummaryQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 365, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nValidationMessage('validation.METRICS_DAYS_INVALID') })
  @Min(1, { message: i18nValidationMessage('validation.METRICS_DAYS_INVALID') })
  @Max(365, {
    message: i18nValidationMessage('validation.METRICS_DAYS_INVALID'),
  })
  days: number = 30;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID(undefined, {
    message: i18nValidationMessage('validation.ID_INVALID'),
  })
  projectId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID(undefined, {
    message: i18nValidationMessage('validation.ID_INVALID'),
  })
  assigneeId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 90, default: 7 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({
    message: i18nValidationMessage('validation.METRICS_STALLED_DAYS_INVALID'),
  })
  @Min(1, {
    message: i18nValidationMessage('validation.METRICS_STALLED_DAYS_INVALID'),
  })
  @Max(90, {
    message: i18nValidationMessage('validation.METRICS_STALLED_DAYS_INVALID'),
  })
  stalledDays: number = 7;
}
