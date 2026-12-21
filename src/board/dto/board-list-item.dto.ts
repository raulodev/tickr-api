import { ApiProperty } from '@nestjs/swagger';
import { BoardProjectDto, BoardSprintDto } from './board-response.dto.js';

// Summary of one board for the board list: one per project.
export class BoardListItemDto {
  @ApiProperty() id!: string;
  @ApiProperty({ type: BoardProjectDto }) project!: BoardProjectDto;

  @ApiProperty({ type: BoardSprintDto, nullable: true })
  sprint!: BoardSprintDto | null;

  @ApiProperty({ description: 'Cards in the selected sprint' })
  totalCards!: number;
}
