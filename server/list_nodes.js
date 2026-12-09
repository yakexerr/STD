'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

async function main() {
    // Ищем все файлы .env.node1, .env.node2 и т.д.
    const envFiles = fs.readdirSync(ROOT).filter(f => f.startsWith('.env.node'));

    if (envFiles.length === 0) {
        console.log('Файлы конфигурации .env.node* не найдены. Запустите сеть.');
        return;
    }

    const nodes = [];
    for (const file of envFiles) {
        const envPath = path.join(ROOT, file);
        const content = fs.readFileSync(envPath, 'utf8');
        
        const portMatch = content.match(/PORT=(\d+)/);
        const tokenMatch = content.match(/NETWORK_TOKEN=(.*)/);
        const roleMatch = content.match(/ROLE=(.*)/);
        const idMatch = content.match(/NODE_ID=(.*)/);

        if (portMatch && idMatch) {
            nodes.push({
                id: idMatch[1].trim(), // node1, node2...
                displayName: idMatch[1].trim().replace('node', 'node-'),
                role: roleMatch ? roleMatch[1].trim() : 'validator',
                port: portMatch[1].trim(),
                token: tokenMatch ? tokenMatch[1].trim() : ''
            });
        }
    }

    // Сортируем по порту для красивого вывода
    nodes.sort((a, b) => a.port - b.port);

    console.log('\n=== СТАТУС СЕТИ ===');
    for (const node of nodes) {
        let status = '❌ OFFLINE';
        try {
            const res = await fetch(`http://localhost:${node.port}/api/node/info`, { 
                signal: AbortSignal.timeout(1500),
                headers: { 'x-network-token': node.token }
            });
            if (res.ok) status = '✅ ONLINE';
        } catch (e) {}
        console.log(`[${node.displayName}] Роль: ${node.role.padEnd(9)} | Порт: ${node.port} | ${status}`);
    }
    console.log('===================\n');
}
main();