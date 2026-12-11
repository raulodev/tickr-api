import { ApiProperty } from '@nestjs/swagger';
import { IssueListItemDto } from '../../issue/dto/issue-list-item.dto.js';

// Una tarjeta reutiliza los datos del issue; solo agrega su orden en la columna.
export class BoardCardDto extends IssueListItemDto {
  @ApiProperty({ required: false, description: 'Orden dentro de la columna' })
  position?: number;
}
