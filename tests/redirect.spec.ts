/*
 * @adonisjs/http-server
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import supertest from 'supertest'
import { test } from '@japa/runner'
import { AppFactory } from '@adonisjs/application/factories'
import { EncryptionFactory } from '@boringnode/encryption/factories'

import { RouterFactory } from '../factories/router.ts'
import { httpServer } from '../factories/http_server.ts'
import { HttpResponseFactory } from '../factories/response.ts'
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
