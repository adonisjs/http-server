/*
 * @adonisjs/http-server
 *
 * (c) AdonisJS
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import 'reflect-metadata'
import supertest from 'supertest'
import { Socket } from 'node:net'
import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { Emitter } from '@adonisjs/events'
import { Exception } from '@poppinss/utils/exception'
import { LoggerFactory } from '@adonisjs/logger/factories'
import type { NextFn } from '@poppinss/middleware/types'
import { AppFactory } from '@adonisjs/application/factories'
import { Agent, createServer, get as httpGet, IncomingMessage, ServerResponse } from 'node:http'
import {
  httpRequest,
  httpMiddleware,
  httpRouteHandler,
  httpResponseSerializer,
} from '../src/tracing_channels.ts'

import { Router } from '../src/router/main.ts'
import { httpServer as httpServerFactory } from '../factories/http_server.ts'
import { HttpContext } from '../src/http_context/main.ts'
import { ExceptionHandler } from '../src/exception_handler.ts'
import { ServerFactory } from '../factories/server_factory.ts'
import { defineNamedMiddleware } from '../src/define_middleware.ts'
import { type HttpRequestFinishedPayload, type HttpServerEvents } from '../src/types/server.ts'

const BASE_URL = new URL('./app/', import.meta.url)

test.group('Server', () => {
  test('get router instance used by the server', ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    server.use([])

    assert.instanceOf(server.getRouter(), Router)
  })

  test('store http server instance', ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    server.use([])

    const httpServer = createServer(() => {})
    server.setNodeServer(httpServer)

    assert.strictEqual(server.getNodeServer(), httpServer)
  })

  test('emit request finished route handler', async ({ assert }, done) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const emitter = new Emitter<HttpServerEvents>(app)
    const server = new ServerFactory().merge({ app, emitter }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/', async ({ response }) => response.send('handled'))
    await server.boot()

    emitter.on('http:request_completed', (event: HttpRequestFinishedPayload) => {
      assert.instanceOf(event.ctx, HttpContext)
      assert.isArray(event.duration)
      done()
    })

    await supertest(httpServer).get('/').expect(200)
  }).waitForDone()

  test('pass config to node http server', ({ assert }) => {
    const keepAliveTimeout = 61000
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory()
      .merge({
        app,
        config: {
          keepAliveTimeout,
        },
      })
      .create()
    server.use([])

    const httpServer = createServer(() => {})
    server.setNodeServer(httpServer)

    assert.strictEqual(httpServer.keepAliveTimeout, keepAliveTimeout)
  })
})

test.group('Server | tracing', () => {
  test('emit tracing events when subscribing after the server has booted', async ({
    assert,
    cleanup,
  }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([
      async () => {
        return {
          default: class GlobalMiddleware {
            async handle(_: HttpContext, next: NextFn) {
              await next()
            }
          },
        }
      },
    ])
    server
      .getRouter()
      .get('/', async () => 'handled')
      .middleware(async (_, next) => {
        await next()
      })

    await server.boot()

    /**
     * Requests made before subscribing must not prevent events
     * from being emitted later on
     */
    await supertest(httpServer).get('/').expect(200)

    const events: string[] = []
    const subscribe = (name: string, channel: { subscribe: Function; unsubscribe: Function }) => {
      const handlers = {
        start: () => events.push(`${name}:start`),
        end: () => {},
        asyncStart: () => {},
        asyncEnd: () => events.push(`${name}:asyncEnd`),
        error: () => {},
      }
      channel.subscribe(handlers)
      cleanup(() => channel.unsubscribe(handlers))
    }

    subscribe('request', httpRequest)
    subscribe('middleware', httpMiddleware)
    subscribe('route', httpRouteHandler)
    subscribe('serializer', httpResponseSerializer)

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled')
    assert.deepEqual(events, [
      'request:start',
      'middleware:start',
      'middleware:start',
      'route:start',
      'route:asyncEnd',
      'middleware:asyncEnd',
      'middleware:asyncEnd',
      'serializer:start',
      'request:asyncEnd',
    ])
  })
})

test.group('Server | Response handling', () => {
  test('invoke router handler', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/', async ({ response }) => response.send('handled'))
    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled')
  })

  test('invoke router handler for QUERY method requests', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()

    await app.init()

    server.use([])
    server.getRouter().query('/users/search', async ({ request }) => request.method())
    await server.boot()

    const { url } = await httpServerFactory.create(server.handle.bind(server))
    const response = await fetch(`${url}/users/search`, {
      method: 'QUERY',
      body: 'name = "virk"',
    })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'QUERY')
  })

  test('invoke router handler for QUERY requests without a Content-Type header', async ({
    assert,
  }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()

    await app.init()

    server.use([])
    server
      .getRouter()
      .query('/users/search', async ({ request }) => request.header('content-type') ?? 'none')
    await server.boot()

    const { url } = await httpServerFactory.create(server.handle.bind(server))

    /**
     * Fetch does not set a Content-Type header for binary bodies
     */
    const response = await fetch(`${url}/users/search`, {
      method: 'QUERY',
      body: new TextEncoder().encode('name = "virk"'),
    })

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'none')
  })

  test('return 404 for QUERY requests to unknown routes', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()

    await app.init()

    server.use([])
    await server.boot()

    const { url } = await httpServerFactory.create(server.handle.bind(server))
    const response = await fetch(`${url}/users/search`, {
      method: 'QUERY',
      body: new TextEncoder().encode('name = "virk"'),
    })

    assert.equal(response.status, 404)
  })

  test('use route handler return value when response.send is not called', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/', async () => 'handled')
    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled')
  })

  test('use route handler return value when handler is not async', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/', () => 'handled')
    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled')
  })

  test('use route handler return value when middleware does not return it', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server
      .getRouter()
      .get('/', async () => 'handled')
      .middleware(async (_, next) => {
        await next()
      })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled')
  })

  test('use route handler return value when server middleware does not return it', async ({
    assert,
  }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([
      async () => {
        return {
          default: class GlobalMiddleware {
            async handle(_: HttpContext, next: NextFn) {
              await next()
            }
          },
        }
      },
    ])

    server.getRouter().get('/', async () => 'handled')

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled')
  })

  test('do not use return value when response.send is called', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/', async ({ response }) => {
      response.send('handled')
      return 'done'
    })
    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled')
  })

  test('redirect to given route', async ({ assert }) => {
    assert.plan(2)

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server
      .getRouter()!
      .get('/guides/:doc', async ({ params }) => {
        assert.deepEqual(params, { doc: 'introduction' })
      })
      .as('guides')

    // @ts-expect-error "Because RoutesList" does not have this route
    server.getRouter().on('/docs/:doc').redirect('guides')
    await server.boot()

    const { redirects } = await supertest(httpServer).get('/docs/introduction').redirects(1)

    assert.deepEqual(
      redirects.map((url) => new URL(url).pathname),
      ['/guides/introduction']
    )
  })

  test('redirect to given path', async ({ assert }) => {
    assert.plan(2)

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server
      .getRouter()!
      .get('/guides/:doc', async ({ params }) => {
        assert.deepEqual(params, { doc: 'introduction' })
      })
      .as('guides')

    server.getRouter().on('/docs/:doc').redirectToPath('/guides/introduction')
    await server.boot()

    const { redirects } = await supertest(httpServer).get('/docs/introduction').redirects(1)
    assert.deepEqual(
      redirects.map((url) => new URL(url).pathname),
      ['/guides/introduction']
    )
  })

  test('invoke a domain specific router handler', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])

    server
      .getRouter()!
      .get('/', async ({ response }) => response.send('handled'))
      .domain(':tenant.adonisjs.com')

    await server.boot()

    const { text } = await supertest(httpServer)
      .get('/')
      .set('X-Forwarded-Host', 'blog.adonisjs.com')
      .expect(200)

    assert.equal(text, 'handled')
  })

  test('return 404 when route for a top level domain does not exists', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])

    server
      .getRouter()!
      .get('/', async ({ response }) => response.send('handled'))
      .domain(':tenant.adonisjs.com')

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(404)
    assert.equal(text, 'Cannot GET:/')
  })

  test('redirect to a route using route.redirect method', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])

    server
      .getRouter()
      .get('/dashboard', () => 'dashboard')
      .as('dashboard')

    // @ts-expect-error "Because RoutesList" does not have this route
    server.getRouter().on('/').redirect('dashboard')

    await server.boot()

    const { status, headers } = await supertest(httpServer).get('/')
    assert.equal(status, 302)
    assert.equal(headers.location, '/dashboard')
  })

  test('redirect to a route and forward the incoming query string', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])

    server
      .getRouter()
      .get('/dashboard', () => 'dashboard')
      .as('dashboard')

    // @ts-expect-error "Because RoutesList" does not have this route
    server.getRouter().on('/').redirect('dashboard', {}, { forwardQueryString: true })

    await server.boot()

    const { status, headers } = await supertest(httpServer).get('/?tab=profile')
    assert.equal(status, 302)
    assert.equal(headers.location, '/dashboard?tab=profile')
  })

  test('redirect to a path using route.redirectToPath method', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])

    server.getRouter().on('/').redirectToPath('/dashboard')

    await server.boot()

    const { status, headers } = await supertest(httpServer).get('/')
    assert.equal(status, 302)
    assert.equal(headers.location, '/dashboard')
  })

  test('redirect to a path and forward the incoming query string', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().on('/').redirectToPath('/dashboard', { forwardQueryString: true })

    await server.boot()

    const { status, headers } = await supertest(httpServer).get('/?tab=profile')
    assert.equal(status, 302)
    assert.equal(headers.location, '/dashboard?tab=profile')
  })

  test('redirect to a route with custom status code', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])

    server
      .getRouter()
      .get('/dashboard', () => 'dashboard')
      .as('dashboard')

    // @ts-expect-error "Because RoutesList" does not have this route
    server.getRouter().on('/').redirect('dashboard', {}, { status: 301 })

    await server.boot()

    const { status, headers } = await supertest(httpServer).get('/')
    assert.equal(status, 301)
    assert.equal(headers.location, '/dashboard')
  })

  test('add query string to every request of a redirect route', async () => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])
    server
      .getRouter()
      .get('/posts', () => 'posts')
      .as('posts.index')
    const briskRoute = server.getRouter().on('/articles')
    // @ts-expect-error "Because RoutesList is empty"
    briskRoute.redirect('posts.index', [], { qs: { page: 1 } })
    await server.boot()

    await supertest(httpServer).get('/articles').expect('location', '/posts?page=1')
    await supertest(httpServer).get('/articles').expect('location', '/posts?page=1')
  })

  test('redirect to a path with custom status code', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])

    server.getRouter().on('/').redirectToPath('/dashboard', { status: 301 })
    await server.boot()

    const { status, headers } = await supertest(httpServer).get('/')
    assert.equal(status, 301)
    assert.equal(headers.location, '/dashboard')
  })

  test('decode unicodes in route params and query string', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/posts/:lang/:slug', async ({ request, response }) =>
      response.send({
        ...request.all(),
        ...request.params(),
      })
    )
    await server.boot()

    const { body } = await supertest(httpServer)
      .get('/posts/fran%C3%A7ais/he%2Fllo?orderBy=fran%C3%A7ais')
      .expect(200)

    assert.deepEqual(body, {
      lang: 'français',
      orderBy: 'français',
      slug: 'he/llo',
    })
  })

  test('respond with 400 when request URI contains malformed UTF-8 sequences', async ({
    assert,
  }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/*', async () => 'handled')
    await server.boot()

    const { text } = await supertest(httpServer).get('/%C0%80').expect(400)
    assert.equal(text, 'Bad Request')
  })

  test('invoke onBadUrl callback when defined and request URI is malformed', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory()
      .merge({
        app,
        config: {
          onBadUrl(_req, res) {
            res.writeHead(400, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'Invalid URL' }))
          },
        },
      })
      .create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    server.use([])
    server.getRouter().get('/*', async () => 'handled')
    await server.boot()

    const { body } = await supertest(httpServer).get('/%C0%80').expect(400)
    assert.deepEqual(body, { error: 'Invalid URL' })
  })
})

test.group('Server | middleware', () => {
  test('execute server middleware before route handler', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    class LogMiddleware {
      handle(_: HttpContext, next: NextFn) {
        stack.push('fn1')
        return next()
      }
    }

    class LogMiddleware2 {
      handle(_: HttpContext, next: NextFn) {
        stack.push('fn2')
        return next()
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    server.getRouter().get('/', async () => {
      stack.push('handler')
      return 'done'
    })

    await server.boot()

    await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(stack, ['fn1', 'fn2', 'handler'])
  })

  test('execute server middleware before route middleware and handler', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class LogMiddleware {
      handle(_: HttpContext, next: NextFn) {
        stack.push('fn1')
        return next()
      }
    }

    class LogMiddleware2 {
      handle(_: HttpContext, next: NextFn) {
        stack.push('fn2')
        return next()
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    server
      .getRouter()!
      .get('/', async () => {
        stack.push('handler')
        return 'done'
      })
      .middleware(async function routeMiddleware(_ctx: HttpContext, next: NextFn) {
        stack.push('route fn1')
        await next()
      })

    await server.boot()

    await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(stack, ['fn1', 'fn2', 'route fn1', 'handler'])
  })

  test('terminate request from server middleware', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class LogMiddleware {
      handle(ctx: HttpContext, _: NextFn) {
        stack.push('fn1')
        ctx.response.send('completed')
      }
    }

    class LogMiddleware2 {
      handle(_: HttpContext, next: NextFn) {
        stack.push('fn2')
        return next()
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    server
      .getRouter()!
      .get('/', async () => {
        stack.push('handler')
        return 'done'
      })
      .middleware(async function routeMiddleware(_: HttpContext, next: NextFn) {
        stack.push('route fn1')
        await next()
      })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(stack, ['fn1'])
    assert.equal(text, 'completed')
  })

  test('terminate request from server by raising exception', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class LogMiddleware {
      handle(__: HttpContext, _: NextFn) {
        stack.push('fn1')
        throw new Error('Something went wrong')
      }
    }

    class LogMiddleware2 {
      handle(_: HttpContext, next: NextFn) {
        stack.push('fn2')
        return next()
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    server
      .getRouter()!
      .get('/', async () => {
        stack.push('handler')
        return 'done'
      })
      .middleware(async function routeMiddleware(_: HttpContext, next: NextFn) {
        stack.push('route fn1')
        await next()
      })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(500)
    assert.deepEqual(stack, ['fn1'])
    assert.equal(text, 'Something went wrong')
  })

  test('run upstream code when server middleware raises an exception', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class LogMiddleware {
      async handle(_: HttpContext, next: NextFn) {
        stack.push('fn1')
        await next()
        stack.push('fn1 upstream')
      }
    }

    class LogMiddleware2 {
      handle(_: HttpContext) {
        stack.push('fn2')
        throw new Error('Something went wrong')
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    server
      .getRouter()!
      .get('/', async () => {
        stack.push('handler')
        return 'done'
      })
      .middleware(async function routeMiddleware(_ctx: HttpContext, next: NextFn) {
        stack.push('route fn1')
        await next()
      })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(500)
    assert.equal(text, 'Something went wrong')
    assert.deepEqual(stack, ['fn1', 'fn2', 'fn1 upstream'])
  })

  test('run upstream code when route middleware raises an exception', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class LogMiddleware {
      async handle(_: HttpContext, next: NextFn) {
        stack.push('fn1')
        await next()
        stack.push('fn1 upstream')
      }
    }

    class LogMiddleware2 {
      async handle(_: HttpContext, next: NextFn) {
        stack.push('fn2')
        await next()
        stack.push('fn2 upstream')
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    server
      .getRouter()!
      .get('/', async () => {
        stack.push('handler')
        return 'done'
      })
      .middleware(async function routeMiddleware(_ctx: HttpContext) {
        stack.push('route fn1')
        throw new Error('Something went wrong')
      })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(500)
    assert.equal(text, 'Something went wrong')
    assert.deepEqual(stack, ['fn1', 'fn2', 'route fn1', 'fn2 upstream', 'fn1 upstream'])
  })

  test('run upstream code when route handler raises an exception', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class LogMiddleware {
      async handle(_: HttpContext, next: NextFn) {
        stack.push('fn1')
        await next()
        stack.push('fn1 upstream')
      }
    }

    class LogMiddleware2 {
      async handle(_: HttpContext, next: NextFn) {
        stack.push('fn2')
        await next()
        stack.push('fn2 upstream')
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    server
      .getRouter()!
      .get('/', async () => {
        stack.push('handler')
        throw new Error('Something went wrong')
      })
      .middleware(async function routeMiddleware(_ctx: HttpContext, next: NextFn) {
        stack.push('route fn1')
        await next()
        stack.push('route fn1 upstream')
      })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(500)
    assert.equal(text, 'Something went wrong')
    assert.deepEqual(stack, [
      'fn1',
      'fn2',
      'route fn1',
      'handler',
      'route fn1 upstream',
      'fn2 upstream',
      'fn1 upstream',
    ])
  })

  test('get list of server middleware stack', async ({ assert }) => {
    const stack: string[] = []

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()

    await app.init()

    const LogMiddlewareRef = async () => {
      return {
        default: class LogMiddleware {
          handle(_: HttpContext, next: NextFn) {
            stack.push('fn1')
            return next()
          }
        },
      }
    }

    class LogMiddleware2 {
      handle(_: HttpContext, next: NextFn) {
        stack.push('fn2')
        return next()
      }
    }

    server.use([
      LogMiddlewareRef,
      async () => {
        return {
          default: LogMiddleware2,
        }
      },
    ])

    await server.boot()
    assert.containsSubset(server.getMiddlewareList()[0], {
      name: 'LogMiddlewareRef',
      reference: LogMiddlewareRef,
    })
    assert.equal(server.getMiddlewareList()[1].name, '')
    assert.equal(server.getMiddlewareList()[1].reference.name, '')
  })
})

test.group('Server | error handler', () => {
  test('pass server middleware errors to the error handler', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class ErrorHandler {
      report() {}
      toResponse() {
        return 'handled by error handler'
      }

      handle(error: any, { response }: HttpContext) {
        assert.equal(error.message, 'Something went wrong')
        response.status(200).send(this.toResponse())
      }
    }

    class LogMiddleware {
      handle() {
        throw new Error('Something went wrong')
      }
    }

    server.use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
    ])

    server.errorHandler(async () => {
      return {
        default: ErrorHandler,
      }
    })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled by error handler')
  })

  test('pass router middleware errors to the error handler', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class ErrorHandler {
      report() {}
      handle(error: any, { response }: HttpContext) {
        assert.equal(error.message, 'Something went wrong')
        response.status(200).send('handled by error handler')
      }
    }

    class LogMiddleware {
      handle() {
        throw new Error('Something went wrong')
      }
    }

    server.getRouter().use([
      async () => {
        return {
          default: LogMiddleware,
        }
      },
    ])

    server.errorHandler(async () => {
      return {
        default: ErrorHandler,
      }
    })

    server.getRouter().get('/', () => {})
    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled by error handler')
  })

  test('pass named middleware errors to the error handler', async ({ assert }) => {
    class LogMiddleware {
      handle() {
        throw new Error('Something went wrong')
      }
    }

    const namedMiddleware = defineNamedMiddleware({
      auth: async () => {
        return {
          default: LogMiddleware,
        }
      },
    })

    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))

    await app.init()

    class ErrorHandler {
      report() {}
      handle(error: any, { response }: HttpContext) {
        assert.equal(error.message, 'Something went wrong')
        response.status(200).send('handled by error handler')
      }
    }

    server.errorHandler(async () => {
      return {
        default: ErrorHandler,
      }
    })

    server
      .getRouter()
      .get('/', () => {})
      .middleware(namedMiddleware.auth())

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled by error handler')
  })

  test('pass route handler errors to the error handler', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class ErrorHandler {
      report() {}
      handle(error: any, { response }: HttpContext) {
        assert.equal(error.message, 'Something went wrong')
        response.status(200).send('handled by error handler')
      }
    }

    server.use([])

    server.errorHandler(async () => {
      return {
        default: ErrorHandler,
      }
    })

    server.getRouter().get('/', () => {
      throw new Error('Something went wrong')
    })
    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(200)
    assert.equal(text, 'handled by error handler')
  })

  test('pass route matching errors to the error handler', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class ErrorHandler {
      report() {}
      handle(error: any, { response }: HttpContext) {
        response.status(422).send(`handled by error handler: ${error.message}`)
      }
    }

    server.use([])

    server.errorHandler(async () => {
      return {
        default: ErrorHandler,
      }
    })

    server
      .getRouter()
      .get('/:id', () => 'ok')
      .where('id', {
        match: /.*/,
        cast: () => {
          throw new Error('Invalid id')
        },
      })
    await server.boot()

    const { text } = await supertest(httpServer).get('/1').expect(422)
    assert.equal(text, 'handled by error handler: Invalid id')
  })

  test('report response serialization errors', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])
    server.getRouter().get('/', async ({ response }) => {
      response
        .header('access-control-allow-origin', '*')
        .header('x-frame-options', 'DENY')
        .plainCookie('session', 'abc')

      return {
        toJSON() {
          throw new Error('blowup')
        },
      }
    })

    await server.boot()

    const { text, headers } = await supertest(httpServer).get('/').expect(500)
    assert.equal(text, 'blowup')
    assert.equal(headers['access-control-allow-origin'], '*')
    assert.equal(headers['x-frame-options'], 'DENY')
    assert.isArray(headers['set-cookie'])
  })

  test('recover from invalid response headers', async ({ assert }, value) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const rejections: unknown[] = []
    const httpServer = createServer((req, res) => {
      Promise.resolve(server.handle(req, res)).catch((error) => {
        rejections.push(error)
        res.destroy()
      })
    })
    await app.init()

    server.use([])
    server.getRouter().get('/download', ({ request, response }) => {
      return response
        .header('content-disposition', `attachment; filename="${request.input('name')}"`)
        .send('ok')
    })
    server.getRouter().get('/download-file', ({ request, response }) => {
      response.header('content-disposition', `attachment; filename="${request.input('name')}"`)
      return response.download(fileURLToPath(import.meta.url))
    })
    server.getRouter().get('/stream', ({ request, response }) => {
      response.header('content-disposition', `attachment; filename="${request.input('name')}"`)
      return response.stream(Readable.from(['ok']))
    })
    server.getRouter().get('/no-content', ({ request, response }) => {
      return response
        .status(204)
        .header('content-disposition', `attachment; filename="${request.input('name')}"`)
        .send(null)
    })
    server.getRouter().get('/not-modified', ({ request, response }) => {
      return response
        .status(304)
        .header('content-disposition', `attachment; filename="${request.input('name')}"`)
        .send(null)
    })
    server.getRouter().get('/bad-name', ({ response }) => {
      return response.header('bad header', '').send('ok')
    })
    server.getRouter().get('/mutated-stream', ({ request, response }) => {
      response.header('x-test', ['ok'])
      const values = response.getHeader('x-test')
      if (Array.isArray(values)) {
        values.push(request.input('name'))
      }
      return response.stream(Readable.from(['ok']))
    })
    server.getRouter().get('/mutated-204', ({ request, response }) => {
      response.status(204).header('x-test', ['ok'])
      const values = response.getHeader('x-test')
      if (Array.isArray(values)) {
        values.push(request.input('name'))
      }
      return response.send(null)
    })
    server.getRouter().get('/preserve-cors', ({ request, response }) => {
      return response
        .header('access-control-allow-origin', '*')
        .header('content-disposition', `attachment; filename="${request.input('name')}"`)
        .send('ok')
    })
    server.getRouter().get('/stream-missing-file', ({ request, response }) => {
      response.header('content-disposition', `attachment; filename="${request.input('name')}"`)
      return response.stream(createReadStream('/tmp/nonexistent-adonis-http-server-file-xyz'))
    })
    server.getRouter().get('/stream-destroy-error', ({ request, response }) => {
      response.header('content-disposition', `attachment; filename="${request.input('name')}"`)
      const failingDestroyStream = new Readable({
        read() {},
        destroy(_err, callback) {
          callback(new Error('destroy failed'))
        },
      })
      return response.stream(failingDestroyStream)
    })
    server.getRouter().get('/chunked-stream', ({ request, response }) => {
      response
        .header('transfer-encoding', 'chunked')
        .header('content-disposition', `attachment; filename="${request.input('name')}"`)
      return response.stream(Readable.from(['ok']))
    })
    server.getRouter().get('/mixed-cookies', ({ request, response }) => {
      return response
        .append('set-cookie', 'session=valid')
        .append('set-cookie', `bad=${request.input('name')}`)
        .send('ok')
    })
    server.getRouter().get('/gzip-and-html', ({ request, response }) => {
      return response
        .header('content-encoding', 'gzip')
        .header('content-type', 'text/html; charset=utf-8')
        .header('content-disposition', `attachment; filename="${request.input('name')}"`)
        .send('ok')
    })
    server.getRouter().get('/health', () => 'ok')
    await server.boot()

    for (const path of [
      '/download',
      '/download-file',
      '/stream',
      '/stream-missing-file',
      '/stream-destroy-error',
      '/chunked-stream',
      '/no-content',
      '/not-modified',
      '/mutated-stream',
      '/mutated-204',
    ]) {
      const response = await supertest(httpServer)
        .get(path)
        .query({ name: value })
        .timeout(1000)
        .expect(500)

      assert.equal((response as any).res.statusMessage, 'Internal Server Error')
      assert.isNotEmpty(response.text)
    }

    const corsResponse = await supertest(httpServer)
      .get('/preserve-cors')
      .query({ name: value })
      .timeout(1000)
      .expect(500)
    assert.equal(corsResponse.headers['access-control-allow-origin'], '*')

    const cookiesResponse = await supertest(httpServer)
      .get('/mixed-cookies')
      .query({ name: value })
      .timeout(1000)
      .expect(500)
    assert.deepEqual(cookiesResponse.headers['set-cookie'], ['session=valid'])

    const representationResponse = await supertest(httpServer)
      .get('/gzip-and-html')
      .query({ name: value })
      .timeout(1000)
      .expect(500)
    assert.isUndefined(representationResponse.headers['content-encoding'])
    assert.equal(representationResponse.headers['content-type'], 'text/plain; charset=utf-8')
    assert.isNotEmpty(representationResponse.text)

    const badNameResponse = await supertest(httpServer).get('/bad-name').timeout(1000).expect(500)
    assert.equal((badNameResponse as any).res.statusMessage, 'Internal Server Error')

    const { text } = await supertest(httpServer).get('/health').expect(200)
    assert.equal(text, 'ok')
    assert.deepEqual(rejections, [])
  }).with(['\n', '\r', '\u0000', '\u0001', '\u007f', 'あ.txt'])

  test('recover when fallback serialization fails due to invalid request id or conflicting headers', async ({
    assert,
  }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory()
      .merge({
        app,
        config: {
          generateRequestId: true,
          createRequestId: () => 'bad\nrequest-id',
        },
      })
      .create()
    const rejections: unknown[] = []
    const httpServer = createServer((req, res) => {
      Promise.resolve(server.handle(req, res)).catch((error) => {
        rejections.push(error)
        res.destroy()
      })
    })
    await app.init()

    server.use([])
    server.getRouter().get('/', () => 'ok')
    server.getRouter().get('/strict-cl', ({ response }) => {
      response.response.strictContentLength = true
      response.header('content-length', '99')
      response.relayHeaders()
      return 'ok'
    })
    await server.boot()

    for (const path of ['/', '/strict-cl']) {
      const response = await supertest(httpServer).get(path).timeout(1000).expect(500)
      assert.equal((response as any).res.statusMessage, 'Internal Server Error')
      assert.equal(response.text, 'Internal server error')
    }

    const app2 = new AppFactory().create(BASE_URL, () => {})
    const server2 = new ServerFactory().merge({ app: app2 }).create()
    const httpServer2 = createServer((req, res) => {
      Promise.resolve(server2.handle(req, res)).catch((error) => {
        rejections.push(error)
        res.destroy()
      })
    })
    await app2.init()
    server2.use([])
    server2.getRouter().get('/trailer', ({ response }) => {
      return response.header('trailer', 'x-checksum').send('ok')
    })
    server2.getRouter().get('/trailer-204', ({ response }) => {
      return response.status(204).header('trailer', 'x-checksum').send(null)
    })
    server2.getRouter().get('/trailer-304', ({ response }) => {
      return response.status(304).header('trailer', 'x-checksum').send(null)
    })
    server2.getRouter().get('/stream-err-cb', ({ response }) => {
      const failingStream = new Readable({
        read() {
          this.destroy(new Error('stream boom'))
        },
      })
      return response.stream(failingStream, () => {
        response.header('x-err', 'bad\nvalue')
        return ['failed', 500]
      })
    })
    server2.getRouter().get('/download-err-cb', ({ response }) => {
      return response.download('/tmp/nonexistent-adonis-http-server-file-xyz', false, () => {
        response.header('x-err', 'bad\nvalue')
        return ['failed', 500]
      })
    })
    await server2.boot()

    const trailerResponse = await supertest(httpServer2).get('/trailer').timeout(1000).expect(500)
    assert.equal((trailerResponse as any).res.statusMessage, 'Internal Server Error')
    assert.equal(trailerResponse.text, 'Internal server error')

    for (const path of ['/stream-err-cb', '/download-err-cb']) {
      const res = await supertest(httpServer2).get(path).timeout(1000).expect(500)
      assert.equal((res as any).res.statusMessage, 'Internal Server Error')
      assert.equal(res.text, 'Internal server error')
    }

    await new Promise<void>((resolve) => httpServer2.listen(0, '127.0.0.1', resolve))
    const port = (httpServer2.address() as any).port
    const keepAliveAgent = new Agent({ keepAlive: true })

    try {
      for (const path of ['/trailer-204', '/trailer-304']) {
        const res = await new Promise<{
          statusCode?: number
          statusMessage?: string
          connection?: string
        }>((resolve, reject) => {
          const req = httpGet({ host: '127.0.0.1', port, path, agent: keepAliveAgent }, (r) => {
            r.resume()
            r.on('end', () =>
              resolve({
                statusCode: r.statusCode,
                statusMessage: r.statusMessage,
                connection: r.headers.connection,
              })
            )
          })
          req.setTimeout(1000, () => {
            req.destroy(new Error(`Timeout on ${path}`))
          })
          req.on('error', reject)
        })

        assert.equal(res.statusCode, 500)
        assert.equal(res.statusMessage, 'Internal Server Error')
        assert.equal(res.connection, 'close')
      }
    } finally {
      keepAliveAgent.destroy()
      await new Promise<void>((resolve) => httpServer2.close(() => resolve()))
    }

    assert.deepEqual(rejections, [])
  })

  test('do not reject, hang, or truncate when response fails after headers are already sent', async ({
    assert,
  }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const rejections: unknown[] = []
    const httpServer = createServer((req, res) => {
      Promise.resolve(server.handle(req, res)).catch((error) => {
        rejections.push(error)
        res.destroy()
      })
    })
    await app.init()

    const largeBody = 'a'.repeat(5 * 1024 * 1024)

    server.use([])
    server.getRouter().get('/ended', ({ response }) => {
      return response.header('x-queued', '1').send({
        toJSON() {
          response.response.end('already-sent')
          throw new Error('late failure')
        },
      })
    })
    server.getRouter().get('/large-ended', ({ response }) => {
      return response.send({
        toJSON() {
          response.response.end(largeBody)
          throw new Error('late failure')
        },
      })
    })
    server.getRouter().get('/partial', ({ response }) => {
      return response.send({
        toJSON() {
          response.response.write('partial')
          throw new Error('late failure')
        },
      })
    })
    await server.boot()

    const { text } = await supertest(httpServer).get('/ended').timeout(1000).expect(200)
    assert.equal(text, 'already-sent')

    const largeResponse = await supertest(httpServer).get('/large-ended').timeout(3000).expect(200)
    assert.equal(largeResponse.text.length, largeBody.length)

    let partialError: any
    try {
      await supertest(httpServer).get('/partial').timeout(1000)
    } catch (error) {
      partialError = error
    }
    assert.isDefined(partialError)
    assert.notEqual(partialError.code, 'ECONNABORTED')
    assert.deepEqual(rejections, [])
  })

  test('report when error handler raises exception', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class ErrorHandler {
      report() {}
      handle() {
        throw new Error('Error handler also failed')
      }
    }

    server.use([])
    server.getRouter().get('/', async () => {
      throw new Error('Route failed')
    })

    server.errorHandler(async () => {
      return {
        default: ErrorHandler,
      }
    })

    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(500)
    assert.equal(text, 'Error handler also failed')
  })

  test('await async report before handling error', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    const events: string[] = []

    class ErrorHandler {
      async report() {
        await new Promise((resolve) => setTimeout(resolve, 100))
        events.push('report')
      }
      handle(_error: any, { response }: HttpContext) {
        events.push('handle')
        response.status(200).send('handled')
      }
    }

    server.use([])
    server.getRouter().get('/', async () => {
      throw new Error('Route failed')
    })

    server.errorHandler(async () => {
      return {
        default: ErrorHandler,
      }
    })

    await server.boot()

    await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(events, ['report', 'handle'])
  })

  test('send the response while the exception report is pending', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    let finishReport!: () => void
    const reportIsPending = new Promise<void>((resolve) => {
      finishReport = resolve
    })

    let reported = false

    class TeapotException extends Exception {
      static status = 418
      async report() {
        await reportIsPending
        reported = true
      }
    }

    class AppExceptionHandler extends ExceptionHandler {
      protected debug = false
    }

    server.use([])
    server.getRouter().get('/', async () => {
      throw new TeapotException('Short and stout')
    })
    server.errorHandler(async () => {
      return {
        default: AppExceptionHandler,
      }
    })

    await server.boot()

    const { body } = await supertest(httpServer)
      .get('/')
      .set('accept', 'application/json')
      .expect(418)
    assert.deepEqual(body, { message: 'Short and stout' })
    assert.isFalse(reported)

    finishReport()
    await reportIsPending
    await new Promise((resolve) => setImmediate(resolve))
    assert.isTrue(reported)
  })

  test('send the original response when the exception report throws', async ({ assert }) => {
    const logs: string[] = []
    const logger = new LoggerFactory().pushLogsTo(logs).merge({ enabled: true }).create()
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app, logger }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    class TeapotException extends Exception {
      static status = 418
      report() {
        throw new Error('Reporter is down')
      }
    }

    class AppExceptionHandler extends ExceptionHandler {
      protected debug = false
    }

    server.use([])
    server.getRouter().get('/', async () => {
      throw new TeapotException('Short and stout')
    })
    server.errorHandler(async () => {
      return {
        default: AppExceptionHandler,
      }
    })

    await server.boot()

    const { body } = await supertest(httpServer)
      .get('/')
      .set('accept', 'application/json')
      .expect(418)
    assert.deepEqual(body, { message: 'Short and stout' })

    const parsedLogs = logs.map((line) => {
      const logLine = JSON.parse(line)
      return { message: logLine.msg, level: logLine.level, err: logLine.err }
    })

    assert.lengthOf(parsedLogs, 1)
    assert.equal(parsedLogs[0].message, 'Failed to report exception')
    assert.equal(parsedLogs[0].level, 50)
    assert.equal(parsedLogs[0].err.message, 'Reporter is down')
  })

  test('log the exception report rejection after the response finishes', async ({ assert }) => {
    const logs: string[] = []
    const logger = new LoggerFactory().pushLogsTo(logs).merge({ enabled: true }).create()
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app, logger }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    let failReport!: (error: Error) => void
    const reportIsPending = new Promise<void>((_, reject) => {
      failReport = reject
    })

    class TeapotException extends Exception {
      static status = 418
      async report() {
        await reportIsPending
      }
    }

    class AppExceptionHandler extends ExceptionHandler {
      protected debug = false
    }

    server.use([])
    server.getRouter().get('/', async () => {
      throw new TeapotException('Short and stout')
    })
    server.errorHandler(async () => {
      return {
        default: AppExceptionHandler,
      }
    })

    await server.boot()

    const { body } = await supertest(httpServer)
      .get('/')
      .set('accept', 'application/json')
      .expect(418)
    assert.deepEqual(body, { message: 'Short and stout' })
    assert.lengthOf(logs, 0)

    failReport(new Error('Reporter is down'))
    await new Promise((resolve) => setImmediate(resolve))

    const parsedLogs = logs.map((line) => {
      const logLine = JSON.parse(line)
      return { message: logLine.msg, level: logLine.level, err: logLine.err }
    })

    assert.lengthOf(parsedLogs, 1)
    assert.equal(parsedLogs[0].message, 'Failed to report exception')
    assert.equal(parsedLogs[0].level, 50)
    assert.equal(parsedLogs[0].err.message, 'Reporter is down')
  })
})

test.group('Server', () => {
  test('raise 404 when route is missing', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])
    await server.boot()

    const { text } = await supertest(httpServer).get('/').expect(404)
    assert.equal(text, 'Cannot GET:/')
  })
})

test.group('Server | force content negotiation', () => {
  test('find if the signed url signature is valid', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory().merge({ app }).create()
    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])

    server
      .getRouter()!
      .get('/users/:id', async ({ request }) => {
        return {
          hasValidSignature: request.hasValidSignature(),
        }
      })
      .as('showUser')

    await server.boot()

    /**
     * Make a signed url
     */
    const url = server.getRouter().makeSignedUrl('showUser', [1], {
      qs: { site: 1, db: 'pg', dbUser: 1 },
    })

    const { body } = await supertest(httpServer).get(url).expect(200)
    assert.deepEqual(body, { hasValidSignature: true })
  }).tags(['regression'])

  test('access context from the async local storage', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory()
      .merge({
        app,
        config: {
          useAsyncLocalStorage: true,
        },
      })
      .create()

    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])

    server.getRouter().get('/', async (ctx) => {
      return {
        enabled: HttpContext.usingAsyncLocalStorage,
        get: HttpContext.get() === ctx,
        getOrFail: HttpContext.getOrFail() === ctx,
      }
    })

    await server.boot()

    assert.strictEqual(HttpContext.usingAsyncLocalStorage, true)
    assert.strictEqual(HttpContext.get(), null)
    assert.throws(
      () => HttpContext.getOrFail(),
      'Http context is not available outside of an HTTP request'
    )

    const { body } = await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(body, {
      enabled: true,
      get: true,
      getOrFail: true,
    })
  })

  test('run a callback outside the ALS context', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory()
      .merge({
        app,
        config: {
          useAsyncLocalStorage: true,
        },
      })
      .create()

    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])

    server.getRouter().get('/', async (ctx) => {
      return HttpContext.runOutsideContext(() => {
        return {
          enabled: HttpContext.usingAsyncLocalStorage,
          get: HttpContext.get() === ctx,
        }
      })
    })

    await server.boot()

    const { body } = await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(body, {
      enabled: true,
      get: false,
    })
  })

  test('disallow async local storage access when not enabled', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory()
      .merge({
        app,
        config: {
          useAsyncLocalStorage: false,
        },
      })
      .create()

    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])

    server.getRouter().get('/', async () => {
      return {
        enabled: HttpContext.usingAsyncLocalStorage,
        get: HttpContext.get() === null,
      }
    })

    server.getRouter().get('/fail', async () => {
      return HttpContext.getOrFail()
    })

    await server.boot()

    assert.strictEqual(HttpContext.usingAsyncLocalStorage, false)
    assert.strictEqual(HttpContext.get(), null)
    assert.throws(
      () => HttpContext.getOrFail(),
      'HTTP context is not available. Enable "useAsyncLocalStorage" inside "config/app.ts" file'
    )

    const { body } = await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(body, {
      enabled: false,
      get: true,
    })

    const { text } = await supertest(httpServer).get('/fail').expect(500)
    assert.strictEqual(
      text,
      'HTTP context is not available. Enable "useAsyncLocalStorage" inside "config/app.ts" file'
    )
  })

  test('run a callback outside the ALS context', async ({ assert }) => {
    const app = new AppFactory().create(BASE_URL, () => {})
    const server = new ServerFactory()
      .merge({
        app,
        config: {
          useAsyncLocalStorage: false,
        },
      })
      .create()

    const httpServer = createServer(server.handle.bind(server))
    await app.init()

    server.use([])

    server.getRouter().get('/', async (ctx) => {
      return HttpContext.runOutsideContext(() => {
        return {
          enabled: HttpContext.usingAsyncLocalStorage,
          get: HttpContext.get() === ctx,
        }
      })
    })

    await server.boot()

    const { body } = await supertest(httpServer).get('/').expect(200)
    assert.deepEqual(body, {
      enabled: false,
      get: false,
    })
  })
})

test.group('Server | Pipeline', () => {
  test('execute middleware pipeline', async ({ assert }) => {
    const stack: string[] = []
    const app = new AppFactory().create(BASE_URL, () => {})
    await app.init()

    const server = new ServerFactory().merge({ app }).create()

    class MiddlewareOne {
      handle(_: any, next: NextFn) {
        stack.push('middleware one')
        return next()
      }
    }

    class MiddlewareTwo {
      handle(_: any, next: NextFn) {
        stack.push('middleware two')
        return next()
      }
    }

    const req = new IncomingMessage(new Socket())
    const res = new ServerResponse(req)

    const ctx = server.createHttpContext(
      server.createRequest(req, res),
      server.createResponse(req, res),
      app.container.createResolver()
    )

    await server.pipeline([MiddlewareOne, MiddlewareTwo]).run(ctx)
    assert.deepEqual(stack, ['middleware one', 'middleware two'])
  })

  test('run final handler', async ({ assert }) => {
    const stack: string[] = []
    const app = new AppFactory().create(BASE_URL, () => {})
    await app.init()

    const server = new ServerFactory().merge({ app }).create()

    class MiddlewareOne {
      handle(_: any, next: NextFn) {
        stack.push('middleware one')
        return next()
      }
    }

    class MiddlewareTwo {
      handle(_: any, next: NextFn) {
        stack.push('middleware two')
        return next()
      }
    }

    const req = new IncomingMessage(new Socket())
    const res = new ServerResponse(req)

    const ctx = server.createHttpContext(
      server.createRequest(req, res),
      server.createResponse(req, res),
      app.container.createResolver()
    )

    await server
      .pipeline([MiddlewareOne, MiddlewareTwo])
      .finalHandler(async () => {
        stack.push('final handler')
      })
      .run(ctx)

    assert.deepEqual(stack, ['middleware one', 'middleware two', 'final handler'])
  })

  test('run error handler when error is thrown', async ({ assert }) => {
    const stack: string[] = []
    const app = new AppFactory().create(BASE_URL, () => {})
    await app.init()

    const server = new ServerFactory().merge({ app }).create()

    class MiddlewareOne {
      async handle(_: any, next: NextFn) {
        stack.push('middleware one')
        await next()
        stack.push('upstream middleware one')
      }
    }

    class MiddlewareTwo {
      handle(_: any, __: NextFn) {
        stack.push('middleware two')
        throw new Error('Fail')
      }
    }

    const req = new IncomingMessage(new Socket())
    const res = new ServerResponse(req)

    const ctx = server.createHttpContext(
      server.createRequest(req, res),
      server.createResponse(req, res),
      app.container.createResolver()
    )

    await server
      .pipeline([MiddlewareOne, MiddlewareTwo])
      .finalHandler(async () => {
        stack.push('final handler')
      })
      .errorHandler(async () => {
        stack.push('error handler')
      })
      .run(ctx)

    assert.deepEqual(stack, [
      'middleware one',
      'middleware two',
      'error handler',
      'upstream middleware one',
    ])
  })
})
