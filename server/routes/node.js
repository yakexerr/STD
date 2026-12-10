'use strict';

const express = require('express');
const fs = require('fs'); 
const path = require('path'); 
const config = require('../config');

const router = express.Router();

// Middleware проверки X-Network-Token
function verifyNetworkToken(req, res, next) {
    if (!config.NETWORK_TOKEN) {
        return next();
    }
    const token = req.headers['x-network-token'];
    if (!token || token !== config.NETWORK_TOKEN) {
        return res.status(401).json({ error: 'Invalid or missing X-Network-Token header' });
    }
    next();
}

router.use(verifyNetworkToken);

/**
 * GET /api/node/info
 * Возвращает статус ноды (используется для /api/status на фронтенде)
 */
router.get('/info', (req, res) => {
    const blockchain = req.app.get('blockchain');
    const genesis = blockchain.chain[0];
    const latest = blockchain.getLatestBlock();

    res.status(200).json({
        nodeId: config.NODE_ID,
        version: '1.0',
        networkId: genesis ? genesis.hash : null,
        chainLength: blockchain.getChainLength(),
        latestBlock: latest
            ? {
                index: latest.index,
                hash: latest.hash,
                type: latest.type,
                timestamp: latest.timestamp
            }
            : null,
        peers: config.PEERS
    });
});

/**
 * GET /api/node/blocks?fromIndex=&limit=
 * Отдает блоки (используется для синхронизации и ручной проверки)
 */
router.get('/blocks', (req, res) => {
    const blockchain = req.app.get('blockchain');

    let fromIndex = 0;
    if (req.query.fromIndex !== undefined) {
        if (!/^\d+$/.test(String(req.query.fromIndex))) {
            return res.status(400).json({ error: 'fromIndex must be an integer >= 0' });
        }
        fromIndex = Number(req.query.fromIndex);
    }

    let limit = 100;
    if (req.query.limit !== undefined) {
        if (!/^\d+$/.test(String(req.query.limit))) {
            return res.status(400).json({ error: 'limit must be an integer' });
        }
        limit = Number(req.query.limit);
        if (limit < 1 || limit > 1000) {
            return res.status(400).json({ error: 'limit must be between 1 and 1000' });
        }
    }

    const blocks = blockchain.getBlocks(fromIndex, limit);

    res.status(200).json({
        fromIndex,
        limit,
        total: blockchain.getChainLength(),
        count: blocks.length,
        blocks
    });
});

/**
 * GET /api/node/blocks/:index
 * Отдает конкретный блок по индексу
 */
router.get('/blocks/:index', (req, res) => {
    const blockchain = req.app.get('blockchain');
    const rawIndex = req.params.index;

    if (!/^\d+$/.test(rawIndex)) {
        return res.status(400).json({ error: 'Block index must be a non-negative integer' });
    }

    const index = Number(rawIndex);
    const chainLength = blockchain.getChainLength();

    if (index < 0 || index >= chainLength) {
        return res.status(404).json({ error: `Block #${index} not found` });
    }

    res.status(200).json({
        block: blockchain.chain[index].toJSON()
    });
});

router.post('/add-peer', (req, res) => {
    if (config.ROLE !== 'leader') {
        return res.status(403).json({ error: 'Only leader can accept new peers' });
    }

    const { id, url } = req.body;
    if (!id || !url) return res.status(400).json({ error: 'id and url required' });

    if (!config.PEERS.includes(url)) {
        config.PEERS.push(url);
    }

    const totalNodes = config.PEERS.length + 1;
    config.QUORUM = Math.floor(totalNodes / 2) + 1;

    const consensusService = req.app.get('consensusService');
    consensusService.peers = config.PEERS;
    consensusService.quorum = config.QUORUM;

    try {
        const leaderFolder = config.NODE_ID.startsWith('node-') ? config.NODE_ID : `node-${config.NODE_ID.replace('node', '')}`;
        const nodeDir = path.join(__dirname, '..', '..', 'data', leaderFolder);
        const configFile = path.join(nodeDir, 'config.json');
        
        fs.mkdirSync(nodeDir, { recursive: true }); // Создаем папку, если нет
        
        let fileConfig = { nodeId: config.NODE_ID, role: 'leader', port: config.PORT, nodes: [], quorum: config.QUORUM };
        if (fs.existsSync(configFile)) {
            fileConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        }
        
        if (!fileConfig.nodes) fileConfig.nodes = [];
        if (!fileConfig.nodes.find(n => n.id === id)) {
            fileConfig.nodes.push({ id: id, url: url });
            fileConfig.quorum = config.QUORUM;
            fileConfig.port = config.PORT; // На всякий случай фиксируем порт лидера
            fs.writeFileSync(configFile, JSON.stringify(fileConfig, null, 2), 'utf8');
            console.log(`[leader] Saved new peer to ${configFile}`);
        }
    } catch (e) {
        console.error('[leader] Failed to save config to file:', e.message);
    }

    console.log(`[leader] Added new peer ${id} (${url}). New quorum: ${config.QUORUM}`);
    res.json({ success: true, quorum: config.QUORUM });
});

/**
 * POST /api/node/remove-peer
 * Динамически удаляет ноду из конфига Лидера и пересчитывает кворум.
 */
router.post('/remove-peer', (req, res) => {
    if (config.ROLE !== 'leader') {
        return res.status(403).json({ error: 'Only leader can remove peers' });
    }

    const { id, url } = req.body;
    if (!url) return res.status(400).json({ error: 'url required' });

    // 1. Удаляем пира из массива в памяти
    config.PEERS = config.PEERS.filter(p => p !== url);

    // 2. Пересчитываем кворум (Лидер всегда остается +1)
    const totalNodes = config.PEERS.length + 1;
    config.QUORUM = Math.floor(totalNodes / 2) + 1;

    // 3. Обновляем объект ConsensusService в памяти
    const consensusService = req.app.get('consensusService');
    if (consensusService) {
        consensusService.peers = config.PEERS;
        consensusService.quorum = config.QUORUM;
    }

    // 4. Сохраняем в config.json
    try {
        const nodeDir = path.join(__dirname, '..', '..', 'data', 'node-1');
        const configFile = path.join(nodeDir, 'config.json');
        if (fs.existsSync(configFile)) {
            const fileConfig = JSON.parse(fs.readFileSync(configFile, 'utf8'));
            if (fileConfig.nodes) {
                fileConfig.nodes = fileConfig.nodes.filter(n => n.url !== url);
                fileConfig.quorum = config.QUORUM;
                fs.writeFileSync(configFile, JSON.stringify(fileConfig, null, 2), 'utf8');
            }
        }
    } catch (e) {
        console.error('[leader] Failed to save config to file:', e.message);
    }

    console.log(`[leader] Removed peer ${id} (${url}). New quorum: ${config.QUORUM}`);
    res.json({ success: true, quorum: config.QUORUM });
});

module.exports = router;