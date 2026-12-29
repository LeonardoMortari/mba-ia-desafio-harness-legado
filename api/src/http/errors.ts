import { NextFunction, Request, Response } from 'express'
import { DomainError } from '../domain/errors'

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next)
  }
}

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: 'not_found', message: 'Rota não encontrada' })
}

function isNamedError(err: unknown, name: string): err is Error {
  return err instanceof Error && err.name === name
}

function isEntityParseFailed(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'type' in err && (err as { type?: unknown }).type === 'entity.parse.failed'
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof HttpError || err instanceof DomainError) {
    return res.status(err.status).json({ error: err.code, message: err.message })
  }
  if (isNamedError(err, 'MulterError')) {
    return res.status(422).json({ error: 'validation_error', message: err.message })
  }
  if (isEntityParseFailed(err)) {
    return res.status(400).json({ error: 'bad_request', message: 'JSON inválido' })
  }
  console.log('erro inesperado', err)
  res.status(500).json({ error: 'internal_error', message: 'Erro interno' })
}
