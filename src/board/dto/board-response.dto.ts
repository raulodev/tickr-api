import { ApiProperty } from '@nestjs/swagger';
import { IssueStatus } from '../../generated/prisma/client.js';
import { BoardCardDto } from './board-card.dto.js';

// It is computed from the dates: it is not stored in the database.
export const SPRINT_STATES = ['PLANNED', 'ACTIVE', 'COMPLETED'] as const;
export type SprintState = (typeof SPRINT_STATES)[number];

export class BoardProjectDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() key!: string;
}

export class BoardSprintDto {
  @ApiProperty() id!: string;
  @ApiProperty() number!: number;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, format: 'date-time' }) startsAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) endsAt!: Date;
  @ApiProperty() durationWeeks!: number;
  @ApiProperty({ enum: SPRINT_STATES, enumName: 'SprintState' })
  state!: SprintState;
}

export class BoardColumnDto {
  @ApiProperty({ enum: IssueStatus, enumName: 'IssueStatus' })
  status!: IssueStatus;

  @ApiProperty() count!: number;

  @ApiProperty({ type: [BoardCardDto] })
  cards!: BoardCardDto[];
}

export class BoardWipDto {
  @ApiProperty({ description: 'Cards in active columns' }) count!: number;
  @ApiProperty() limit!: number;
  @ApiProperty({ description: 'Warning: the limit is close' })
  nearLimit!: boolean;
  @ApiProperty({ description: 'The limit was reached' }) atLimit!: boolean;
}

export class BoardResponseDto {
  @ApiProperty({ type: BoardProjectDto }) project!: BoardProjectDto;
  @ApiProperty() boardId!: string;
  @ApiProperty() wipLimit!: number;

  @ApiProperty({ type: BoardSprintDto, nullable: true })
  sprint!: BoardSprintDto | null;

  @ApiProperty({ type: [BoardSprintDto], description: 'All sprints' })
  sprints!: BoardSprintDto[];

  @ApiProperty({ type: String, nullable: true, description: "Today's sprint" })
  currentSprintId!: string | null;

  @ApiProperty({ type: [BoardColumnDto] }) columns!: BoardColumnDto[];
  @ApiProperty({ type: BoardWipDto }) wip!: BoardWipDto;
  @ApiProperty() totalCards!: number;

  @ApiProperty({ type: [BoardCardDto], description: 'Issues outside the sprint' })
  backlog!: BoardCardDto[];
}
