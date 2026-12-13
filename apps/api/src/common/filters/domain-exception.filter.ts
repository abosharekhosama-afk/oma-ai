import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { DomainError, errorEnvelope } from '@oma/domain';
import { createCorrelationId } from '@oma/observability';
import { classifyDbFailure } from './prisma-errors';
import type { Request, Response } from 'express';

@Catch()
export class DomainExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const correlationId =
      req.oma?.correlationId ?? createCorrelationId(req.header('x-correlation-id'));
    const requestId = req.oma?.requestId ?? createCorrelationId();

    if (exception instanceof DomainError) {
      res.status(exception.status).json(errorEnvelope(exception, correlationId, requestId));
      return;
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const body = exception.getResponse();
      const message =
        typeof body === 'string'
          ? body
          : ((body as { message?: string }).message ?? exception.message);
      res
        .status(status)
        .json(
          errorEnvelope(
            new DomainError('VALIDATION_FAILED', String(message), status, 'errors.http'),
            correlationId,
            requestId,
          ),
        );
      return;
    }
    const dbFailure = classifyDbFailure(exception);
    if (dbFailure) {
      console.error(
        dbFailure === 'schema_out_of_date'
          ? '[db] schema out of date: run `prisma migrate deploy` against this database'
          : '[db] database unreachable',
        { correlationId, path: req.originalUrl?.split('?')[0] },
        exception,
      );
      res
        .status(HttpStatus.SERVICE_UNAVAILABLE)
        .json(
          errorEnvelope(
            new DomainError(
              'SERVICE_UNAVAILABLE',
              dbFailure === 'schema_out_of_date'
                ? 'Database schema is out of date. Run migrations.'
                : 'Database temporarily unavailable',
              503,
              dbFailure === 'schema_out_of_date'
                ? 'errors.schema_out_of_date'
                : 'errors.service_unavailable',
            ),
            correlationId,
            requestId,
          ),
        );
      return;
    }
    console.error(exception);
    res
      .status(HttpStatus.INTERNAL_SERVER_ERROR)
      .json(
        errorEnvelope(
          new DomainError('VALIDATION_FAILED', 'Internal server error', 500, 'errors.internal'),
          correlationId,
          requestId,
        ),
      );
  }
}
