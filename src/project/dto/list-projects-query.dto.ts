import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';
import { PaginationQueryDto } from '../../common/pagination-query.dto.js';

export class ListProjectsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Include archived projects in the list',
    default: false,
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean({
    message: i18nValidationMessage('validation.INCLUDE_ARCHIVED_INVALID'),
  })
  includeArchived?: boolean;
}
