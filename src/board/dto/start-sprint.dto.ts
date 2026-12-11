import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class StartSprintDto {
  @ApiProperty({ minimum: 1, maximum: 4, description: 'Duración en semanas' })
  @IsInt({ message: i18nValidationMessage('validation.BOARD_WEEKS_INVALID') })
  @Min(1, { message: i18nValidationMessage('validation.BOARD_WEEKS_INVALID') })
  @Max(4, { message: i18nValidationMessage('validation.BOARD_WEEKS_INVALID') })
  durationWeeks: number;

  @ApiProperty({ required: false, default: true })
  @IsOptional()
  @IsBoolean({
    message: i18nValidationMessage('validation.BOARD_CARRY_OVER_INVALID'),
  })
  carryOver?: boolean;
}
