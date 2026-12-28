import { ApiProperty } from '@nestjs/swagger';

export class ProjectReadmeResponseDto {
  @ApiProperty({ type: String, nullable: true })
  readme!: string | null;
}
