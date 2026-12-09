'use strict';
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const config = require('./config');
const { Blockchain } = require('../blockchain/blockchain');
const SyncService = require('./services/syncService');
const syncRoutes = require('./routes/sync');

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

module.exports = app;