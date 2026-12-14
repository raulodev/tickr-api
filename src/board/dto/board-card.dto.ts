import { ApiProperty } from '@nestjs/swagger';
import { IssueListItemDto } from '../../issue/dto/issue-list-item.dto.js';

// A card reuses the issue data; it only adds its order inside the column.
export class BoardCardDto extends IssueListItemDto {
  @ApiProperty({ required: false, description: 'Order inside the column' })
  position?: number;
}
