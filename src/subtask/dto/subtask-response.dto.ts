import { ApiProperty } from '@nestjs/swagger';

export class SubtaskResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  issueId!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty()
  completed!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}
