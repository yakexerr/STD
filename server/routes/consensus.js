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

module.exports = (consensusService) => {
    // Валидатор принимает кандидата
    router.post('/propose', authMiddleware, (req, res) => {
        const result = consensusService.handleProposal(req.body.block);
        res.json(result);
    });

    // Валидатор принимает команду фиксации
    router.post('/commit', authMiddleware, (req, res) => {
        consensusService.handleCommit(req.body.block);
        res.json({ success: true });
    });

    // Валидатор принимает команду отмены
    router.post('/abort', authMiddleware, (req, res) => {
        consensusService.handleAbort(req.body.index);
        res.json({ success: true });
    });

    return router;
};