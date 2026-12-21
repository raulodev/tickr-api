import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { I18nValidationExceptionFilter, I18nValidationPipe } from 'nestjs-i18n';

export function setupApp(app: NestExpressApplication) {
  const config = app.get(ConfigService);

  // Descriptions with base64 images exceed the 100 KB Express limit.
  app.useBodyParser('json', { limit: '10mb' });

  app.use(
    helmet({
      // Swagger UI needs inline scripts and styles; the rest of the API returns JSON
      contentSecurityPolicy: {
        directives: {
          scriptSrc: [`'self'`, `'unsafe-inline'`],
          styleSrc: [`'self'`, `'unsafe-inline'`],
          imgSrc: [`'self'`, 'data:', 'validator.swagger.io'],
        },
      },
    }),
  );

  // Without CORS_ORIGINS no CORS headers are sent and browsers block external origins
  const origins = (config.get<string>('CORS_ORIGINS') ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (origins.length > 0) {
    app.enableCors({
      origin: origins, // exact list, never '*'
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Accept-Language'],
      exposedHeaders: ['Retry-After'], // so the client can read when to retry after a 429
      maxAge: 600,
    });
  }
  app.enableShutdownHooks();
  app.useGlobalPipes(
    new I18nValidationPipe({ whitelist: true, transform: true }),
  );
  app.useGlobalFilters(new I18nValidationExceptionFilter());
}
