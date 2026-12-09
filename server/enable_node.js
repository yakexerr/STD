'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const idArg = process.argv.find(a => a.startsWith('--id=')) || process.argv[process.argv.indexOf('--id') + 1];
if (!idArg) { console.error('Укажите ID: node enable_node.js --id node3'); process.exit(1); }

const envId = idArg.replace('node-', 'node');     
const nodeId = idArg.startsWith('node-') ? idArg : `node-${idArg.replace('node', '')}`;
const ROOT = path.join(__dirname, '..');
const envFile = path.join(ROOT, `.env.${envId}`);
const logDir = path.join(ROOT, 'logs');
const logPath = path.join(logDir, `${nodeId}.log`);

if (!fs.existsSync(envFile)) { console.error(`❌ Файл конфигурации ${envFile} не найден.`); process.exit(1); }

const envVars = { ...process.env };
fs.readFileSync(envFile, 'utf8').split('\n').forEach(line => {
    const [key, ...valueParts] = line.split('=');
    if (key && valueParts.length > 0) envVars[key.trim()] = valueParts.join('=').trim();
});

const port = envVars.PORT;
const nodeUrl = `http://localhost:${port}`;
const leaderUrl = envVars.LEADER_URL;

async function main() {
    // 0. ПРОВЕРКА: не запущен ли уже этот порт (только LISTENING)
    try {
        // Фильтруем по LISTENING, чтобы не реагировать на TIME_WAIT
        const stdout = execSync(`netstat -ano | findstr :${port} | findstr LISTENING`).toString();
        if (stdout.trim()) {
            console.error(`❌ ОШИБКА: Нода ${nodeId} уже запущена (порт ${port} занят).`);
            process.exit(1);
        }
    } catch (e) {} // Если порт пуст, ошибка игнорируется

    // 1. Уведомляем Лидера
    if (leaderUrl && envVars.NODE_ID !== 'node1') {
        try {
            console.log(`[enable_node] Отправляем запрос Лидеру (${leaderUrl}) о добавлении...`);
            const res = await fetch(`${leaderUrl}/api/node/add-peer`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-network-token': envVars.NETWORK_TOKEN || '' },
                body: JSON.stringify({ id: envId, url: nodeUrl })
            });
            const data = await res.json();
            if (res.ok) console.log(`✅ Лидер принял ноду. Новый кворум: ${data.quorum}`);
        } catch (err) {
            console.error(`❌ Не удалось связаться с Лидером: ${err.message}`);
        }
    }

    // 2. Создаем config.json, если его нет
    const configDir = path.join(ROOT, 'data', nodeId);
    const configFile = path.join(configDir, 'config.json');
    if (!fs.existsSync(configFile)) {
        fs.mkdirSync(configDir, { recursive: true });
        const peers = (envVars.PEERS || '').split(',').filter(Boolean);
        const fileConfig = {
            nodeId: nodeId,
            role: envVars.ROLE || 'validator',
            port: parseInt(port, 10),
            quorum: parseInt(envVars.QUORUM, 10) || 2,
            leaderUrl: leaderUrl,
            nodes: envVars.ROLE === 'leader' ? peers.map((url, i) => ({ id: `node-${i + 2}`, url })) : undefined
        };
        fs.writeFileSync(configFile, JSON.stringify(fileConfig, null, 2), 'utf8');
    }

    // 3. Пишем в лог
    fs.appendFileSync(logPath, `\n[system] === Нода ${envId} была ВКЛЮЧЕНА ВРУЧНУЮ: ${new Date().toISOString()} ===\n`);
    const logFd = fs.openSync(logPath, 'a');
    const serverEntry = path.join(__dirname, 'server.js');

    // 4. Запускаем
    console.log(`[enable_node] Запускаем ${envId} на порту ${port}...`);
    const child = spawn(process.execPath, [serverEntry], {
        cwd: __dirname,
        env: envVars,
        stdio: ['ignore', logFd, logFd],
        detached: true 
    });
    child.unref();
    
    console.log(`✅ Нода ${envId} запущена в фоне.`);
}
main();