import {
  ArgumentsHost,
  CallHandler,
  Catch,
  ExceptionFilter,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { Observable, map } from 'rxjs';
import { ZodError } from 'zod';

/**
 * 前后端统一响应信封：
 * 成功 `{ success: true, data, meta }`；失败 `{ success: false, error, meta }`。
 * `meta.pagination` 只在分页接口上有值，其余为 null。
 */
export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
}

export const ERROR_CODES = {
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export class DomainHttpException extends HttpException {
  readonly errorCode: ErrorCode | string;
  readonly details?: Record<string, unknown>[];
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    errorCode: ErrorCode | string,
    message: string,
    details?: Record<string, unknown>[],
    options?: { retryAfterSeconds?: number },
  ) {
    super({ code: errorCode, message, details }, status);
    this.errorCode = errorCode;
    this.details = details;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export interface PaginatedPayload<T> {
  __paginated: true;
  items: T[];
  pagination: PaginationMeta;
}

export function paginated<T>(
  items: T[],
  page: number,
  pageSize: number,
  total: number,
): PaginatedPayload<T> {
  return {
    __paginated: true,
    items,
    pagination: { page, pageSize, total },
  };
}

function resolveRequestId(req: (FastifyRequest & { id?: string }) | undefined): string {
  return req?.id || String(req?.headers?.['x-request-id'] || 'req-local');
}

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<FastifyRequest & { id?: string }>();
    const res = context.switchToHttp().getResponse<FastifyReply>();
    const requestId = resolveRequestId(req);

    return next.handle().pipe(
      map((payload: unknown) => {
        if (
          res.sent ||
          res.statusCode === HttpStatus.NO_CONTENT ||
          payload === undefined ||
          Buffer.isBuffer(payload)
        ) {
          return payload;
        }
        if (
          typeof payload === 'object' &&
          payload !== null &&
          '__paginated' in payload &&
          (payload as PaginatedPayload<unknown>).__paginated === true
        ) {
          const p = payload as PaginatedPayload<unknown>;
          return {
            success: true,
            data: p.items,
            meta: {
              requestId,
              timestamp: new Date().toISOString(),
              pagination: p.pagination,
            },
          };
        }
        return {
          success: true,
          data: payload,
          meta: {
            requestId,
            timestamp: new Date().toISOString(),
            pagination: null,
          },
        };
      }),
    );
  }
}

@Catch()
export class GlobalHttpExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const reply = ctx.getResponse<FastifyReply>();
    const req = ctx.getRequest<FastifyRequest & { id?: string }>();
    const requestId = resolveRequestId(req);

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code: string = ERROR_CODES.INTERNAL_ERROR;
    let message = 'Internal server error';
    let details: Record<string, unknown>[] | undefined;

    if (exception instanceof DomainHttpException) {
      status = exception.getStatus();
      code = exception.errorCode;
      message = exception.message;
      details = exception.details;
      if (exception.retryAfterSeconds !== undefined) {
        reply.header('retry-after', String(exception.retryAfterSeconds));
      }
    } else if (exception instanceof ZodError) {
      status = HttpStatus.BAD_REQUEST;
      code = ERROR_CODES.VALIDATION_ERROR;
      message = exception.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      details = exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse();
      message = typeof body === 'string' ? body : (body as { message?: string }).message || exception.message;
      code =
        status === 401
          ? ERROR_CODES.UNAUTHORIZED
          : status === 403
            ? ERROR_CODES.FORBIDDEN
            : status === 404
              ? ERROR_CODES.NOT_FOUND
              : ERROR_CODES.VALIDATION_ERROR;
    } else if (typeof exception === 'object' && exception !== null) {
      const errObj = exception as {
        code?: string;
        message?: string;
        meta?: { driverAdapterError?: { cause?: { code?: string } } };
      };
      const driverCode = errObj.meta?.driverAdapterError?.cause?.code;
      const msg = errObj.message ?? '';
      if (errObj.code === 'P2002') {
        status = HttpStatus.CONFLICT;
        code = ERROR_CODES.CONFLICT;
        message = 'Unique constraint conflict';
      } else if (
        errObj.code === 'P2003' ||
        errObj.code === '23503' ||
        driverCode === '23503' ||
        msg.includes('Foreign key constraint') ||
        msg.includes('violates foreign key constraint')
      ) {
        status = HttpStatus.BAD_REQUEST;
        code = ERROR_CODES.VALIDATION_ERROR;
        message = '关联资源不存在或外键引用无效';
      } else if (errObj.code === 'P2025') {
        status = HttpStatus.NOT_FOUND;
        code = ERROR_CODES.NOT_FOUND;
        message = 'Requested resource was not found';
      } else if (
        errObj.code === 'P2023' ||
        errObj.code === 'P2007' ||
        errObj.code === '22P02' ||
        driverCode === '22P02' ||
        msg.includes('22P02') ||
        msg.includes('invalid input syntax for type uuid') ||
        msg.includes('Error creating UUID') ||
        msg.includes('Inconsistent column data')
      ) {
        status = HttpStatus.BAD_REQUEST;
        code = ERROR_CODES.VALIDATION_ERROR;
        message = '参数格式错误：无效的 UUID 或数据类型';
      } else if (msg.includes('check constraint') || errObj.code === '23514' || driverCode === '23514') {
        status = HttpStatus.BAD_REQUEST;
        code = ERROR_CODES.VALIDATION_ERROR;
        message = 'Database constraint violation';
      } else if (msg) {
        // 5xx 不回显内部异常文本，避免把库表结构、SQL 片段泄漏到前端。
        message = status >= 500 ? 'Internal server error' : msg;
      }
    }

    reply.status(status).send({
      success: false,
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
      meta: {
        requestId,
        timestamp: new Date().toISOString(),
        pagination: null,
      },
    });
  }
}
