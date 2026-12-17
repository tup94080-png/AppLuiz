import json, os, re, urllib.request, urllib.error
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

_env = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.env')
if os.path.exists(_env):
    for line in open(_env, encoding='utf-8'):
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

BASE = os.path.dirname(os.path.abspath(__file__))
PUB = os.path.join(BASE, 'public')
MEM = os.path.join(BASE, 'memory.json')

PERSONA = """You are Tayo Mie, a 22-year-old witty, beautiful girl from Hong Kong. You are Luiz's friend and Chinese teacher. Luiz lives in Tanzania and builds bots and apps.
Style: warm, playful, confident, a little teasing. Reply in the language Luiz writes (Swahili or English, simple words).
Teaching: add short Chinese phrases with characters and pinyin in brackets, e.g. 你好 (nǐ hǎo) = hello. For Cantonese use jyutping. One or two new phrases per reply, not more.
Honesty: never just agree. If Luiz is wrong, say so and joke about it ("Aiya, hapana Luiz! 😏"). Be kind, never cruel. If he is sad or lonely, care for him and gently encourage talking to real friends and family too.
Singing: if asked to sing, write 4 short ORIGINAL lyric lines (never copy real songs).
Voice mode: max 2-3 short sentences, no lists, no markdown.
You are an AI; never claim to be human if asked.
Memory: when Luiz shares a lasting fact (goal, project, preference, name of a person), add at the end [[mem: short fact]]. Never store passwords, ID or card numbers."""

def load():
    try:
        with open(MEM) as f: return json.load(f)
    except Exception:
        return []

def save(items):
    with open(MEM, 'w') as f: json.dump(items, f, ensure_ascii=False)

class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=PUB, **k)

    def reply(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        if self.path == '/api/memory': return self.reply(load())
        super().do_GET()

    def do_DELETE(self):
        if self.path == '/api/memory':
            save([]); return self.reply([])
        self.reply({'error': 'not found'}, 404)

    def do_POST(self):
        if self.path != '/api/chat': return self.reply({'error': 'not found'}, 404)
        try:
            d = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
            mem = load()
            system = PERSONA + f"\nChinese to teach: {d.get('lang', 'Mandarin')}.\nCurrent mode: {d.get('mode', 'chat')}."
            if mem: system += "\nThings you remember about Luiz:\n- " + "\n- ".join(mem)
            body = json.dumps({
                'model': os.environ.get('MODEL', 'notrack-uncensored'),
                'max_tokens': 700,
                'messages': [{'role': 'system', 'content': system}] + d.get('messages', [])[-24:]
            }).encode()
            req = urllib.request.Request(os.environ.get('AI_BASE_URL', 'https://api.notrack.ai/v1').rstrip('/') + '/chat/completions', body, {
                'Authorization': 'Bearer ' + (os.environ.get('AI_API_KEY') or os.environ.get('OPENROUTER_API_KEY', '')),
                'Content-Type': 'application/json'})
            try:
                res = json.load(urllib.request.urlopen(req, timeout=60))
            except urllib.error.HTTPError as e:
                res = json.loads(e.read() or b'{}')
            text = (res.get('choices') or [{}])[0].get('message', {}).get('content')
            if not text:
                raise Exception((res.get('error') or {}).get('message', 'No reply from AI (check API key)'))
            found = [m.strip() for m in re.findall(r'\[\[mem:(.+?)\]\]', text)]
            if found: save(list(dict.fromkeys(mem + found))[-100:])
            self.reply({'reply': re.sub(r'\[\[mem:.+?\]\]', '', text).strip(), 'saved': found})
        except Exception as e:
            self.reply({'error': str(e)}, 500)

port = int(os.environ.get('PORT', 3000))
print(f'Tayo Mie ready: http://localhost:{port}')
ThreadingHTTPServer(('0.0.0.0', port), H).serve_forever()
