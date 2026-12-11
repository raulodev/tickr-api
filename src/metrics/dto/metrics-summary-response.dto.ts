import { ApiProperty } from '@nestjs/swagger';

export class MetricsWindowDto {
  @ApiProperty()
  days!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  from!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  to!: Date;

  @ApiProperty()
  stalledDays!: number;
}

export class MetricsScopeDto {
  @ApiProperty({ type: String, nullable: true })
  projectId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  assigneeId!: string | null;
}

export class MetricsIssuesDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  open!: number;

  @ApiProperty()
  inProgress!: number;

  @ApiProperty()
  toVerify!: number;

  @ApiProperty()
  closed!: number;

  @ApiProperty({ type: Number, nullable: true })
  completionRate!: number | null;
}

export class MetricsFlowDto {
  @ApiProperty()
  created!: number;

  @ApiProperty()
  closed!: number;

  @ApiProperty()
  net!: number;
}

export class MetricsProjectWorkloadDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  key!: string;

  @ApiProperty()
  open!: number;

  @ApiProperty()
  inProgress!: number;

  @ApiProperty()
  toVerify!: number;

  @ApiProperty()
  closed!: number;

  @ApiProperty()
  total!: number;
}

export class MetricsAssigneeWorkloadDto {
  @ApiProperty()
  assigneeId!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty()
  email!: string;

  @ApiProperty()
  open!: number;

  @ApiProperty()
  inProgress!: number;

  @ApiProperty()
  toVerify!: number;
}

export class MetricsWorkloadDto {
  @ApiProperty({ type: () => [MetricsProjectWorkloadDto] })
  byProject!: MetricsProjectWorkloadDto[];

  @ApiProperty({ type: () => [MetricsAssigneeWorkloadDto], nullable: true })
  byAssignee!: MetricsAssigneeWorkloadDto[] | null;
}

export class MetricsTimingDto {
  @ApiProperty({ type: Number, nullable: true })
  avgResolutionHours!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  avgTimeInProgressHours!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  avgBacklogAgeDays!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  oldestOpenAgeDays!: number | null;
}

export class MetricsRiskDto {
  @ApiProperty()
  urgentOpen!: number;

  @ApiProperty({ type: Number, nullable: true })
  urgentOpenRate!: number | null;

  @ApiProperty()
  unassignedOpen!: number;

  @ApiProperty()
  stalledOpen!: number;
}

export class MetricsActivityDto {
  @ApiProperty()
  activeMembers!: number;

  @ApiProperty()
  comments!: number;

  @ApiProperty({ type: Number, nullable: true })
  commentsPerIssue!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  avgFirstResponseHours!: number | null;
}

export class MetricsSummaryResponseDto {
  @ApiProperty({ type: String, format: 'date-time' })
  generatedAt!: Date;

  @ApiProperty({ type: () => MetricsWindowDto })
  window!: MetricsWindowDto;

  @ApiProperty({ type: () => MetricsScopeDto })
  scope!: MetricsScopeDto;

  @ApiProperty({ type: () => MetricsIssuesDto })
  issues!: MetricsIssuesDto;

  @ApiProperty({ type: () => MetricsFlowDto })
  flow!: MetricsFlowDto;

  @ApiProperty({ type: () => MetricsWorkloadDto })
  workload!: MetricsWorkloadDto;

  @ApiProperty({ type: () => MetricsTimingDto })
  timing!: MetricsTimingDto;

  @ApiProperty({ type: () => MetricsRiskDto })
  risk!: MetricsRiskDto;

  @ApiProperty({ type: () => MetricsActivityDto })
  activity!: MetricsActivityDto;
}
