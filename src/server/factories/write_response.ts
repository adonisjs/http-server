/*
 * @adonisjs/http-server
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { validateHeaderName, validateHeaderValue } from 'node:http'
import { writeFallbackInternalServerError } from '../../utils.ts'
import type { HttpContext } from '../../http_context/main.ts'

const REPRESENTATION_HEADERS = [
  'content-type',
  'content-encoding',
  'content-range',
  'content-disposition',
  'transfer-encoding',
  'etag',
]

/**
 * Removes only invalid headers (and invalid individual values in array
 * headers like Set-Cookie) so valid middleware headers survive response
 * finalization errors.
 */
function removeInvalidHeaders(ctx: HttpContext) {
  for (const [header, value] of Object.entries(ctx.response.getHeaders())) {
    if (value === undefined) {
      continue
    }

    try {
      validateHeaderName(header)
    } catch {
      ctx.response.removeHeader(header)
      continue
    }

    if (Array.isArray(value)) {
      const validValues = value.filter((item) => {
        try {
          validateHeaderValue(header, item)
          return true
        } catch {
          return false
        }
      })

      if (validValues.length === value.length) {
        continue
      }

      ctx.response.removeHeader(header)
      if (validValues.length > 0) {
        ctx.response.header(header, validValues)
      }
    } else {
      try {
        validateHeaderValue(header, String(value))
      } catch {
        ctx.response.removeHeader(header)
      }
    }
  }
}

/**
 * Creates a response writer function that finalizes HTTP responses with error handling
 *
 * This factory function returns a response finalizer that:
 * - Calls the response.finish() method to send the response
 * - Catches serialization errors and sends a 500 error response
 * - Logs fatal errors for debugging and monitoring
 *
 * @param ctx - HTTP context containing the response to finalize
 * @returns Response finalization function
 */
export function writeResponse(ctx: HttpContext) {
  /**
   * Finalizes the HTTP response by writing it to the socket with error handling
   */
  return function () {
    try {
      ctx.response.finish()
    } catch (error: any) {
      ctx.logger.fatal({ err: error }, 'Response serialization failed')

      if (!ctx.response.isPending) {
        if (!ctx.response.response.writableEnded) {
          ctx.response.response.destroy()
        }
        return
      }

      removeInvalidHeaders(ctx)
      for (const header of REPRESENTATION_HEADERS) {
        ctx.response.removeHeader(header)
      }
      ctx.response.internalServerError(error?.message || 'Internal server error')

      try {
        ctx.response.finish()
      } catch (fallbackError: any) {
        ctx.logger.fatal({ err: fallbackError }, 'Fallback response serialization failed')
        writeFallbackInternalServerError(ctx.response.response)
      }
    }
  }
}
