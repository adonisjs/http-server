/*
 * @adonisjs/http-server
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import Cache from 'tmp-cache'
import { InvalidArgumentsException } from '@poppinss/utils/exception'

import { type Route } from './router/route.ts'
import { RouteGroup } from './router/group.ts'
import { BriskRoute } from './router/brisk.ts'
import type { RouteJSON } from './types/route.ts'
import { RouteResource } from './router/resource.ts'

const proxyCache = new WeakMap<
  (addr: string, distance: number) => boolean,
  Cache<string, boolean>
>()

/**
 * Makes input string consistent by having only the starting slash.
 *
 * Removes trailing slashes and ensures the path starts with a forward slash,
 * except for the root path '/' which remains unchanged.
 *
 * @param input - The input path string to normalize
 *
 * @example
 * ```ts
 * dropSlash('/users/') // '/users'
 * dropSlash('users') // '/users'
 * dropSlash('/') // '/'
 * ```
 */
export function dropSlash(input: string): string {
  if (input === '/') {
    return '/'
  }

  return `/${input.replace(/^\//, '').replace(/\/$/, '')}`
}

/**
 * Returns a flat list of routes from route groups, resources, and brisk routes.
 *
 * This function recursively processes route collections, extracting individual routes
 * from groups and resources while filtering out any deleted routes.
 *
 * @param routes - Array containing route groups, individual routes, resources, and brisk routes
 *
 * @example
 * ```ts
 * const flatRoutes = toRoutesJSON([
 *   routeGroup,
 *   singleRoute,
 *   resourceRoutes
 * ])
 * ```
 */
export function toRoutesJSON(
  routes: (RouteGroup | Route | RouteResource | BriskRoute)[]
): RouteJSON[] {
  return routes.reduce((list: RouteJSON[], route) => {
    if (route instanceof RouteGroup) {
      list = list.concat(toRoutesJSON(route.routes))
      return list
    }

    if (route instanceof RouteResource) {
      list = list.concat(toRoutesJSON(route.routes))
      return list
    }

    if (route instanceof BriskRoute) {
      if (route.route && !route.route.isDeleted()) {
        list.push(route.route.toJSON())
      }
      return list
    }

    if (!route.isDeleted()) {
      list.push(route.toJSON())
    }

    return list
  }, [])
}

/**
 * Helper to determine if a remote address should be trusted.
 *
 * Uses caching to avoid repeated expensive proxy function calls for the same
 * remote address. The cache improves performance when the same addresses are
 * checked multiple times.
 *
 * @param remoteAddress - The remote IP address to check
 * @param proxyFn - Function that determines if an address should be trusted
 *
 * @example
 * ```ts
 * const isTrusted = trustProxy('192.168.1.1', proxyAddr.compile('loopback'))
 * ```
 */
export function trustProxy(
  remoteAddress: string,
  proxyFn: (addr: string, distance: number) => boolean
): boolean {
  let cache = proxyCache.get(proxyFn)
  if (!cache) {
    cache = new Cache({ max: 200 })
    proxyCache.set(proxyFn, cache)
  }

  if (cache.has(remoteAddress)) {
    return cache.get(remoteAddress) as boolean
  }

  const result = proxyFn(remoteAddress, 0)
  cache.set(remoteAddress, result)
  return result
}

/**
 * Parses a range expression (e.g., '200..299') into an object with numeric keys.
 *
 * Supports both single values and ranges. For ranges, all numbers between
 * the start and end (inclusive) are mapped to the provided value.
 *
 * @param range - Range expression as a string (e.g., '200', '200..299')
 * @param value - Value to assign to each number in the range
 *
 * @example
 * ```ts
 * parseRange('200', 'success') // { 200: 'success' }
 * parseRange('200..202', 'success') // { 200: 'success', 201: 'success', 202: 'success' }
 * ```
 */
export function parseRange<T>(range: string, value: T): Record<number, T> {
  const parts = range.split('..')
  const min = Number(parts[0])
  const max = Number(parts[1])

  /**
   * The ending status code does not exists
   */
  if (parts.length === 1 && !Number.isNaN(min)) {
    return {
      [min]: value,
    }
  }

  /**
   * The starting status code is not a number
   */
  if (Number.isNaN(min) || Number.isNaN(max)) {
    return {}
  }

  /**
   * Min and max are same
   */
  if (min === max) {
    return {
      [min]: value,
    }
  }

  /**
   * Max cannot be smaller than min
   */
  if (max < min) {
    throw new InvalidArgumentsException(`Invalid range "${range}"`)
  }

  /**
   * Loop over the range and create a collection
   * of status codes
   */
  return [...Array(max - min + 1).keys()].reduce(
    (result, step) => {
      result[min + step] = value
      return result
    },
    {} as Record<number, T>
  )
}

/**
 * Decodes specific percent-encoded characters in URI components.
 *
 * This function handles decoding of specific character codes that are commonly
 * percent-encoded in URIs, such as %, #, $, &, +, etc.
 *
 * @param highCharCode - The high character code of the hex pair
 * @param lowCharCode - The low character code of the hex pair
 */
function decodeComponentChar(highCharCode: number, lowCharCode: number) {
  if (highCharCode === 50) {
    if (lowCharCode === 53) return '%'

    if (lowCharCode === 51) return '#'
    if (lowCharCode === 52) return '$'
    if (lowCharCode === 54) return '&'
    if (lowCharCode === 66) return '+'
    if (lowCharCode === 98) return '+'
    if (lowCharCode === 67) return ','
    if (lowCharCode === 99) return ','
    if (lowCharCode === 70) return '/'
    if (lowCharCode === 102) return '/'
    return null
  }
  if (highCharCode === 51) {
    if (lowCharCode === 65) return ':'
    if (lowCharCode === 97) return ':'
    if (lowCharCode === 66) return ';'
    if (lowCharCode === 98) return ';'
    if (lowCharCode === 68) return '='
    if (lowCharCode === 100) return '='
    if (lowCharCode === 70) return '?'
    if (lowCharCode === 102) return '?'
    return null
  }
  if (highCharCode === 52 && lowCharCode === 48) {
    return '@'
  }
  return null
}

/**
 * Safely decodes a URI path while handling special characters and query strings.
 *
 * This function carefully parses and decodes URI components, handling edge cases
 * like double-encoded characters and non-standard query string delimiters.
 * It separates the pathname from query parameters and determines whether
 * route parameters should be decoded.
 *
 * @param path - The URI path to decode
 * @param useSemicolonDelimiter - Whether to treat semicolons as query string delimiters
 *
 * @example
 * ```ts
 * const result = safeDecodeURI('/users/123?name=john', false)
 * // Returns: { pathname: '/users/123', query: 'name=john', shouldDecodeParam: false }
 * ```
 */
export function safeDecodeURI(path: string, useSemicolonDelimiter: boolean) {
  let shouldDecode = false
  let shouldDecodeParam = false

  let querystring = ''

  for (let i = 1; i < path.length; i++) {
    const charCode = path.charCodeAt(i)

    if (charCode === 37) {
      const highCharCode = path.charCodeAt(i + 1)
      const lowCharCode = path.charCodeAt(i + 2)

      if (decodeComponentChar(highCharCode, lowCharCode) === null) {
        shouldDecode = true
      } else {
        shouldDecodeParam = true
        // %25 - encoded % char. It is encoded one more time before decoding to prevent double decoding
        if (highCharCode === 50 && lowCharCode === 53) {
          shouldDecode = true
        }
        i += 2
      }
      // Some systems do not follow RFC and separate the path and query
      // string with a `;` character (code 59), e.g. `/foo;jsessionid=123456`.
      // Thus, we need to split on `#` as well as `?` and `;` if the useSemicolonDelimiter option is enabled.
    } else if (charCode === 63 || charCode === 35 || (charCode === 59 && useSemicolonDelimiter)) {
      querystring = path.slice(i + 1)
      path = path.slice(0, i)
      break
    }
  }

  const decodedPath = shouldDecode ? decodeURI(path.replaceAll('%25', '%2525')) : path
  return { pathname: decodedPath, query: querystring, shouldDecodeParam }
}
