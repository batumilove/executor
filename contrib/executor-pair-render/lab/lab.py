"""Loopback-only browser fixtures for Executor 2.0.0-beta.90. No production requests."""
import http.server, urllib.request, urllib.parse, json, threading, time, re, functools
from pathlib import Path
BASE='http://127.0.0.1:49317'
ADDR=('127.0.0.1',49318)
case='normal'
@functools.lru_cache(maxsize=200)
def asset(path):
    assert re.fullmatch(r'/assets/[a-zA-Z0-9_.-]+|/favicon.png',path)
    with urllib.request.urlopen(BASE+path,timeout=10) as r:
        return r.read(),r.headers['Content-Type']
class Server(http.server.ThreadingHTTPServer):
    request_queue_size=100
class App(http.server.BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def send(self,body,typ='application/json',code=200):
        if isinstance(body,str):body=body.encode()
        self.send_response(code)
        self.send_header('Content-Type',typ)
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        try:self.wfile.write(body)
        except (BrokenPipeError,ConnectionResetError):pass
    def do_GET(self):
        global case
        u=urllib.parse.urlsplit(self.path)
        if self.headers.get('Host')!='127.0.0.1:49318':return self.send('{}',code=400)
        if u.path=='/test':return self.send(Path('test.html').read_bytes(),'text/html')
        if u.path=='/':
            case=urllib.parse.parse_qs(u.query).get('case',['normal'])[0]
            with urllib.request.urlopen(BASE+'/?mobile=2132',timeout=10) as r: html=r.read()
            assert b'authenticated:!1' in html
            if case=='html':time.sleep(4)
            if case=='nonblocking':
                source = Path('../main.go').read_text()
                tag, replacement = [re.search('const ' + key + ' = `([^`]+)`', source)[1].encode()
                                    for key in ('tag','fallback')]
                assert html.count(tag)==1
                html=html.replace(tag,replacement,1)
            return self.send(html,'text/html; charset=utf-8')
        if u.path=='/auth/session':return self.send('{"authenticated":false}')
        if re.fullmatch(r'/assets/[a-zA-Z0-9_.-]+|/favicon.png',u.path):
            if (case in ('css','nonblocking') and u.path.endswith('.css')) or (case=='js' and '/index-' in u.path):time.sleep(4)
            try:return self.send(*asset(u.path))
            except Exception:return self.send('{}',code=404)
        return self.send('{}',code=404)
    def do_POST(self):
        # Deliberately never read, persist, or forward any submitted content.
        if self.path=='/auth/exchange':
            if case=='exchange':time.sleep(4)
            return self.send('{"error":"expired test fixture"}',code=401)
        return self.send('{}',code=404)
if __name__=='__main__':Server(ADDR,App).serve_forever()
