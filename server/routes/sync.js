'use strict';
const express = require('express');
const router = express.Router();
const config = require('../config');

const authMiddleware = (req, res, next) => {
    if (config.NETWORK_TOKEN && req.headers['x-network-token'] !== config.NETWORK_TOKEN) {
        return res.status(403).json({ error: 'Forbidden' });
    }
    next();
};

module.exports = (syncService, blockchain) => {
    // Валидатор отправляет свой отпечаток Лидеру
    router.post('/vote', authMiddleware, (req, res) => {
        syncService.addVote(req.body);
        res.json({ success: true });
    });

    // Лидер запрашивает цепочку у Валидатора
    router.get('/chain', authMiddleware, (req, res) => {
        res.json({
            chain: blockchain.chain.map(b => b.toJSON()),
            chainFingerprint: blockchain.getChainFingerprint()
        });
    });

    // Лидер присылает команду принять цепочку
    router.post('/apply', authMiddleware, (req, res) => {
        syncService.handleApply(req.body.chain);
        res.json({ success: true });
    });

    return router;
};