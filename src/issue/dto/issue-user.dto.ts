import { ApiProperty } from '@nestjs/swagger';

/** Datos públicos de un usuario relacionado con un issue. */
export class IssueUserDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty()
  email!: string;
}
