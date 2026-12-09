'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const idArg = process.argv.find(a => a.startsWith('--id=')) || process.argv[process.argv.indexOf('--id') + 1];
if (!idArg) { console.error('Укажите ID: node disable_node.js --id node3'); process.exit(1); }

const envId = idArg.replace('node-', 'node');     
const nodeId = idArg.startsWith('node-') ? idArg : `node-${idArg.replace('node', '')}`;
const ROOT = path.join(__dirname, '..');
const envFile = path.join(ROOT, `.env.${envId}`);
const logPath = path.join(ROOT, 'logs', `${nodeId}.log`);

if (!fs.existsSync(envFile)) { console.error(`❌ Файл ${envFile} не найден.`); process.exit(1); }

const envVars = { ...process.env };
fs.readFileSync(envFile, 'utf8').split('\n').forEach(line => {
    const [key, ...valueParts] = line.split('=');
    if (key && valueParts.length > 0) envVars[key.trim()] = valueParts.join('=').trim();
});

const port = envVars.PORT;
const nodeUrl = `http://localhost:${port}`;
const leaderUrl = envVars.LEADER_URL;

async function main() {
    // 1. Уведомляем Лидера
    if (leaderUrl && envVars.NODE_ID !== 'node1') {
        try {
            console.log(`[disable_node] Уведомляем Лидера (${leaderUrl}) об отключении...`);
            const res = await fetch(`${leaderUrl}/api/node/remove-peer`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-network-token': envVars.NETWORK_TOKEN || '' },
                body: JSON.stringify({ id: envId, url: nodeUrl })
            });
            const data = await res.json();
            if (res.ok) console.log(`✅ Лидер удалил ноду. Новый кворум: ${data.quorum}`);
        } catch (err) {
            console.error(`❌ Не удалось связаться с Лидером: ${err.message}`);
        }
    }

    // 2. Пишем в лог
    try {
        if (fs.existsSync(logPath)) {
            fs.appendFileSync(logPath, `\n[system] === Нода ${envId} была ОТКЛЮЧЕНА ВРУЧНУЮ: ${new Date().toISOString()} ===\n`);
        }
    } catch (e) {}

    // 3. Убиваем процесс
    console.log(`[disable_node] Ищем процесс на порту ${port}...`);
    try {
        if (process.platform === 'win32') {
            // Ищем только LISTENING процессы
            const stdout = execSync(`netstat -ano | findstr :${port} | findstr LISTENING`).toString();
            const pids = new Set(stdout.trim().split('\n').map(line => line.trim().split(/\s+/).pop()).filter(pid => pid && pid !== '0'));
            
            if (pids.size === 0) { 
                console.log(`[disable_node] Нода ${envId} уже выключена.`); 
                return; 
            }
            pids.forEach(pid => execSync(`taskkill /F /PID ${pid}`));
        } else {
            execSync(`lsof -t -i:${port} | xargs kill -9`);
        }
        console.log(`✅ Нода ${envId} успешно отключена.`);
    } catch (error) {
        console.error(`❌ Не удалось отключить ноду (возможно, она уже выключена).`);
    }

    // 4. Пауза для освобождения порта
    await new Promise(r => setTimeout(r, 1000));
}
main();