import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min, MinLength } from 'class-validator';
import { i18nValidationMessage } from 'nestjs-i18n';

export class CreateMcpTokenDto {
  @ApiProperty()
  @IsString({ message: i18nValidationMessage('validation.MCP_TOKEN_LABEL_REQUIRED') })
  @MinLength(1, { message: i18nValidationMessage('validation.MCP_TOKEN_LABEL_REQUIRED') })
  label!: string;

  @ApiProperty({ required: false })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: i18nValidationMessage('validation.MCP_TOKEN_EXPIRY_INVALID') })
  @Min(1, { message: i18nValidationMessage('validation.MCP_TOKEN_EXPIRY_INVALID') })
  @Max(3650, { message: i18nValidationMessage('validation.MCP_TOKEN_EXPIRY_INVALID') })
  expiresInDays?: number;
}
