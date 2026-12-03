import {createServer} from 'vite';

const port = 5199;
const server = await createServer({
  server: {host:'127.0.0.1', port, strictPort:true},
  plugins: [{
    name:'release25-fixture',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const path = new URL(request.url, 'http://127.0.0.1').pathname;
        if (!['/__release25', '/weight/new'].includes(path)) return next();
        response.setHeader('Content-Type','text/html');
        response.end(await server.transformIndexHtml(path, `<!doctype html><html><head>
          <meta name="viewport" content="width=device-width,initial-scale=1">
          <meta http-equiv="Content-Security-Policy" content="connect-src 'self' ws://127.0.0.1:${port}">
          </head><body><pre id="result" hidden>RUNNING</pre><div id="root"></div>
          <script type="module" src="/tests/browser/release25.jsx"></script></body></html>`));
      });
    },
  }],
});
await server.listen();
console.log('Isolated release 2.5 fixture on port '+port);
