import { Schema } from 'effect'

import { type ApiErrorCode, ApiErrorBody, apiErrorStatus } from '../src/shared/api'

/** A thrown ApiError is turned into an {@link ApiErrorBody} response by the router. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string,
    readonly field?: string,
    /** Overrides the code's usual HTTP status (e.g. 413 for an oversized body). */
    readonly status?: number,
  ) {
    super(message)
  }
}

const encodeErrorBody = Schema.encodeSync(ApiErrorBody)

/**
 * `status` overrides the code's usual HTTP status. Used for the few transport
 * errors (403, 413, 415) that reuse `BadRequest` so the shared error-code
 * contract does not grow.
 */
export const errorResponse = (code: ApiErrorCode, message: string, field?: string, status?: number): Response =>
  Response.json(
    encodeErrorBody({
      error: field === undefined ? { code, message } : { code, message, field },
    }),
    { status: status ?? apiErrorStatus[code] },
  )

export const apiErrorToResponse = (error: unknown): Response => {
  if (error instanceof ApiError) {
    return errorResponse(error.code, error.message, error.field, error.status)
  }
  console.error('Unhandled error', error)
  return errorResponse('InternalError', 'Something went wrong')
}

/** Encodes `value` with `schema` and returns it as JSON. */
export const jsonResponse = <S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
  value: S['Type'],
  status = 200,
): Response => Response.json(Schema.encodeSync(schema)(value), { status })

/** Parses and decodes a JSON request body, throwing a 400 ApiError on failure. */
export const decodeJsonBody = async <S extends Schema.Codec<unknown, unknown, never, never>>(
  request: Request,
  schema: S,
): Promise<S['Type']> => {
  const body: unknown = await request.json().catch(() => {
    throw new ApiError('BadRequest', 'Request body must be JSON')
  })
  try {
    return Schema.decodeUnknownSync(schema)(body)
  } catch (cause) {
    throw new ApiError('BadRequest', `Invalid request body: ${String(cause)}`)
  }
}
