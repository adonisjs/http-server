/*
 * @adonisjs/http-server
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { Socket } from 'node:net'
import { IncomingMessage, ServerResponse } from 'node:http'
import supertest from 'supertest'
import { test } from '@japa/runner'
import { AppFactory } from '@adonisjs/application/factories'
import { EncryptionFactory } from '@boringnode/encryption/factories'

import { HttpResponse } from '../src/response.ts'
import { defineConfig } from '../src/define_config.ts'
import { RouterFactory } from '../factories/router.ts'
import { httpServer } from '../factories/http_server.ts'
import { HttpResponseFactory } from '../factories/response.ts'
import { QsParserFactory } from '../factories/qs_parser_factory.ts'
import { HttpContextFactory } from '../factories/http_context.ts'

const BASE_URL = new URL('./app/', import.meta.url)

const app = new AppFactory().create(BASE_URL, () => {})
const encryption = new EncryptionFactory().create()
const router = new RouterFactory().merge({ app, encryption }).create()

test.group('Redirect', () => {
  test('redirect to given url', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/foo')
  })

  test('redirect to given url with query string', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect('/foo', true)
      response.finish()
    })

    const { header } = await supertest(url).get('/?username=romain').redirects(1)
    assert.equal(header.location, '/foo?username=romain')
  })

  test('redirect to given url without overriding global query string forwarding', async ({
    assert,
  }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory()
        .merge({
          req,
          res,
          encryption,
          router,
          config: {
            redirect: {
              allowedHosts: [],
              forwardQueryString: true,
            },
          },
        })
        .create()

      response.redirect('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/?username=romain').redirects(1)
    assert.equal(header.location, '/foo?username=romain')
  })

  test('redirect to given url can disable global query string forwarding', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory()
        .merge({
          req,
          res,
          encryption,
          router,
          config: {
            redirect: {
              allowedHosts: [],
              forwardQueryString: true,
            },
          },
        })
        .create()

      response.redirect('/foo', false)
      response.finish()
    })

    const { header } = await supertest(url).get('/?username=romain').redirects(1)
    assert.equal(header.location, '/foo')
  })

  test('redirect to given url and forward current query string', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect().withQs().toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/?username=romain').redirects(1)
    assert.equal(header.location, '/foo?username=romain')
  })

  test('redirect to given url with custom query string', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect().withQs('username', 'romain').toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/foo?username=romain')
  })

  test('forward query strings without expanding comma separated values', ({ assert }) => {
    const query = `${'k'.repeat(100)}=${','.repeat(99)}`
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.request.url = `/dashboard?${query}`

    response.redirect().withQs().toPath('/login')

    assert.equal(response.getHeader('location'), `/login?${query}`)
    assert.equal(response.getBody(), `Redirecting to /login?${query}`)
  })

  test('forward previous URL query strings without expanding comma separated values', ({
    assert,
  }) => {
    const query = `${'k'.repeat(100)}=${','.repeat(99)}`
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    const redirect = response.redirect().withQs()
    redirect.getPreviousUrl = () => `/dashboard?${query}`

    redirect.back()

    assert.equal(response.getHeader('location'), `/dashboard?${query}`)
    assert.equal(response.getBody(), `Redirecting to /dashboard?${query}`)
  })

  test('merge target query strings without expanding comma separated values', ({ assert }) => {
    const query = `${'k'.repeat(100)}=${','.repeat(99)}`
    const response = new HttpResponseFactory().merge({ encryption, router }).create()

    response.redirect().withQs({ success: 1 }).toPath(`/login?${query}#form`)

    assert.equal(response.getHeader('location'), `/login?${query}&success=1#form`)
  })

  test('merge raw query strings by decoded root keys and preserve untouched parameters', ({
    assert,
  }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.request.url =
      '/dashboard?%70age=3&filter%5Bname%5D=old&tag=a&tag=b&ids=1,2&q=hello+world&flag'

    response
      .redirect()
      .withQs()
      .withQs({ filter: { active: true } })
      .toPath('/login?page=2&filter[age]=30&sort=name#form')

    assert.equal(
      response.getHeader('location'),
      '/login?%70age=3&filter%5Bactive%5D=true&sort=name&tag=a&tag=b&ids=1,2&q=hello+world&flag#form'
    )
  })

  test('escape raw query hashes before merging custom parameters and a fragment', ({ assert }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.request.url = '/dashboard?value=hello#world'

    response.redirect().withQs().withQs({ success: 1 }).toPath('/login#form')

    assert.equal(response.getHeader('location'), '/login?value=hello%23world&success=1#form')
  })

  test('enforce qs parameterLimit when forwarding raw query strings', ({ assert }) => {
    const req = new IncomingMessage(new Socket())
    const res = new ServerResponse(req)
    const qs = new QsParserFactory().merge({ parse: { parameterLimit: 5 } }).create()
    const response = new HttpResponse(req, res, encryption, defineConfig({}), router, qs)
    response.request.url = `/dashboard?${Array.from({ length: 10 }, (_, i) => `p${i}=1`).join('&')}`

    response.redirect().withQs().toPath('/login')

    assert.equal(response.getHeader('location'), '/login?p0=1&p1=1&p2=1&p3=1&p4=1')
  })

  test('preserve custom query string values and keys without reparsing them', ({ assert }) => {
    const req1 = new IncomingMessage(new Socket())
    const qsNoEncode = new QsParserFactory().merge({ stringify: { encode: false } }).create()
    const response1 = new HttpResponse(
      req1,
      new ServerResponse(req1),
      encryption,
      defineConfig({}),
      router,
      qsNoEncode
    )
    response1.redirect().withQs({ msg: 'rock&roll' }).toPath('/login?roll=1')
    assert.equal(response1.getHeader('location'), '/login?roll=1&msg=rock&roll')

    const req2 = new IncomingMessage(new Socket())
    const qsEncodeValuesOnly = new QsParserFactory()
      .merge({ stringify: { encodeValuesOnly: true } })
      .create()
    const response2 = new HttpResponse(
      req2,
      new ServerResponse(req2),
      encryption,
      defineConfig({}),
      router,
      qsEncodeValuesOnly
    )
    response2.redirect().withQs({ 'a&b': '1' }).toPath('/login?b=keep')
    assert.equal(response2.getHeader('location'), '/login?b=keep&a&b=1')

    const response3 = new HttpResponseFactory().merge({ encryption, router }).create()
    response3.redirect().withQs({ 'filter[active]': 'true' }).toPath('/login?filter[age]=30')
    assert.equal(response3.getHeader('location'), '/login?filter[age]=30&filter%5Bactive%5D=true')

    const response4 = new HttpResponseFactory().merge({ encryption, router }).create()
    response4.redirect().withQs({ '[foo]': '1' }).toPath('/login?foo=keep')
    assert.equal(response4.getHeader('location'), '/login?foo=keep&%5Bfoo%5D=1')
  })

  test('drop raw query parameters with prototype key segments and handle explicit overrides', ({
    assert,
  }) => {
    const response0 = new HttpResponseFactory().merge({ encryption, router }).create()
    response0.request.url =
      '/dashboard?__proto__[polluted]=1&filter[__proto__]=evil&filter[toString]=evil&%74oString=1&keep=1'
    response0.redirect().withQs().toPath('/login')
    assert.equal(response0.getHeader('location'), '/login?keep=1')

    const response1 = new HttpResponseFactory().merge({ encryption, router }).create()
    response1.request.url = '/dashboard?filter[toString]=evil&filter[name]=old&keep=1'
    response1
      .redirect()
      .withQs()
      .withQs({ filter: { active: true } })
      .toPath('/login')
    assert.equal(response1.getHeader('location'), '/login?filter%5Bactive%5D=true&keep=1')

    const response2 = new HttpResponseFactory().merge({ encryption, router }).create()
    response2.request.url = '/dashboard?filter[__proto__]=evil&filter[name]=old&keep=1'
    response2.redirect().withQs().withQs({ filter: undefined }).toPath('/login')
    assert.equal(response2.getHeader('location'), '/login?keep=1')

    const response3 = new HttpResponseFactory().merge({ encryption, router }).create()
    response3.request.url = '/dashboard?%74oString=1&keep=1'
    response3.redirect().withQs().withQs({ toString: '2' }).toPath('/login')
    assert.equal(response3.getHeader('location'), '/login?keep=1&toString=2')

    const response4 = new HttpResponseFactory().merge({ encryption, router }).create()
    response4.redirect().withQs({ page: undefined }).toPath('/login?page=2&sort=name')
    assert.equal(response4.getHeader('location'), '/login?sort=name')

    const response5 = new HttpResponseFactory().merge({ encryption, router }).create()
    response5.request.url = '/dashboard?__proto__=x&keep=1'
    response5
      .redirect()
      .withQs()
      .withQs({ ['__proto__']: undefined })
      .toPath('/login')
    assert.equal(response5.getHeader('location'), '/login?keep=1')

    const response6 = new HttpResponseFactory().merge({ encryption, router }).create()
    response6.request.url = '/dashboard?__proto__=x&keep=1'
    response6.redirect().withQs().withQs('__proto__', 'safe').toPath('/login')
    assert.equal(response6.getHeader('location'), '/login?keep=1&__proto__=safe')

    const response7 = new HttpResponseFactory().merge({ encryption, router }).create()
    response7.request.url = '/dashboard?__proto__=x&keep=1'
    response7
      .redirect()
      .withQs('temp', '1')
      .clearQs()
      .withQs()
      .withQs('__proto__', 'safe')
      .toPath('/login')
    assert.equal(response7.getHeader('location'), '/login?keep=1&__proto__=safe')
  })

  test('preserve anonymous array order and target pathnames when merging forwarded queries', ({
    assert,
  }) => {
    const qs = new QsParserFactory().create()

    const response1 = new HttpResponseFactory().merge({ encryption, router }).create()
    response1.request.url = '/r?[]=a&[]=b'
    response1.redirect().withQs().toPath('/p?1=old')
    const location1 = response1.getHeader('location') as string
    assert.deepEqual(qs.parse(location1.slice(location1.indexOf('?') + 1)), { 0: 'a', 1: 'b' })

    const response2 = new HttpResponseFactory().merge({ encryption, router }).create()
    response2.request.url = '/r?&&'
    response2.redirect().withQs().toPath('/report%41?x=1#top')
    assert.equal(response2.getHeader('location'), '/report%41?x=1#top')

    const response3 = new HttpResponseFactory().merge({ encryption, router }).create()
    response3.request.url = '/r?&&'
    response3.redirect().withQs().toPath('/discount/50%?x=1#top')
    assert.equal(response3.getHeader('location'), '/discount/50%25?x=1#top')
  })

  test('preserve malformed percent-encoded parameter roots after location encoding', ({
    assert,
  }) => {
    const qs = new QsParserFactory().create()
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.request.url = '/dashboard?%70age[bad%]=1'

    response.redirect().withQs().withQs({ page: 3 }).toPath('/login')

    const location = response.getHeader('location') as string
    assert.equal(location, '/login?%2570age[bad%25]=1&page=3')
    assert.deepEqual(qs.parse(location.slice(location.indexOf('?') + 1)), {
      '%70age': { 'bad%': '1' },
      'page': '3',
    })
  })

  test('redirect to given url with custom query string overwriting the forward rules', async ({
    assert,
  }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect().withQs().withQs('username', 'romain').toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/?username=virk').redirects(1)
    assert.equal(header.location, '/foo?username=romain')
  })

  test('redirect to given url with custom query given as object', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response
        .redirect()
        .withQs({
          username: 'romain',
          username2: 'virk',
        })
        .toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/foo?username=romain&username2=virk')
  })

  test('do not set query string when originally there was no query string', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect('/foo', true)
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/foo')
  })

  test('redirect to given url and set custom statusCode', async () => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect('/foo', false, 301)
      response.finish()
    })

    await supertest(url).get('/').redirects(1).expect(301)
  })

  test('redirect to given url and set custom statusCode using fluent API', async () => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect().status(301).toPath('/foo')
      response.finish()
    })

    await supertest(url).get('/').redirects(1).expect(301)
  })

  test('redirect back to referrer', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect('back')
      response.finish()
    })

    const { header } = await supertest(url).get('/').set('referrer', `${url}/foo`).redirects(1)
    assert.equal(header.location, `${url}/foo`)
  })

  test('redirect back falls back when decoding the referrer changes its origin', async ({
    assert,
  }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect().back('/fallback')
      response.finish()
    })

    for (const referer of ['/%5cevil.example.com', '/%5Cevil.example.com']) {
      const { header } = await supertest(url).get('/').set('referer', referer)
      assert.equal(header.location, '/fallback')
    }

    const { header } = await supertest(url).get('/').set('referer', '/foo/bar')
    assert.equal(header.location, '/foo/bar')
  })

  test('redirect back validates a custom previous URL after decoding', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      const redirect = response.redirect()
      redirect.getPreviousUrl = () => '/%5cevil.example.com'

      redirect.back('/fallback')
      response.finish()
    })

    const { header } = await supertest(url).get('/')
    assert.equal(header.location, '/fallback')
  })

  test('redirect back to referrer with existing query string', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect().withQs().back()
      response.finish()
    })

    const { header } = await supertest(url)
      .get('/')
      .set('referrer', `${url}/foo?name=virk`)
      .redirects(1)

    assert.equal(header.location, `${url}/foo?name=virk`)
  })

  test('redirect back to referrer with query string', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect().withQs({ name: 'virk' }).back()
      response.finish()
    })

    const { header } = await supertest(url)
      .get('/')
      .set('referer', `${url}/foo?name=virk`)
      .redirects(1)

    assert.equal(header.location, `${url}/foo?name=virk`)
  })

  test('redirect back to root (/) when referrer header is not set', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect('back')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/')
  })

  test('redirect back to root (/) when referrer header is empty', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      response.redirect('back')
      response.finish()
    })

    const { header } = await supertest(url).get('/').set('referer', '').redirects(1)

    assert.equal(header.location, '/')
  })

  test('redirect to given route', async ({ assert }) => {
    const route = new RouterFactory().merge({ app, encryption }).create()
    route.get('posts', 'PostsController.index').as('posts.index')
    route.commit()

    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory()
        .merge({ req, res, encryption, router: route })
        .create()
      // @ts-expect-error "Because RoutesList is empty"
      response.redirect().toRoute('posts.index')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/posts')
  })

  test('redirect to given route with params', async ({ assert }) => {
    const route = new RouterFactory().merge({ app, encryption }).create()
    route.get('posts/:id', 'PostsController.show').as('post.show')
    route.commit()

    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory()
        .merge({ req, res, encryption, router: route })
        .create()
      // @ts-expect-error "Because RoutesList is empty"
      response.redirect().toRoute('post.show', { id: 1 })
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/posts/1')
  })

  test('do not mutate the options when redirecting to a route', ({ assert }) => {
    const route = new RouterFactory().merge({ app, encryption }).create()
    route.get('posts', 'PostsController.index').as('posts.index')
    route.commit()

    const options = { qs: { page: 1 } }

    for (let i = 0; i < 2; i++) {
      const response = new HttpResponseFactory().merge({ encryption, router: route }).create()
      // @ts-expect-error "Because RoutesList is empty"
      response.redirect().toRoute('posts.index', [], options)
      assert.equal(response.getHeader('location'), '/posts?page=1')
    }

    assert.deepEqual(options, { qs: { page: 1 } })
  })

  test('append query string to a url that already has one', ({ assert }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.redirect().withQs({ success: 1 }).toPath('/users?page=2')

    assert.equal(response.getHeader('location'), '/users?page=2&success=1')
  })

  test('add query string before the url fragment', ({ assert }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.redirect().withQs({ success: 1 }).toPath('/users?page=2#list')

    assert.equal(response.getHeader('location'), '/users?page=2&success=1#list')
  })

  test('add query string before the fragment of a url without one', ({ assert }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.redirect().withQs({ success: 1 }).toPath('/users#list')

    assert.equal(response.getHeader('location'), '/users?success=1#list')
  })

  test('replace the keys of the url query string with the custom query string', ({ assert }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.redirect().withQs({ page: 3 }).toPath('/users?page=2')

    assert.equal(response.getHeader('location'), '/users?page=3')
  })

  test('replace the keys of the url query string with the forwarded query string', async ({
    assert,
  }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect('/users?page=2&sort=name', true)
      response.finish()
    })

    const { header } = await supertest(url).get('/?page=3').redirects(1)
    assert.equal(header.location, '/users?page=3&sort=name')
  })

  test('keep the host of an absolute url when merging the query string', ({ assert }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.redirect().withQs({ success: 1 }).toPath('https://example.com/users?page=2')

    assert.equal(response.getHeader('location'), 'https://example.com/users?page=2&success=1')
  })

  test('keep the url as it is when there is no query string to add', ({ assert }) => {
    const response = new HttpResponseFactory().merge({ encryption, router }).create()
    response.redirect().toPath('/users?page=2&page=3#list')

    assert.equal(response.getHeader('location'), '/users?page=2&page=3#list')
  })

  test('encode route params before redirecting', ({ assert }) => {
    const route = new RouterFactory().merge({ app, encryption }).create()
    route.get('/:page', 'PagesController.show').as('pages.show')
    route.commit()

    const response = new HttpResponseFactory().merge({ encryption, router: route }).create()

    // @ts-expect-error "Because RoutesList is empty"
    response.redirect().toRoute('pages.show', { page: '/evil.example.com' })

    assert.equal(response.getHeader('location'), '/%2Fevil.example.com')
  })

  test('redirect to given route with domain', async ({ assert }) => {
    const route = new RouterFactory().merge({ app, encryption }).create()
    route
      .get('posts/create', 'PostsController.create')
      .as('post.create')
      .domain('domain.example.com')

    route.commit()

    const response = new HttpResponseFactory().merge({ encryption, router: route }).create()

    // @ts-expect-error "Because RoutesList is empty"
    response.redirect().toRoute('post.create', {}, { domain: 'domain.example.com' })

    /**
     * Header location cannot be protocol agnostic. We need to add support for
     * defining domain protocols in the router and then this test should pass
     */
    assert.equal(response.getHeader('location'), '/posts/create')
  })

  test('redirect to given route and forward query string', async ({ assert }) => {
    const route = new RouterFactory().merge({ app, encryption }).create()

    route.get('posts/:id', 'PostsController.show').as('post.show')
    route.commit()

    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory()
        .merge({ req, res, encryption, router: route })
        .create()
      // @ts-expect-error "Because RoutesList is empty"
      response.redirect().withQs().toRoute('post.show', { id: 1 })
      response.finish()
    })

    const { header } = await supertest(url).get('/?published=true').redirects(1)
    assert.equal(header.location, '/posts/1?published=true')
  })

  test('redirect to given route and add qs via makeRoute', async ({ assert }) => {
    const route = new RouterFactory().merge({ app, encryption }).create()

    route.get('posts/:id', 'PostsController.show').as('post.show')
    route.commit()

    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory()
        .merge({ req, res, encryption, router: route })
        .create()

      response
        .redirect()
        .withQs('user', 'virk')
        // @ts-expect-error "Because RoutesList is empty"
        .toRoute('post.show', { id: 1 }, { qs: { published: true } })

      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/posts/1?user=virk&published=true')
  })

  test('throw when given route is not found', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()

      assert.throws(() => {
        // @ts-expect-error "Because RoutesList is empty"
        response.redirect().toRoute('posts')
      }, 'Cannot lookup route "posts"')

      response.finish()
    })

    await supertest(url).get('/').redirects(1)
  })

  test('merge query string values when withQs is called multiple times', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect().withQs('username', 'romain').withQs('age', 28).toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/foo?username=romain&age=28')
  })

  test('redirect back to the fallback when referrer is malformed', ({ assert }) => {
    const ctx = new HttpContextFactory().create()
    ctx.request.request.headers.host = 'localhost'
    ctx.request.request.headers.referer = 'http://localhost/caf%E9'

    ctx.response.redirect().back('/home')
    assert.equal(ctx.response.getHeader('location'), '/home')
  })

  test('merge query string with current url qs values', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect().withQs().withQs('age', 28).toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/?username=virk').redirects(1)
    assert.equal(header.location, '/foo?username=virk&age=28')
  })

  test('do not set query string original url has no qs', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect().withQs().toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/foo')
  })

  test('clear existing qs', async ({ assert }) => {
    const { url } = await httpServer.create((req, res) => {
      const response = new HttpResponseFactory().merge({ req, res, encryption, router }).create()
      response.redirect().withQs('name', 'virk').clearQs().toPath('/foo')
      response.finish()
    })

    const { header } = await supertest(url).get('/').redirects(1)
    assert.equal(header.location, '/foo')
  })
})
