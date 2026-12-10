'use strict';
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../config');
const { Block } = require('../../blockchain/blockchain');
const eventService = require('./eventService');

class ConsensusService {
    constructor(blockchain) {
        this.blockchain = blockchain;
        this.nodeId = config.NODE_ID;
        this.role = config.ROLE;
        this.quorum = config.QUORUM;
        this.peers = config.PEERS;
        
        this.pendingFile = path.join(__dirname, '..', '..', 'data', `pending_${this.nodeId}.json`);
        this.pendingState = this.loadPendingState();
    }

    loadPendingState() {
        if (fs.existsSync(this.pendingFile)) {
            try { return JSON.parse(fs.readFileSync(this.pendingFile, 'utf8')); } catch (e) {}
        }
        return { candidateBlock: null, votes: [], status: 'idle' };
    }

    savePendingState(state) {
        this.pendingState = state;
        fs.writeFileSync(this.pendingFile, JSON.stringify(state, null, 2), 'utf8');
    }

    clearPendingState() {
        this.savePendingState({ candidateBlock: null, votes: [], status: 'idle' });
    }

    // --- ЛОГИКА ЛИДЕРА ---
    async initiateConsensus(type, data) {
        if (this.role !== 'leader') throw new Error('Only leader can initiate consensus');
        
        const latest = this.blockchain.getLatestBlock();
        
        const candidateBlock = new Block(
            latest.index + 1,
            new Date().toISOString(),
            type,
            data,
            latest.hash
        );
        const candidate = candidateBlock.toJSON();

        // Бизнес-логика до начала голосования
        try {
            if (type === 'ISSUE') {
                for (const b of this.blockchain.chain) {
                    if (b.type === 'ISSUE' && (b.data.documentHash === data.documentHash || b.data.documentId === data.documentId)) {
                        throw new Error('Document already exists in blockchain');
                    }
                }
            } else if (type === 'REVOKE') {
                let foundIssue = false, foundRevoke = false;
                for (const b of this.blockchain.chain) {
                    if (b.type === 'ISSUE' && b.data.documentId === data.documentId) foundIssue = true;
                    if (b.type === 'REVOKE' && b.data.documentId === data.documentId) foundRevoke = true;
                }
                if (!foundIssue) throw new Error('Document not found');
                if (foundRevoke) throw new Error('Document already revoked');
            }
        } catch (err) {
            throw new Error(err.message); // Пробрасываем ошибку в documentService для ROLLBACK
        }

        this.savePendingState({ candidateBlock: candidate, votes: [this.nodeId], status: 'proposed' });

        console.log(`[consensus] Leader proposed block #${candidate.index}. Requesting votes...`);
        
        const promises = this.peers.map(async (peer) => {
            try {
                const res = await axios.post(`${peer}/api/internal/consensus/propose`, { block: candidate }, { 
                    timeout: config.P2P_TIMEOUT_MS,
                    headers: { 'x-network-token': config.NETWORK_TOKEN }
                });
                if (res.data.approved) {
                    this.pendingState.votes.push(peer);
                }
            } catch (err) {
                console.warn(`[consensus] Peer ${peer} failed to vote:`, err.message);
            }
        });

        await Promise.all(promises);

        if (this.pendingState.votes.length >= this.quorum) {
            console.log(`[consensus] Quorum reached (${this.pendingState.votes.length}/${this.quorum}). Committing...`);
            
            // Если добавление упало, чистим pending у всех
            try {
                this.blockchain.addExternalBlock(candidate);
            } catch (err) {
                console.error(`[consensus] Failed to add block locally: ${err.message}`);
                eventService.log('ERROR', `Критическая ошибка: ${err.message}. Блок отменен.`);
                this.peers.forEach(peer => {
                    axios.post(`${peer}/api/internal/consensus/abort`, { index: candidate.index }, {
                        timeout: config.P2P_TIMEOUT_MS, headers: { 'x-network-token': config.NETWORK_TOKEN }
                    }).catch(() => {});
                });
                this.clearPendingState();
                throw err; // Пробрасываем ошибку наверх
            }

            this.peers.forEach(peer => {
                axios.post(`${peer}/api/internal/consensus/commit`, { block: candidate }, {
                    timeout: config.P2P_TIMEOUT_MS,
                    headers: { 'x-network-token': config.NETWORK_TOKEN }
                }).catch(() => {});
            });
            
            this.clearPendingState();
            return { success: true, block: candidate };
        } else {
            console.warn(`[consensus] Quorum failed (${this.pendingState.votes.length}/${this.quorum}). Aborting.`);
            this.peers.forEach(peer => {
                axios.post(`${peer}/api/internal/consensus/abort`, { index: candidate.index }, {
                    timeout: config.P2P_TIMEOUT_MS, headers: { 'x-network-token': config.NETWORK_TOKEN }
                }).catch(() => {});
            });
            this.clearPendingState();
            return { success: false, reason: 'Quorum not reached' };
        }
    }

    // --- ЛОГИКА ВАЛИДАТОРА ---
    handleProposal(block) {
        if (this.role === 'leader') return { approved: false, reason: 'Leader cannot receive proposals' };
        
        try {
            const integrity = this.blockchain.validateChain();
            if (!integrity.valid) {
                throw new Error(`My local chain is tampered: ${integrity.error.reason}`);
            }

            if (this.syncService && !this.syncService.isSynced) {
                return { approved: false, reason: 'Node is currently syncing, rejecting proposal' };
            }

            // Бизнес-правила 
            if (block.type === 'ISSUE') {
                for (const b of this.blockchain.chain) {
                    if (b.type === 'ISSUE' && (b.data.documentHash === block.data.documentHash || b.data.documentId === block.data.documentId)) {
                        throw new Error('Duplicate document hash or ID');
                    }
                }
            } else if (block.type === 'REVOKE') {
                let foundIssue = false, foundRevoke = false;
                for (const b of this.blockchain.chain) {
                    if (b.type === 'ISSUE' && b.data.documentId === block.data.documentId) foundIssue = true;
                    if (b.type === 'REVOKE' && b.data.documentId === block.data.documentId) foundRevoke = true;
                }
                if (!foundIssue) throw new Error('Document not found for revoke');
                if (foundRevoke) throw new Error('Document already revoked');
            }
            // -------------------------------------

            if (this.pendingState.candidateBlock && this.pendingState.candidateBlock.index === block.index) {
                if (this.pendingState.candidateBlock.hash !== block.hash) {
                    throw new Error('Conflict: another block proposed at this index');
                }
            }

            const latest = this.blockchain.getLatestBlock();
            if (block.previousHash !== latest.hash) throw new Error('Prev hash mismatch');
            if (block.index !== latest.index + 1) throw new Error('Index mismatch');
            
            this.savePendingState({ candidateBlock: block, votes: [this.nodeId], status: 'proposed' });
            return { approved: true };
        } catch (err) {
            console.log(`[consensus] Rejecting proposal: ${err.message}`);
            eventService.log('WARNING', `Отклонен блок-кандидат: ${err.message}`);
            return { approved: false, reason: err.message };
        }
    }

    handleCommit(block) {
        // if (this.nodeId === 'node2') {
        //     console.log(`[TEST] ⚠️ Нода node2 ИГНОРИРУЕТ команду commit для блока #${block.index} (симуляция потери связи)`);
        //     return;
        // } // Для теста автосинхронизации

        if (this.blockchain.getLatestBlock().hash === block.hash) return;

        try {
            console.log(`[consensus] Received commit for block #${block.index}. Applying...`);
            this.blockchain.addExternalBlock(block);
            console.log(`[consensus] Block #${block.index} committed successfully.`);
            this.clearPendingState();
        } catch (err) {
            console.error(`[consensus] Commit failed for block #${block.index}:`, err.message);
        }
    }

    handleAbort(index) {
        if (this.pendingState.candidateBlock && this.pendingState.candidateBlock.index === index) {
            console.log(`[consensus] Aborted pending block at index ${index}`);
            this.clearPendingState();
        }
    }
}

module.exports = ConsensusService;