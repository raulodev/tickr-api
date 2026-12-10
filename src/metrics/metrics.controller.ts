import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiOkResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { type AuthUser, CurrentUser } from '../auth/auth-user.js';
import { ApiErrorResponseDto } from '../common/dto/api-error-response.dto.js';
import { MetricsService } from './metrics.service.js';
import { MetricsSummaryQueryDto } from './dto/metrics-summary-query.dto.js';
import { MetricsSummaryResponseDto } from './dto/metrics-summary-response.dto.js';

@ApiTags('metrics')
@ApiBearerAuth()
@Controller('api/metrics')
@UseGuards(AuthGuard, RolesGuard)
export class MetricsController {
  constructor(private metrics: MetricsService) {}

  @Get('summary')
  @ApiOkResponse({ type: MetricsSummaryResponseDto })
  @ApiBadRequestResponse({ type: ApiErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  summary(
    @CurrentUser() user: AuthUser,
    @Query() query: MetricsSummaryQueryDto,
  ) {
    return this.metrics.summary(user, query);
  }
}
