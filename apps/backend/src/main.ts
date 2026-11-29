import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/http-exception.filter';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);

  // 内部服务接口不带 /api 前缀，Agent 用 BACKEND_SERVICE_URL 直接拼接。
  app.setGlobalPrefix('api', { exclude: [
    { path: 'internal/knowledge/retrieval', method: RequestMethod.POST },
    { path: 'internal/knowledge/workflow-retrieval', method: RequestMethod.POST },
  ] });
  app.enableCors({ origin: config.getOrThrow<string>('WEB_ORIGIN'), credentials: true });
  app.use(cookieParser());
  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  app.useGlobalFilters(new HttpExceptionFilter());

  await app.listen(config.getOrThrow<number>('PORT'));
}

void bootstrap();
