import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class SetTenantPinnedDto {
  @ApiProperty()
  @IsBoolean({
    message: i18nValidationMessage('validation.PINNED_INVALID'),
  })
  pinned: boolean;
}
