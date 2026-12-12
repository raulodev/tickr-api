import { ApiProperty } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class CreateSprintDto {
  @ApiProperty({
    required: false,
    description:
      'Fecha de inicio en formato ISO. Por defecto, el día siguiente al fin del último sprint.',
  })
  @IsOptional()
  @IsDateString(
    {},
    { message: i18nValidationMessage('validation.BOARD_START_DATE_INVALID') },
  )
  startsAt?: string;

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
