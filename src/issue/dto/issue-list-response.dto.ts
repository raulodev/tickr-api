import { ApiProperty } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../common/dto/pagination-meta.dto.js';
import { IssueListItemDto } from './issue-list-item.dto.js';

export class IssueListResponseDto {
  @ApiProperty({ type: [IssueListItemDto] })
  data!: IssueListItemDto[];

  @ApiProperty({ type: PaginationMetaDto })
  meta!: PaginationMetaDto;
}
