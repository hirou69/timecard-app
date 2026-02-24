const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;

// ===== Storage Backend =====
// If DATABASE_URL is set, use PostgreSQL; otherwise, use JSON files (local dev)

let storage;

if (DATABASE_URL) {
    // --- PostgreSQL Backend ---
    const { Pool } = require('pg');
    const pool = new Pool({
        connectionString: DATABASE_URL,
        ssl: { rejectUnauthorized: false }
    });

    async function initDB() {
        await pool.query(`
      CREATE TABLE IF NOT EXISTS app_data (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL DEFAULT '{}'::jsonb
      )
    `);
        console.log('  📦 PostgreSQL 接続完了');
    }
    initDB().catch(err => console.error('DB init failed:', err.message));

    storage = {
        async read(key, defaultValue) {
            try {
                const result = await pool.query('SELECT value FROM app_data WHERE key = $1', [key]);
                if (result.rows.length > 0) return result.rows[0].value;
            } catch (e) {
                console.warn(`DB read error for ${key}:`, e.message);
            }
            return defaultValue;
        },
        async write(key, data) {
            await pool.query(
                `INSERT INTO app_data (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = $2`,
                [key, JSON.stringify(data)]
            );
        }
    };
} else {
    // --- JSON File Backend (local development) ---
    const DATA_DIR = path.join(__dirname, 'data');
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

    function readJSON(filePath, defaultValue) {
        try {
            if (fs.existsSync(filePath)) {
                return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
            }
        } catch (e) {
            console.warn(`Failed to read ${filePath}:`, e.message);
        }
        return defaultValue;
    }

    function writeJSON(filePath, data) {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
    }

    const dataFile = (key) => path.join(DATA_DIR, `${key}.json`);

    storage = {
        async read(key, defaultValue) {
            return readJSON(dataFile(key), defaultValue);
        },
        async write(key, data) {
            writeJSON(dataFile(key), data);
        }
    };

    console.log('  📁 ローカルJSONファイルモードで起動');
}

// Middleware
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public'), {
    index: 'index.html',
    extensions: ['html', 'css', 'js']
}));

// ===== API Routes =====

// --- Users ---
// GET /api/users - 全ユーザー取得
app.get('/api/users', async (req, res) => {
    try {
        const users = await storage.read('users', {});
        res.json(users);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/users - ユーザー登録
app.post('/api/users', async (req, res) => {
    try {
        const { userId, name } = req.body;
        if (!userId || !name) {
            return res.status(400).json({ error: 'userId and name are required' });
        }
        const users = await storage.read('users', {});
        users[userId] = name;
        await storage.write('users', users);
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- Records ---
// GET /api/records - 打刻記録取得
app.get('/api/records', async (req, res) => {
    try {
        const records = await storage.read('records', []);
        res.json(records);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// POST /api/records - 打刻記録の追加・更新
app.post('/api/records', async (req, res) => {
    try {
        const { userId, type } = req.body; // type: 'clockin' or 'clockout'
        if (!userId || !type) {
            return res.status(400).json({ error: 'userId and type are required' });
        }

        const now = new Date();
        const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        const timeStr = now.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tokyo' });

        const records = await storage.read('records', []);
        let existingRecord = records.find(r => r.userId === userId && r.date === dateStr);

        if (existingRecord) {
            if (type === 'clockin') {
                existingRecord.clockIn = timeStr;
            } else {
                existingRecord.clockOut = timeStr;
            }
        } else {
            records.push({
                id: Date.now().toString(),
                userId,
                date: dateStr,
                clockIn: type === 'clockin' ? timeStr : '',
                clockOut: type === 'clockout' ? timeStr : '',
            });
        }

        await storage.write('records', records);
        res.json({ ok: true, time: timeStr, date: dateStr });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// PUT /api/records/:id - 記録編集
app.put('/api/records/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { clockIn, clockOut } = req.body;
        const records = await storage.read('records', []);
        const record = records.find(r => r.id === id);
        if (!record) {
            return res.status(404).json({ error: 'Record not found' });
        }
        if (clockIn !== undefined) record.clockIn = clockIn;
        if (clockOut !== undefined) record.clockOut = clockOut;
        await storage.write('records', records);
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// DELETE /api/records/:id - 記録削除
app.delete('/api/records/:id', async (req, res) => {
    try {
        const { id } = req.params;
        let records = await storage.read('records', []);
        records = records.filter(r => r.id !== id);
        await storage.write('records', records);
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- Settings ---
// GET /api/settings - 設定取得
app.get('/api/settings', async (req, res) => {
    try {
        const settings = await storage.read('settings', { shiftUrl: '' });
        res.json(settings);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// PUT /api/settings - 設定更新
app.put('/api/settings', async (req, res) => {
    try {
        const settings = req.body;
        await storage.write('settings', settings);
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Start server
app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n  ✨ タイムカード打刻くん サーバー起動`);
    console.log(`  ────────────────────────────`);
    console.log(`  ローカル:   http://localhost:${PORT}`);

    const os = require('os');
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                console.log(`  ネットワーク: http://${iface.address}:${PORT}`);
            }
        }
    }
    console.log(`  ────────────────────────────\n`);
});
