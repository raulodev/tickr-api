import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { McpModule } from '@nestjs/mcp';
import { CommentModule } from '../comment/comment.module.js';
import { IssueModule } from '../issue/issue.module.js';
import { MetricsModule } from '../metrics/metrics.module.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { ProjectModule } from '../project/project.module.js';
import { SubtaskModule } from '../subtask/subtask.module.js';
import { TenantModule } from '../tenant/tenant.module.js';
import { CommentsMcpTools } from './comments.mcp-tools.js';
import { IssuesMcpTools } from './issues.mcp-tools.js';
import { MembersMcpTools } from './members.mcp-tools.js';
import { MetricsMcpTools } from './metrics.mcp-tools.js';
import { ProjectsMcpTools } from './projects.mcp-tools.js';
import { SubtasksMcpTools } from './subtasks.mcp-tools.js';
import { TickrTokenVerifier } from './tickr-token.verifier.js';

const DEFAULT_PORT = '3000';

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

@Module({
  imports: [
    CommentModule,
    IssueModule,
    MetricsModule,
    ProjectModule,
    SubtaskModule,
    TenantModule,
    McpModule.forRootAsync({
      inject: [ConfigService, JwtService, PrismaService],
      useFactory: (
        config: ConfigService,
        jwt: JwtService,
        prisma: PrismaService,
      ) => {
        const resource =
          config.get<string>('MCP_RESOURCE')?.trim() ||
          `http://localhost:${config.get<string>('PORT') ?? DEFAULT_PORT}/mcp`;
        const configured = list(config.get<string>('MCP_AUTHORIZATION_SERVERS'));
        const authorizationServers =
          configured.length > 0 ? configured : [new URL(resource).origin];

        return {
          name: 'tickr',
          version: '1.0.0',
          instructions:
            'Use the Tickr tools to read the organization data of the access token. ' +
            'Call list-projects to find a project id, list-members to find a user id, ' +
            'list-open-issues or search-issues to find issues, get-issue to read one issue, ' +
            'get-issue-history, list-comments and list-subtasks to read its history, comments ' +
            'and subtasks, and get-metrics to read a metrics summary.',
          auth: {
            verifier: new TickrTokenVerifier(jwt, prisma, resource),
            resource,
            authorizationServers,
          },
        };
      },
    }),
  ],
  providers: [
    CommentsMcpTools,
    IssuesMcpTools,
    MembersMcpTools,
    MetricsMcpTools,
    ProjectsMcpTools,
    SubtasksMcpTools,
  ],
})
export class McpServerModule {}
