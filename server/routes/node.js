'use strict';

const express = require('express');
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

module.exports = router;