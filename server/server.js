'use strict';
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const axios = require('axios'); 
const config = require('./config');
const { Blockchain } = require('../blockchain/blockchain');
const SyncService = require('./services/syncService');
const syncRoutes = require('./routes/sync');
const eventService = require('./services/eventService');

// --- Сервисы консенсуса ---
const ConsensusService = require('./services/consensusService');
const consensusRoutes = require('./routes/consensus');

// --- Роуты и P2P ---
const authRoutes = require('./routes/auth');
const documentsRoutes = require('./routes/documents');
const validationRoutes = require('./routes/validation');
const nodeRoutes = require('./routes/node');
const p2pService = require('./services/p2pService');

const app = express();

// Middleware
app.use(cors());
app.use(express.json());

// Создаем директорию для загрузок
if (!fs.existsSync(config.UPLOADS_DIR)) {
    fs.mkdirSync(config.UPLOADS_DIR, { recursive: true });
}

// Инициализируем блокчейн
const blockchainPath = path.resolve(__dirname, '..', config.BLOCKCHAIN_FILE);
const blockchain = new Blockchain(blockchainPath);
app.set('blockchain', blockchain);

// Инициализируем сервис консенсуса
const consensusService = new ConsensusService(blockchain);
app.set('consensusService', consensusService); 
const syncService = new SyncService(blockchain);
app.use('/api/internal/sync', syncRoutes(syncService, blockchain));
consensusService.syncService = syncService;

// Подключаем роуты
app.use('/api/internal/consensus', consensusRoutes(consensusService));
app.use('/api/auth', authRoutes);
app.use('/api/documents', documentsRoutes);
app.use('/api/validation', validationRoutes);
app.use('/api/node', nodeRoutes);

app.get('/api/status', async (req, res) => {
    try {
        const status = await p2pService.getNetworkStatus(blockchain);
        res.status(200).json(status);
    } catch (error) {
        res.status(500).json({ error: error.message || 'Internal server error' });
    }
});

// --- ЕДИНСТВЕННЫЙ ЗАПУСК СЕРВЕРА И СИНХРОНИЗАЦИЯ ---
const server = app.listen(config.PORT, () => {
    console.log(`\n[${config.NODE_ID}] Server is running on port ${config.PORT} as ${config.ROLE}`);
    
   // --- ЗАПУСК НОВОЙ СИНХРОНИЗАЦИИ ПО ТЗ ---
    setTimeout(() => {
        syncService.startSync();
    }, 2000);
});

// Обработка ошибки, если порт реально занят
server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
        console.error(`\n❌ ОШИБКА: Порт ${config.PORT} уже занят! Закройте старые процессы Node.js или поменяйте порт.\n`);
        process.exit(1); 
    } else {
        console.error(`\n❌ ОШИБКА СЕРВЕРА:`, e);
        process.exit(1);
    }
});

// 1. Информация о текущей ноде и пирах
app.get('/api/dashboard/status', async (req, res) => {
    try {
        // 1. Сканируем корень проекта на наличие файлов .env.node*
        const envFiles = fs.readdirSync(path.join(__dirname, '..')).filter(f => f.startsWith('.env.node'));
        
        // 2. Собираем уникальные ноды
        const knownNodes = new Map(); // Используем Map для удаления дубликатов по порту

        for (const file of envFiles) {
            const envPath = path.join(__dirname, '..', file);
            const content = fs.readFileSync(envPath, 'utf8');
            
            const portMatch = content.match(/PORT=(\d+)/);
            const tokenMatch = content.match(/NETWORK_TOKEN=(.*)/);
            const roleMatch = content.match(/ROLE=(.*)/);
            const idMatch = content.match(/NODE_ID=(.*)/);

            if (portMatch && idMatch) {
                const port = parseInt(portMatch[1], 10);
                knownNodes.set(port, {
                    id: idMatch[1].trim(),
                    port: port,
                    role: roleMatch ? roleMatch[1].trim() : 'validator',
                    token: tokenMatch ? tokenMatch[1].trim() : ''
                });
            }
        }

        // 3. Пингуем все найденные ноды
        const peers = [];
        for (const [port, node] of knownNodes.entries()) {
            if (port === config.PORT) continue; // Пропускаем текущую ноду

            let online = false;
            let chainLength = null;
            try {
                const infoRes = await axios.get(`http://localhost:${port}/api/node/info`, { 
                    timeout: 1500, 
                    headers: { 'x-network-token': node.token } 
                });
                online = true;
                chainLength = infoRes.data.chainLength;
            } catch (e) {
                // Нода офлайн
            }

            peers.push({
                id: node.id,
                url: `http://localhost:${port}`,
                online,
                chainLength,
                role: node.role
            });
        }

        // Сортируем по порту для красоты
        peers.sort((a, b) => a.url.localeCompare(b.url));

        // 4. Возвращаем статус текущей ноды и список всех остальных
        res.status(200).json({
            currentNodeId: config.NODE_ID,
            role: config.ROLE,
            chainLength: blockchain.getChainLength(),
            peers: peers
        });
    } catch (error) {
        console.error('Dashboard status error:', error);
        res.status(500).json({ error: error.message });
    }
});

// 2. Последние 20 блоков цепочки
app.get('/api/dashboard/blocks', (req, res) => {
    const limit = 20;
    const chainLength = blockchain.getChainLength();
    const fromIndex = Math.max(0, chainLength - limit);
    const blocks = blockchain.getBlocks(fromIndex, limit);
    // Переворачиваем, чтобы новые были сверху
    res.status(200).json({ blocks: blocks.reverse(), total: chainLength });
});

// 3. Последние события/ошибки
app.get('/api/dashboard/events', (req, res) => {
    res.status(200).json({ events: eventService.getEvents() });
});

module.exports = app;