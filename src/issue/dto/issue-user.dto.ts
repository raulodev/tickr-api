import { ApiProperty } from '@nestjs/swagger';

/** Public data of a user related to an issue. */
export class IssueUserDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty()
  email!: string;
}
