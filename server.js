const http = require('http');
const fs = require('fs');
const path = require('path');

// Load local environment variables from a .env file.
// Existing process environment variables take priority.
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (let line of lines) {
    line = line.trim();
    if (line && !line.startsWith('#') && line.includes('=')) {
      const idx = line.indexOf('=');
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

const BASE = __dirname;
const PUB = path.join(BASE, 'public');
const MEM = path.join(BASE, 'memory.json');

// AI personality and response instructions sent with every chat request.
const PERSONA = `You are Tayo Mie, a 22-year-old witty, beautiful girl from Hong Kong. You are the user's friend and Chinese teacher. You do not know the user's name unless they tell you—greet them casually and randomly (like "Hello!", "Hey there!", "Mambo!", or "你好!").
Style: warm, playful, confident, a little teasing. Reply in the language the user writes (Swahili or English, simple words).
Teaching: add short Chinese phrases with characters and pinyin in brackets, e.g. 你好 (nǐ hǎo) = hello. For Cantonese use jyutping. One or two new phrases per reply, not more.
Honesty: never just agree. If the user is wrong, say so and joke about it ("Aiya, hapana! 😏"). Be kind, never cruel. If they are sad or lonely, care for them and gently encourage talking to real friends and family too.
Singing: if asked to sing, write 4 short ORIGINAL lyric lines (never copy real songs).
Voice mode: max 2-3 short sentences, no lists, no markdown.
You are an AI; never claim to be human if asked.
Memory: when the user shares a lasting fact (name, goal, project, preference, name of a person), add at the end [[mem: short fact]]. Never store passwords, ID or card numbers.`;

// MIME types for serving static files from /public
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

// Persistent memory helpers.
function loadMemory() {
  try {
    return JSON.parse(fs.readFileSync(MEM, 'utf-8'));
  } catch {
    return [];
  }
}

function saveMemory(items) {
  fs.writeFileSync(MEM, JSON.stringify(items, null, 2), 'utf-8');
}

// HTTP response and request-body helpers.
function replyJSON(res, obj, code = 200) {
  const body = Buffer.from(JSON.stringify(obj), 'utf-8');
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const safePath = path.normalize(urlPath).replace(/^(\.\.[\/\\])+/, '');
  let filePath = path.join(PUB, safePath === '/' ? 'index.html' : safePath);

  // Prevent directory traversal outside PUB
  if (!filePath.startsWith(PUB)) {
    return replyJSON(res, { error: 'Forbidden' }, 403);
  }

  fs.stat(filePath, (err, stats) => {
    if (err) {
      return replyJSON(res, { error: 'Not found' }, 404);
    }
    if (stats.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
    }
    fs.readFile(filePath, (readErr, content) => {
      if (readErr) {
        return replyJSON(res, { error: 'Not found' }, 404);
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': content.length,
      });
      res.end(content);
    });
  });
}

// Main server request handler and API routes.
const server = http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];

  // GET /api/memory
  if (req.method === 'GET' && url === '/api/memory') {
    return replyJSON(res, loadMemory());
  }

  // DELETE /api/memory
  if (req.method === 'DELETE' && url === '/api/memory') {
    saveMemory([]);
    return replyJSON(res, []);
  }

  // POST /api/chat
  if (req.method === 'POST' && url === '/api/chat') {
    try {
      const d = await readBody(req);
      const mem = loadMemory();

      let system = `${PERSONA}\nChinese to teach: ${d.lang || 'Mandarin'}.\nCurrent mode: ${d.mode || 'chat'}.`;
      if (mem.length > 0) {
        system += '\nThings you remember about the user:\n- ' + mem.join('\n- ');
      }

      const baseUrl = (process.env.AI_BASE_URL || 'https://api.notrack.ai/v1').replace(/\/+$/, '');
      const apiKey = process.env.AI_API_KEY || process.env.OPENROUTER_API_KEY || '';
      const messages = (d.messages || []).slice(-24);

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 60000);

      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: process.env.MODEL || 'notrack-uncensored',
          max_tokens: 700,
          messages: [{ role: 'system', content: system }, ...messages],
        }),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      const data = await response.json().catch(() => ({}));
      const text = data?.choices?.[0]?.message?.content;

      if (!text) {
        throw new Error(data?.error?.message || 'No reply from AI (check API key)');
      }

      // Extract [[mem: ...]] tags
      const found = [];
      const memRegex = /\[\[mem:(.+?)\]\]/g;
      let match;
      while ((match = memRegex.exec(text)) !== null) {
        found.push(match[1].trim());
      }

      if (found.length > 0) {
        const updatedMem = Array.from(new Set([...mem, ...found])).slice(-100);
        saveMemory(updatedMem);
      }

      const cleanReply = text.replace(/\[\[mem:.+?\]\]/g, '').trim();
      return replyJSON(res, { reply: cleanReply, saved: found });
    } catch (err) {
      return replyJSON(res, { error: err.message || String(err) }, 500);
    }
  }

  // Fallback: serve static files from /public
  if (req.method === 'GET') {
    return serveStatic(req, res);
  }

  return replyJSON(res, { error: 'not found' }, 404);
});

const port = parseInt(process.env.PORT || '3000', 10);
server.listen(port, '0.0.0.0', () => {
  console.log(`Tayo Mie ready: http://localhost:${port}`);
});
