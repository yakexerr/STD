'use strict';
const axios = require('axios');
const config = require('../config');

class SyncService {
    constructor(blockchain) {
        this.blockchain = blockchain;
        this.nodeId = config.NODE_ID;
        this.role = config.ROLE;
        this.leaderUrl = config.LEADER_URL;
        this.peers = config.PEERS;
        this.votes = [];
        this.isSynced = false;
        this.syncInterval = null;
    }

    async startSync() {
        if (this.role === 'leader') {
            this.isSynced = true; 
            this.votes.push(this.getMyVote());
            setTimeout(() => this.resolveVotes(), 3000); 
        } else {
            // 1. Сначала СТЯГИВАЕМ блоки с лидера, если мы отстаем
            await this.pullFromLeader();

            // 2. Затем отправляем голос (как и было)
            if (this.blockchain.getChainLength() > 1) {
                const vote = this.getMyVote();
                try {
                    await axios.post(`${this.leaderUrl}/api/internal/sync/vote`, vote, {
                        timeout: config.P2P_TIMEOUT_MS,
                        headers: { 'x-network-token': config.NETWORK_TOKEN }
                    });
                    console.log(`[sync] Vote sent. Fingerprint: ${vote.chainFingerprint.substring(0, 8)}...`);
                } catch (err) {
                    console.log(`[sync] Failed to send vote to leader: ${err.message}`);
                }
            }
            this.isSynced = true;
            console.log(`[sync] Node is now fully synced and ready to vote.`);
            this.startPeriodicSync();
        }
    }

    startPeriodicSync() {
        if (this.syncInterval) clearInterval(this.syncInterval);

        console.log(`[sync] Starting periodic sync every 60 seconds...`);
        
        this.syncInterval = setInterval(async () => {
            // Чтобы не засорять логи, выводим сообщение только если реально были скачаны блоки
            // Сам метод pullFromLeader будет молчать, если нода уже синхронизирована
            await this.pullFromLeader();
        }, 60000); // 60000 мс = 1 минута
    }

    // Скачивание недостающих блоков у Лидера
    async pullFromLeader() {
        try {
            const infoRes = await axios.get(`${this.leaderUrl}/api/node/info`, { 
                timeout: config.P2P_TIMEOUT_MS, 
                headers: { 'x-network-token': config.NETWORK_TOKEN } 
            });
            
            const leaderHeight = infoRes.data.chainLength;
            const myHeight = this.blockchain.getChainLength();

            if (leaderHeight > myHeight) {
                console.log(`[sync] Leader is ahead (${leaderHeight} vs ${myHeight}). Pulling blocks...`);
                
                const blocksRes = await axios.get(`${this.leaderUrl}/api/node/blocks?fromIndex=${myHeight}&limit=100`, { 
                    timeout: config.P2P_TIMEOUT_MS, 
                    headers: { 'x-network-token': config.NETWORK_TOKEN } 
                });
                
                const blocks = blocksRes.data.blocks;
                let applied = 0;
                for (const block of blocks) {
                    try {
                        const result = this.blockchain.addExternalBlock(block);
                        if (result.accepted) applied++;
                    } catch (e) {
                        console.error(`[sync] Failed to apply block #${block.index}:`, e.message);
                        break; 
                    }
                }
                if (applied > 0) {
                    console.log(`[sync] Successfully pulled ${applied} blocks. New height: ${this.blockchain.getChainLength()}`);
                }
            } 
            // Если мы на одном уровне или впереди, ничего не пишем, чтобы не спамить лог каждую минуту.
        } catch (err) {
            // Если Лидер выключен, просто пишем предупреждение
            console.warn(`[sync] Periodic check failed: Leader is unreachable (${err.message})`);
        }
    }

    getMyVote() {
        return {
            nodeId: this.nodeId,
            height: this.blockchain.getChainLength(),
            latestHash: this.blockchain.getLatestBlock()?.hash,
            chainFingerprint: this.blockchain.getChainFingerprint()
        };
    }

    addVote(vote) {
        if (!this.votes.find(v => v.nodeId === vote.nodeId)) {
            this.votes.push(vote);
        }
    }

    async resolveVotes() {
        if (this.votes.length === 0) return;

        const counts = {};
        for (const vote of this.votes) {
            counts[vote.chainFingerprint] = (counts[vote.chainFingerprint] || 0) + 1;
        }
        
        let winningFingerprint = null;
        let maxVotes = 0;
        let winningHeight = 0;

        // Выбираем цепочку с наибольшим количеством голосов
        for (const [fp, count] of Object.entries(counts)) {
            const vote = this.votes.find(v => v.chainFingerprint === fp);
            if (count > maxVotes || (count === maxVotes && vote.height > winningHeight)) {
                maxVotes = count;
                winningHeight = vote.height;
                winningFingerprint = fp;
            }
        }

        const myFingerprint = this.blockchain.getChainFingerprint();

        if (winningFingerprint === myFingerprint) {
            console.log(`[sync] Leader's chain won the vote (${maxVotes} votes). Broadcasting...`);
            await this.broadcastWinningChain(this.blockchain.chain);
        } else {
            console.log(`[sync] Leader's chain lost. Winning FP: ${winningFingerprint.substring(0, 8)}... Fetching...`);
            
            let fetchedChain = null;
            // Ищем ноду, у которой есть победившая цепочка
            for (const peerUrl of this.peers) {
                try {
                    const res = await axios.get(`${peerUrl}/api/internal/sync/chain`, {
                        timeout: config.P2P_TIMEOUT_MS,
                        headers: { 'x-network-token': config.NETWORK_TOKEN }
                    });
                    if (res.data.chainFingerprint === winningFingerprint) {
                        fetchedChain = res.data.chain;
                        break;
                    }
                } catch (e) {}
            }

            if (fetchedChain) {
                const success = this.blockchain.replaceChain(fetchedChain, true); // force = true
                if (success) {
                    console.log(`[sync] Leader adopted new chain (length: ${this.blockchain.getChainLength()}). Broadcasting...`);
                    await this.broadcastWinningChain(this.blockchain.chain);
                }
            } else {
                console.log(`[sync] Failed to fetch winning chain from peers.`);
            }
        }
    }

    async broadcastWinningChain(chain) {
        const chainData = chain.map(b => b.toJSON ? b.toJSON() : b);
        for (const peerUrl of this.peers) {
            axios.post(`${peerUrl}/api/internal/sync/apply`, { chain: chainData }, {
                timeout: config.P2P_TIMEOUT_MS,
                headers: { 'x-network-token': config.NETWORK_TOKEN }
            }).catch(()=>{});
        }
    }

    handleApply(chainData) {
        // Принудительно применяем цепочку от лидера (force = true)
        const success = this.blockchain.replaceChain(chainData, true);
        if (success) {
            console.log(`[sync] Node adopted new chain from leader. New length: ${this.blockchain.getChainLength()}`);
        } else {
            console.log(`[sync] Node rejected chain from leader (invalid).`);
        }
    }
}

module.exports = SyncService;