import { OmitType } from '@nestjs/swagger';
import { IssueResponseDto } from './issue-response.dto.js';

// La lista omite la descripción porque puede contener imágenes en base64.
export class IssueListItemDto extends OmitType(IssueResponseDto, [
  'description',
] as const) {
  // Hereda el resto de campos de IssueResponseDto.
}
