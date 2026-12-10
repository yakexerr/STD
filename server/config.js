'use strict';
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const nodeId = process.env.NODE_ID || 'node1';
const folderName = nodeId.startsWith('node-') ? nodeId : `node-${nodeId.replace('node', '')}`;
const configPath = path.join(__dirname, '..', 'data', folderName, 'config.json');

let fileConfig = {};
if (fs.existsSync(configPath)) {
    try { fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch (e) {}
}

let peersFromFile = [];
if (fileConfig.nodes && Array.isArray(fileConfig.nodes)) {
    peersFromFile = fileConfig.nodes.map(n => n.url);
}
const rawPeers = process.env.PEERS || '';
const peersFromEnv = rawPeers.split(',').map(p => p.trim().replace(/\/+$/, '')).filter(Boolean);

const peers = peersFromFile.length > 0 ? peersFromFile : peersFromEnv;
const quorum = fileConfig.quorum || parseInt(process.env.QUORUM, 10) || 2;

module.exports = {
    PORT: parseInt(process.env.PORT, 10) || fileConfig.port || 5000,
    NODE_ID: nodeId,
    BLOCKCHAIN_FILE: process.env.BLOCKCHAIN_FILE || 'blockchain/blockchain.json',
    PEERS: peers,
    QUORUM: quorum,
    ROLE: fileConfig.role || process.env.ROLE || 'validator',
    LEADER_URL: fileConfig.leaderUrl || process.env.LEADER_URL || 'http://localhost:6001',
    NETWORK_TOKEN: process.env.NETWORK_TOKEN || '',
    P2P_TIMEOUT_MS: parseInt(process.env.P2P_TIMEOUT_MS, 10) || 5000,
    DB_HOST: process.env.DB_HOST || 'localhost',
    DB_USER: process.env.DB_USER || 'root',
    DB_PASSWORD: process.env.DB_PASSWORD || 'root',
    DB_NAME: process.env.DB_NAME || 'std_db',
    JWT_SECRET: process.env.JWT_SECRET || 'super-secret-key-change-in-production',
    JWT_EXPIRES_IN: '24h',
    UPLOADS_DIR: path.join(__dirname, 'uploads')
};