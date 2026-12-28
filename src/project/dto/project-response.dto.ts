import { ApiProperty } from '@nestjs/swagger';

export class ProjectResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  key!: string;

  @ApiProperty({ type: String, nullable: true, required: false })
  readme?: string | null;

  @ApiProperty({ type: Date, nullable: true, required: false })
  archivedAt?: Date | null;

  @ApiProperty()
  createdAt!: Date;

  @ApiProperty()
  issueCounter!: number;
}
