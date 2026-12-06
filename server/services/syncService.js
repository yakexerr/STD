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
    }

    async startSync() {
        if (this.role === 'leader') {
            this.votes.push(this.getMyVote());
            // Ждем 3 секунды, чтобы собрать голоса от остальных нод
            setTimeout(() => this.resolveVotes(), 3000); 
        } else {
            // Отправляем голос только если у нас больше 1 блока (не новые ноды)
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