import { OmitType } from '@nestjs/swagger';
import { IssueResponseDto } from './issue-response.dto.js';

// The list omits the description because it can contain base64 images.
export class IssueListItemDto extends OmitType(IssueResponseDto, [
  'description',
] as const) {
  // It inherits the rest of the fields from IssueResponseDto.
}
