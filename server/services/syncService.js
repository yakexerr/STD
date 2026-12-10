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
            // Лидер ждет 3 секунды, чтобы собрать голоса от нод, и начинает подсчет
            setTimeout(() => this.resolveVotes(), 3000); 
        } else {
            // Ноды голосуют тем, что у них есть в памяти/на диске.
            // Если у ноды больше 1 блока, она отправляет свой голос.
            if (this.blockchain.getChainLength() > 1) {
                const vote = this.getMyVote();
                try {
                    await axios.post(`${this.leaderUrl}/api/internal/sync/vote`, vote, {
                        timeout: config.P2P_TIMEOUT_MS,
                        headers: { 'x-network-token': config.NETWORK_TOKEN }
                    });
                    console.log(`[sync] Vote sent. Height: ${vote.height}, FP: ${vote.chainFingerprint.substring(0, 8)}...`);
                } catch (err) {
                    console.log(`[sync] Failed to send vote to leader: ${err.message}`);
                }
            } else {
                console.log(`[sync] New node (length 1), not voting. Waiting for leader sync.`);
            }

            this.isSynced = true;
            // Нода готова принимать блоки от лидера (ожидает broadcastWinningChain)
            console.log(`[sync] Node is ready to vote and receive sync.`);
            
            // Автосинхронизация раз в минуту (на случай, если пропустила блоки)
            this.startPeriodicSync();
        }
    }

    startPeriodicSync() {
        if (this.syncInterval) clearInterval(this.syncInterval);

        console.log(`[sync] Starting periodic sync every 60 seconds...`);
        
        this.syncInterval = setInterval(async () => {
            await this.pullFromLeader();
        }, 60000);
    }

    // Этот метод теперь используется ТОЛЬКО для периодической синхронизации раз в минуту
    async pullFromLeader() {
        try {
            const infoRes = await axios.get(`${this.leaderUrl}/api/node/info`, { 
                timeout: config.P2P_TIMEOUT_MS, 
                headers: { 'x-network-token': config.NETWORK_TOKEN } 
            });
            
            const leaderHeight = infoRes.data.chainLength;
            const myHeight = this.blockchain.getChainLength();

            if (leaderHeight > myHeight) {
                console.log(`[sync] Periodic sync: Leader is ahead (${leaderHeight} vs ${myHeight}). Pulling...`);
                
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
        } catch (err) {
            // Если Лидер выключен, пишем только предупреждение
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
        const myHeight = this.blockchain.getChainLength();

        // Без кворума, просто большинство голосов
        if (winningFingerprint === myFingerprint) {
            console.log(`[sync] Leader's chain won (${maxVotes} votes). Broadcasting...`);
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
                const success = this.blockchain.replaceChain(fetchedChain, true);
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