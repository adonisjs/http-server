/*
 * @adonisjs/http-server
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { test } from '@japa/runner'
import { appendQueryString } from '../../src/helpers.ts'
import { QsParserFactory } from '../../factories/qs_parser_factory.ts'

test.group('Append query string', () => {
  test('return pathname as it is when there is no query string to append', ({ assert }) => {
    const qsParser = new QsParserFactory().create()
    assert.equal(appendQueryString('/users', {}, qsParser), '/users')
  })

  test('append query string to the pathname', ({ assert }) => {
    const qsParser = new QsParserFactory().create()
    assert.equal(appendQueryString('/users', { page: 1 }, qsParser), '/users?page=1')
  })

  test('append query string to the pathname with existing query string', ({ assert }) => {
    const qsParser = new QsParserFactory().merge({ stringify: { encode: false } }).create()
    assert.equal(
      appendQueryString('/a/b/he%2Fllo?a=b&c[0]=1', { page: 1 }, qsParser),
      '/a/b/he%2Fllo?a=b&c[0]=1&page=1'
    )
  })

  test('replace the keys of the existing query string with the new values', ({ assert }) => {
    const qsParser = new QsParserFactory().create()
    assert.equal(
      appendQueryString('/users?page=2&sort=name', { page: 3 }, qsParser),
      '/users?page=3&sort=name'
    )
  })

  test('keep the fragment at the end of the uri', ({ assert }) => {
    const qsParser = new QsParserFactory().create()
    assert.equal(appendQueryString('/users#list', { page: 1 }, qsParser), '/users?page=1#list')
    assert.equal(
      appendQueryString('/users?sort=name#list', { page: 1 }, qsParser),
      '/users?sort=name&page=1#list'
    )
    assert.equal(appendQueryString('/users#list', {}, qsParser), '/users#list')
  })

  test('append query string without expanding comma separated values', ({ assert }) => {
    const qsParser = new QsParserFactory().create()
    const query = `${'k'.repeat(100)}=${','.repeat(99)}`

    assert.equal(
      appendQueryString(`/login?${query}#form`, { success: 1 }, qsParser),
      `/login?${query}&success=1#form`
    )
  })

  test('preserve and replace bracketed keys containing equals signs', ({ assert }) => {
    const qsParser = new QsParserFactory().create()

    assert.equal(
      appendQueryString('/login?[a=b]=1&[a=c]=2', { 'a=b': '3' }, qsParser),
      '/login?a%3Db=3&[a=c]=2'
    )
    assert.equal(
      appendQueryString('/login?%5Ba=b%5D=1&%5Ba=c%5D=2', { 'a=b': undefined }, qsParser),
      '/login?%5Ba=c%5D=2'
    )
    assert.equal(
      appendQueryString('/login?a=b]=evil', { 'a=b]': 'safe' }, qsParser),
      '/login?a%3Db%5D=safe'
    )
    assert.equal(
      appendQueryString('/login?a=b%5D=evil', { 'a=b]': 'safe' }, qsParser),
      '/login?a%3Db%5D=safe'
    )
  })

  test('do not decode root key when the full parameter name has invalid percent encoding', ({
    assert,
  }) => {
    const qsParser = new QsParserFactory().create()

    const result = appendQueryString('/login?%70age[bad%]=1', { page: 3 }, qsParser)
    assert.equal(result, '/login?%2570age[bad%25]=1&page=3')
    assert.deepEqual(qsParser.parse(result.slice(result.indexOf('?') + 1)), {
      '%70age': { 'bad%': '1' },
      'page': '3',
    })
  })

  test('track repeated anonymous array indices when replacing or deleting entries', ({
    assert,
  }) => {
    const qsParser = new QsParserFactory().create()

    assert.equal(
      appendQueryString('/login?[]=a&[]=b', { page: 1 }, qsParser),
      '/login?[]=a&[]=b&page=1'
    )
    assert.equal(
      appendQueryString('/login?[]=a&[]=b', { 1: 'safe' }, qsParser),
      '/login?0=a&1=safe'
    )
    assert.equal(appendQueryString('/login?[]=a&[]=b', { 0: undefined }, qsParser), '/login?1=b')
    assert.equal(appendQueryString('/login?[]=1&keep=1', { 0: 'z' }, qsParser), '/login?0=z&keep=1')
    assert.equal(
      appendQueryString('/login?%5B%5D=a&%5B%5D=b', { 0: 'z' }, qsParser),
      '/login?0=z&1=b'
    )

    const nested = appendQueryString('/login?[][]=a&[][]=b', { 0: 'new' }, qsParser)
    assert.equal(nested, '/login?0=new&1[]=b')
    assert.deepEqual(qsParser.parse(nested.slice(nested.indexOf('?') + 1)), {
      0: 'new',
      1: ['b'],
    })
  })

  test('match qs root key decoding, ordering, limits, and custom hash escaping edge cases', ({
    assert,
  }) => {
    const qsParser = new QsParserFactory().create()
    const qsDepthZero = new QsParserFactory().merge({ parse: { depth: 0 } }).create()
    const qsLimited = new QsParserFactory().merge({ parse: { parameterLimit: 2 } }).create()
    const qsNoEncode = new QsParserFactory().merge({ stringify: { encode: false } }).create()

    assert.equal(appendQueryString('/login?q+x=1', { 'q x': 2 }, qsParser), '/login?q%20x=2')
    assert.equal(
      appendQueryString('/login?[a=1&keep=1', { '[a': 'z' }, qsParser),
      '/login?%5Ba=z&keep=1'
    )
    assert.equal(appendQueryString('/login?a[b]=1', { a: 'z' }, qsDepthZero), '/login?a[b]=1&a=z')
    assert.equal(appendQueryString('/login?b=1&0=2', { ok: 1 }, qsParser), '/login?b=1&0=2&ok=1')
    assert.equal(appendQueryString('/login?&&a=1', { ok: 1 }, qsLimited), '/login?ok=1')
    assert.equal(
      appendQueryString('/login#form', { a: 'x#y', b: 1 }, qsNoEncode),
      '/login?a=x%23y&b=1#form'
    )
  })
})
