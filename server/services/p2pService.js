'use strict';

const config = require('../config');

/**
 * Выполняет HTTP-запрос к соседней ноде с таймаутом и заголовком X-Network-Token.
 */
async function fetchPeer(url, options = {}, timeoutMs = config.P2P_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const headers = {
        'Content-Type': 'application/json',
        ...(options.headers || {})
    };
    if (config.NETWORK_TOKEN) {
        headers['X-Network-Token'] = config.NETWORK_TOKEN;
    }

    try {
        const response = await fetch(url, {
            ...options,
            headers,
            signal: controller.signal
        });
        return response;
    } finally {
        clearTimeout(timer);
    }
}


/**
 * Опрос статуса соседей для публичного эндпоинта GET /api/status (UI).
 */
async function getNetworkStatus(blockchain) {
    const localGenesisHash = blockchain.chain[0]?.hash || null;
    const latest = blockchain.getLatestBlock();

    const peersStatus = await Promise.all(
        (config.PEERS || []).map(async (peerUrl) => {
            try {
                const res = await fetchPeer(`${peerUrl}/api/node/info`, { method: 'GET' }, 2000);
                if (!res.ok) {
                    return { url: peerUrl, online: false };
                }
                const info = await res.json();
                return {
                    url: peerUrl,
                    online: true,
                    chainLength: info.chainLength,
                    networkMatch: info.networkId === localGenesisHash
                };
            } catch (_) {
                return { url: peerUrl, online: false };
            }
        })
    );

    return {
        nodeId: config.NODE_ID,
        chainLength: blockchain.getChainLength(),
        latestBlock: latest ? { index: latest.index, hash: latest.hash } : null,
        peers: peersStatus
    };
}

module.exports = {
    getNetworkStatus
};