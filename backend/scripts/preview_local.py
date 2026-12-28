#!/usr/bin/env python3
"""Local preview of knite.in on your own computer. Needs only Python 3.

    python3 backend/scripts/preview_local.py      (from the knite-platform folder)
    then open http://localhost:4000

Server-built pages come from preview-build/ (made by preview-build.js).
Everything else is served from frontend/. Read-only /api/ calls are passed to
https://knite.in; forms and orders are switched off.
"""
import http.server, json, os, socketserver, sys, urllib.parse, urllib.request, webbrowser, threading

PORT = int(os.environ.get('PORT', 4000))
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
FRONT = os.path.join(ROOT, 'frontend')
BUILD = os.path.join(ROOT, 'preview-build')
TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
         '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
         '.ico': 'image/x-icon', '.xml': 'application/xml', '.txt': 'text/plain', '.webmanifest': 'application/manifest+json'}


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def send_file(self, path, code=200):
        with open(path, 'rb') as fh:
            data = fh.read()
        self.send_response(code)
        self.send_header('Content-Type', TYPES.get(os.path.splitext(path)[1], 'application/octet-stream'))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, code, body):
        data = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        if self.path == '/api/shop/cart/validate':
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
            with open(os.path.join(ROOT, 'backend', 'scripts', 'amazon-sync-products.json'), encoding='utf-8') as fh:
                src = json.load(fh)
            known = {x['slug']: x for x in src['update'] + src['insert']}
            items = [dict(slug=i['slug'], name=known[i['slug']]['name'], sku='', in_stock=True, unit_price=known[i['slug']]['selling_price'],
                          quantity=i['quantity'], line_total=float(known[i['slug']]['selling_price']) * i['quantity']) for i in body.get('items', []) if i.get('slug') in known]
            total = sum(i['line_total'] for i in items)
            return self.send_json(200, json.dumps(dict(items=items, subtotal=round(total / 1.18, 2), tax=round(total - total / 1.18, 2), shipping=0, total=total)))
        self.send_json(503, '{"ok":false,"error":"Local preview: forms and orders are switched off."}')
    do_PUT = do_PATCH = do_DELETE = do_POST

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        p = urllib.parse.unquote(u.path)
        q = urllib.parse.parse_qs(u.query)
        if p.startswith('/api/'):
            try:
                req = urllib.request.Request('https://knite.in' + self.path, headers={'User-Agent': 'knite-local-preview'})
                with urllib.request.urlopen(req, timeout=15) as r:
                    return self.send_json(r.status, r.read().decode('utf-8', 'replace'))
            except urllib.error.HTTPError as e:
                return self.send_json(e.code, e.read().decode('utf-8', 'replace'))
            except Exception:
                return self.send_json(502, '{"ok":false,"error":"knite.in unreachable"}')
        if p in ('/', '/index', '/index.html'):
            return self.send_file(os.path.join(BUILD, 'index.html'))
        page = os.path.join(BUILD, 'pages', os.path.basename(p.replace('.html', '')) + '.html')
        if p.count('/') == 1 and os.path.isfile(page):
            return self.send_file(page)
        if p == '/product.html':
            slug = (q.get('slug') or [''])[0]
            f = os.path.join(BUILD, 'product', os.path.basename(slug) + '.html')
            return self.send_file(f) if os.path.isfile(f) else self.send_file(os.path.join(FRONT, '404.html'), 404)
        if p.startswith('/blog/') and p.endswith('.html'):
            f = os.path.join(BUILD, 'blog', os.path.basename(p))
            if os.path.isfile(f):
                return self.send_file(f)
        rel = p.lstrip('/') or 'index.html'
        f = os.path.normpath(os.path.join(FRONT, rel))
        if not f.startswith(FRONT):
            return self.send_json(403, '{"error":"forbidden"}')
        if not os.path.isfile(f) and os.path.isfile(f + '.html'):
            f += '.html'
        if os.path.isfile(f):
            return self.send_file(f)
        return self.send_file(os.path.join(FRONT, '404.html'), 404)


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == '__main__':
    if not os.path.isfile(os.path.join(BUILD, 'index.html')):
        sys.exit('preview-build/ is missing. Ask Claude to rebuild the preview pages.')
    try:
        srv = Server(('127.0.0.1', PORT), Handler)
    except OSError:
        print(f'Port {PORT} is busy: the preview may already be running. Opening it.')
        webbrowser.open(f'http://localhost:{PORT}')
        sys.exit(0)
    print(f'\n  KNITE local preview running: http://localhost:{PORT}\n  Close this window (or press Ctrl+C) to stop.\n')
    threading.Timer(1.0, lambda: webbrowser.open(f'http://localhost:{PORT}')).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
