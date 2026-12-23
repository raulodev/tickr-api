import { ApiProperty } from '@nestjs/swagger';

export class DeleteTenantResponseDto {
  /** Token for the user's next organization, or null when none is left. */
  @ApiProperty({ type: String, nullable: true })
  access_token!: string | null;
}
