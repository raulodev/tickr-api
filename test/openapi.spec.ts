import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthController } from '../src/auth/auth.controller.js';
import { AuthGuard } from '../src/auth/auth.guard.js';
import { AuthService } from '../src/auth/auth.service.js';
import { CommentController } from '../src/comment/comment.controller.js';
import { CommentService } from '../src/comment/comment.service.js';
import { HealthController } from '../src/health/health.controller.js';
import { HealthService } from '../src/health/health.service.js';
import { IssueController } from '../src/issue/issue.controller.js';
import { IssueService } from '../src/issue/issue.service.js';
import { MetricsController } from '../src/metrics/metrics.controller.js';
import { MetricsService } from '../src/metrics/metrics.service.js';
import { ProjectController } from '../src/project/project.controller.js';
import { ProjectService } from '../src/project/project.service.js';
import { SubtaskController } from '../src/subtask/subtask.controller.js';
import { SubtaskService } from '../src/subtask/subtask.service.js';
import { RolesGuard } from '../src/auth/roles.guard.js';
import { TenantController } from '../src/tenant/tenant.controller.js';
import { TenantService } from '../src/tenant/tenant.service.js';

describe('OpenAPI', () => {
  let app: INestApplication;
  let document: ReturnType<typeof getOpenApiDocument>;

  beforeAll(async () => {
    const builder = Test.createTestingModule({
      controllers: [
        AuthController,
        CommentController,
        HealthController,
        IssueController,
        MetricsController,
        ProjectController,
        SubtaskController,
        TenantController,
      ],
      providers: [
        { provide: AuthService, useValue: {} },
        { provide: CommentService, useValue: {} },
        { provide: HealthService, useValue: {} },
        { provide: IssueService, useValue: {} },
        { provide: MetricsService, useValue: {} },
        { provide: ProjectService, useValue: {} },
        { provide: SubtaskService, useValue: {} },
        { provide: TenantService, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: () => true });
    const moduleRef = await builder.compile();

    app = moduleRef.createNestApplication();
    await app.init();
    document = getOpenApiDocument(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('documents the auth and health DTO responses with their HTTP codes', () => {
    expect(responseSchema(document, '/api/auth/login', 'post', '200')).toEqual({
      $ref: '#/components/schemas/AuthLoginResponseDto',
    });
    expect(responseSchema(document, '/api/auth/me', 'get', '200')).toEqual({
      $ref: '#/components/schemas/AuthUserResponseDto',
    });
    expect(
      responseSchema(document, '/api/auth/switch-tenant', 'post', '200'),
    ).toEqual({ $ref: '#/components/schemas/AccessTokenResponseDto' });
    expect(
      responseSchema(document, '/api/auth/refresh', 'post', '200'),
    ).toEqual({
      $ref: '#/components/schemas/AuthSessionResponseDto',
    });
    expect(responseSchema(document, '/api/auth/logout', 'post', '204')).toBe(
      undefined,
    );
    expect(responseSchema(document, '/api/health/live', 'get', '200')).toEqual({
      $ref: '#/components/schemas/HealthLiveResponseDto',
    });
    expect(responseSchema(document, '/api/health/ready', 'get', '200')).toEqual(
      {
        $ref: '#/components/schemas/HealthReadinessResponseDto',
      },
    );
    expect(responseSchema(document, '/api/health/ready', 'get', '503')).toEqual(
      {
        $ref: '#/components/schemas/HealthReadinessResponseDto',
      },
    );
    expect(
      document.paths?.['/api/auth/login']?.post?.responses?.['401'],
    ).toBeDefined();
    expect(
      document.paths?.['/api/auth/login']?.post?.responses?.['429'],
    ).toBeDefined();
  });

  it('documents a successful response for each endpoint', () => {
    const endpoints = [
      ['/api/auth/login', 'post', '200'],
      ['/api/auth/me', 'get', '200'],
      ['/api/auth/switch-tenant', 'post', '200'],
      ['/api/auth/refresh', 'post', '200'],
      ['/api/auth/logout', 'post', '204'],
      ['/api/auth/logout-all', 'post', '204'],
      ['/api/health/live', 'get', '200'],
      ['/api/health/ready', 'get', '200'],
      ['/api/issues', 'get', '200'],
      ['/api/issues', 'post', '201'],
      ['/api/issues/{id}', 'get', '200'],
      ['/api/issues/{id}', 'patch', '200'],
      ['/api/issues/{id}', 'delete', '204'],
      ['/api/issues/{id}/history', 'get', '200'],
      ['/api/issues/{issueId}/comments', 'get', '200'],
      ['/api/metrics/summary', 'get', '200'],
      ['/api/issues/{issueId}/comments', 'post', '201'],
      ['/api/comments/{id}', 'patch', '200'],
      ['/api/comments/{id}', 'delete', '204'],
      ['/api/issues/{issueId}/subtasks', 'get', '200'],
      ['/api/issues/{issueId}/subtasks', 'post', '201'],
      ['/api/subtasks/{id}', 'patch', '200'],
      ['/api/subtasks/{id}', 'delete', '204'],
      ['/api/projects', 'get', '200'],
      ['/api/projects', 'post', '201'],
      ['/api/projects/{id}', 'get', '200'],
      ['/api/projects/{id}', 'patch', '200'],
      ['/api/projects/{id}', 'delete', '204'],
      ['/api/tenants', 'post', '201'],
      ['/api/tenants/current', 'patch', '200'],
      ['/api/tenants/current', 'delete', '200'],
      ['/api/tenants/{tenantId}/pinned', 'put', '200'],
      ['/api/tenants/current/members', 'get', '200'],
      ['/api/tenants/current/members', 'post', '201'],
      ['/api/tenants/current/members/{userId}', 'delete', '204'],
      ['/api/tenants/current/members/{userId}', 'patch', '200'],
      ['/api/tenants/current/members/{userId}/projects', 'get', '200'],
      ['/api/tenants/current/members/{userId}/projects', 'put', '200'],
    ] as const;

    for (const [path, method, statusCode] of endpoints) {
      expect(
        document.paths?.[path]?.[method]?.responses[statusCode],
      ).toBeDefined();
    }

    expect(
      document.paths?.['/api/issues/{id}']?.delete?.responses['204']?.content,
    ).toBeUndefined();
    expect(
      document.paths?.['/api/comments/{id}']?.delete?.responses['204']?.content,
    ).toBeUndefined();
    expect(
      document.paths?.['/api/projects/{id}']?.delete?.responses['204']?.content,
    ).toBeUndefined();
    expect(
      document.paths?.['/api/tenants/current/members/{userId}']?.delete
        ?.responses['204']?.content,
    ).toBeUndefined();
  });

  it('documents the issues, comments, projects and tenants DTOs', () => {
    expect(responseSchema(document, '/api/issues', 'get', '200')).toEqual({
      $ref: '#/components/schemas/IssueListResponseDto',
    });
    expect(responseSchema(document, '/api/issues', 'post', '201')).toEqual({
      $ref: '#/components/schemas/IssueResponseDto',
    });
    expect(
      responseSchema(document, '/api/issues/{id}/history', 'get', '200'),
    ).toEqual({ $ref: '#/components/schemas/IssueHistoryResponseDto' });
    expect(
      responseSchema(document, '/api/metrics/summary', 'get', '200'),
    ).toEqual({ $ref: '#/components/schemas/MetricsSummaryResponseDto' });
    expect(
      responseSchema(document, '/api/issues/{issueId}/comments', 'get', '200'),
    ).toEqual({ $ref: '#/components/schemas/CommentListResponseDto' });
    expect(
      responseSchema(document, '/api/issues/{issueId}/comments', 'post', '201'),
    ).toEqual({ $ref: '#/components/schemas/CommentResponseDto' });
    expect(
      responseSchema(document, '/api/issues/{issueId}/subtasks', 'get', '200'),
    ).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/SubtaskResponseDto' },
    });
    expect(
      responseSchema(document, '/api/issues/{issueId}/subtasks', 'post', '201'),
    ).toEqual({ $ref: '#/components/schemas/SubtaskResponseDto' });
    expect(responseSchema(document, '/api/subtasks/{id}', 'patch', '200')).toEqual(
      { $ref: '#/components/schemas/SubtaskResponseDto' },
    );
    expect(responseSchema(document, '/api/projects', 'get', '200')).toEqual({
      $ref: '#/components/schemas/ProjectListResponseDto',
    });
    expect(responseSchema(document, '/api/projects', 'post', '201')).toEqual({
      $ref: '#/components/schemas/ProjectResponseDto',
    });
    expect(responseSchema(document, '/api/tenants', 'post', '201')).toEqual({
      $ref: '#/components/schemas/CreateTenantResponseDto',
    });
    expect(
      responseSchema(document, '/api/tenants/current', 'patch', '200'),
    ).toEqual({ $ref: '#/components/schemas/TenantOrganizationResponseDto' });
    expect(
      responseSchema(document, '/api/tenants/current', 'delete', '200'),
    ).toEqual({ $ref: '#/components/schemas/DeleteTenantResponseDto' });
    expect(
      responseSchema(document, '/api/tenants/{tenantId}/pinned', 'put', '200'),
    ).toEqual({ $ref: '#/components/schemas/TenantOrganizationResponseDto' });
    expect(
      responseSchema(document, '/api/tenants', 'get', '200'),
    ).toMatchObject({
      type: 'array',
      items: { $ref: '#/components/schemas/TenantOrganizationResponseDto' },
    });
    expect(
      responseSchema(document, '/api/tenants/current/members', 'get', '200'),
    ).toMatchObject({
      type: 'array',
      items: { $ref: '#/components/schemas/TenantMemberResponseDto' },
    });
    expect(
      responseSchema(document, '/api/tenants/current/members', 'post', '201'),
    ).toEqual({ $ref: '#/components/schemas/TenantMemberResponseDto' });
    expect(
      responseSchema(
        document,
        '/api/tenants/current/members/{userId}/projects',
        'get',
        '200',
      ),
    ).toEqual({ $ref: '#/components/schemas/MemberProjectsResponseDto' });
    expect(
      responseSchema(
        document,
        '/api/tenants/current/members/{userId}/projects',
        'put',
        '200',
      ),
    ).toEqual({ $ref: '#/components/schemas/MemberProjectsResponseDto' });
  });

  it('includes inherited fields and nested relations in the schemas', () => {
    const schemas = document.components?.schemas;
    const serializedSchemas = JSON.stringify(schemas);

    expect(serializedSchemas).toContain('access_token');
    expect(serializedSchemas).toContain('refresh_token');
    expect(serializedSchemas).toContain('organizations');
    expect(serializedSchemas).toContain('actor');
    expect(serializedSchemas).toContain('author');
    expect(serializedSchemas).toContain('checks');
  });

  it('uses the common error DTO and documents relevant error statuses', () => {
    const responses = document.paths?.['/api/projects']?.post?.responses;

    expect(
      document.components?.schemas?.ApiErrorResponseDto?.properties,
    ).toMatchObject({
      statusCode: { type: 'number' },
      message: {
        oneOf: [
          { type: 'string' },
          { type: 'array', items: { type: 'string' } },
        ],
      },
      error: { type: 'string' },
    });
    expect(responses?.['401']?.content?.['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/ApiErrorResponseDto',
    });
    expect(responses?.['400']).toBeDefined();
    expect(responses?.['403']).toBeDefined();
    expect(responses?.['409']).toBeDefined();
  });
});

function getOpenApiDocument(app: INestApplication) {
  return SwaggerModule.createDocument(app, new DocumentBuilder().build());
}

  function responseSchema(
    document: ReturnType<typeof getOpenApiDocument>,
    path: string,
    method: 'get' | 'post' | 'patch' | 'delete' | 'put',
  statusCode: string,
) {
  return document.paths?.[path]?.[method]?.responses?.[statusCode]?.content?.[
    'application/json'
  ]?.schema;
}
