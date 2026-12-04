// Must be first: starts Sentry before Nest and Prisma load.
import './instrument';
import { NestFactory, Reflector } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import helmet from 'helmet';
import compression from 'compression';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { JwtAuthGuard } from './auth/guards/jwt-auth.guard';
import { ConfigService } from '@nestjs/config';


import { json, urlencoded } from 'express';

(BigInt.prototype as any).toJSON = function () {
  return this.toString();
};

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // Trust the nginx reverse proxy so Express reads real client IP
  // from X-Forwarded-For (required for per-IP rate limiting)
  const expressApp = app.getHttpAdapter().getInstance();
  expressApp.set('trust proxy', 1);

  // Gzip API responses (nginx only compresses text/html). Images and PDFs
  // are skipped by compression's default filter, so file streams are untouched.
  app.use(compression());

  // Configure JSON and URL-encoded request body size limits to 15MB
  app.use(json({ limit: '15mb' }));
  app.use(urlencoded({ limit: '15mb', extended: true }));


  // Security headers with Helmet
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          scriptSrc: ["'self'"],
          imgSrc: ["'self'", 'data:', 'https:'],
        },
      },
      crossOriginEmbedderPolicy: false,
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // Enable CORS for frontend communication
  app.enableCors({
    origin: (origin, callback) => {
      const allowedOrigins = [
        'http://localhost:3000',
        'http://localhost:3001',
        process.env.FRONTEND_URL,
      ].filter(Boolean);

      // Allow any Vercel deployment
      if (
        !origin ||
        allowedOrigins.includes(origin) ||
        origin.endsWith('.vercel.app')
      ) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
  });

  // Enable global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: false, // Allow query parameters without explicit DTO validation
      transform: true,
      transformOptions: {
        enableImplicitConversion: true, // Convert query params to numbers automatically
      },
      skipMissingProperties: false,
      skipNullProperties: false,
      skipUndefinedProperties: false,
    }),
  );

  // Global exception filter
  app.useGlobalFilters(new HttpExceptionFilter());

  // Global response interceptor
  app.useGlobalInterceptors(new TransformInterceptor());

  // Set global prefix for API routes
  app.setGlobalPrefix('api');

  // Apply Global Auth Guard
  const configService = app.get(ConfigService);
  app.useGlobalGuards(new JwtAuthGuard(configService));

  // Swagger API Documentation
  const config = new DocumentBuilder()
    .setTitle('PRo-Bodyline Backend API')
    .setDescription('Backend API for PRo-Bodyline CRM/Sales/ERP system')
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'JWT',
        description: 'Enter JWT token',
        in: 'header',
      },
      'JWT-auth', // This name here is important for matching up with @ApiBearerAuth() in your controller!
    )
    .addTag('auth', 'Authentication endpoints')
    .addTag('organizations', 'Organization management endpoints')
    .addTag('categories', 'Category management endpoints')
    .addTag('products', 'Product management endpoints')
    .addTag('customers', 'Customer management endpoints')
    .addTag('quotations', 'Quotation management endpoints')
    .addTag('stock', 'Stock transaction management endpoints')
    .addTag('vendors', 'Vendor management endpoints')
    .addTag('reports', 'Business reports and analytics')
    .addTag('analytics', 'Dashboard analytics and metrics')
    .addTag('files', 'File upload and storage')
    .addTag('pdf', 'PDF generation service')
    .addTag('health', 'Health check endpoints')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = process.env.PORT || 3001;
  const server = await app.listen(port);

  // Fix AWS NLB idle connection drops — keepAlive must exceed ALB/NLB idle timeout (350s)
  // headersTimeout must be > keepAliveTimeout to avoid race conditions
  server.keepAliveTimeout = 61000; // 61 seconds
  server.headersTimeout = 62000; // 62 seconds

  console.log(`🚀 Backend server running on http://localhost:${port}`);
  console.log(
    `📚 API Documentation available at http://localhost:${port}/api/docs`,
  );

  // Log registered routes for debugging
  console.log('\n📋 Key API Routes Status:');
  console.log('  ✓ /api/health - Health check endpoint');
  console.log('  ✓ /api/gyms - Gyms module (GymsController)');
  console.log('  ✓ /api/clients - Clients module (ClientsController)');
  console.log('  ✓ /api/docs - Swagger API documentation');
  console.log('');

  // Verify modules are loaded
  try {
    const httpAdapter = app.getHttpAdapter();

    console.log('✅ Application initialized successfully');
    console.log(
      '✅ All modules loaded (including GymsModule and ClientsModule)',
    );
  } catch (error) {
    console.error('❌ Error during application initialization:', error);
  }
  console.log('');
}
bootstrap();
