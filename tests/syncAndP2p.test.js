'use strict';

const express = require('express');
const request = require('supertest');
const fs = require('fs');
const path = require('path');
const os = require('os');
const axios = require('axios');

const config = require('../server/config');
const { Blockchain } = require('../blockchain');
const SyncService = require('../server/services/syncService');
const p2pService = require('../server/services/p2pService');
const syncRoutes = require('../server/routes/sync');
const nodeRoutes = require('../server/routes/node');

jest.mock('axios');

const HASH_1 = '3'.repeat(64);
const HASH_2 = '4'.repeat(64);

describe('SyncService, P2P & Node Routes Suite', () => {
    let tmpDir;
    let originalConfig;

    beforeEach(() => {
        jest.clearAllMocks();
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'std-sync-'));
        originalConfig = {
            NODE_ID: config.NODE_ID,
            ROLE: config.ROLE,
            LEADER_URL: config.LEADER_URL,
            PEERS: config.PEERS,
            NETWORK_TOKEN: config.NETWORK_TOKEN
        };
    });

    afterEach(() => {
        Object.assign(config, originalConfig);
        jest.restoreAllMocks();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    describe('SyncService', () => {
        it('валидатор отправляет голос при chainLength > 1 и не падает при ошибке сети до лидера', async () => {
            const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
            const bc = new Blockchain(path.join(tmpDir, 'val.json'));
            config.NODE_ID = 'val-1';
            config.ROLE = 'validator';
            config.LEADER_URL = 'http://localhost:6001';
            config.NETWORK_TOKEN = 'tok';

            const syncSvc = new SyncService(bc);
            await syncSvc.startSync();
            expect(axios.post).not.toHaveBeenCalled();

            bc.issueDocument('doc-1', HASH_1, '1', '2');
            axios.post.mockRejectedValueOnce(new Error('ECONNREFUSED'));
            await syncSvc.startSync();
            expect(axios.post).toHaveBeenCalledWith(
                'http://localhost:6001/api/internal/sync/vote',
                expect.objectContaining({ nodeId: 'val-1', height: 2 }),
                expect.any(Object)
            );
            logSpy.mockRestore();
        });

        it('лидер собирает голоса (без дубликатов), выбирает победителя и рассылает свою или чужую цепочку', async () => {
            const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
            config.NODE_ID = 'leader-1';
            config.ROLE = 'leader';
            config.PEERS = ['http://localhost:6002', 'http://localhost:6003'];
            config.NETWORK_TOKEN = 'tok';

            const leaderBc = new Blockchain(path.join(tmpDir, 'leader.json'));
            const syncSvc = new SyncService(leaderBc);

            syncSvc.addVote(syncSvc.getMyVote());
            syncSvc.addVote(syncSvc.getMyVote());
            expect(syncSvc.votes).toHaveLength(1);

            axios.post.mockResolvedValue({ data: { success: true } });
            await syncSvc.resolveVotes();
            expect(axios.post).toHaveBeenCalledWith(
                'http://localhost:6002/api/internal/sync/apply',
                expect.objectContaining({ chain: expect.any(Array) }),
                expect.any(Object)
            );

            const peerBc = new Blockchain(path.join(tmpDir, 'peer.json'));
            peerBc.issueDocument('doc-1', HASH_1, '1', '2');
            const peerFp = peerBc.getChainFingerprint();
            const peerChain = peerBc.chain.map(b => b.toJSON());

            syncSvc.votes = [
                syncSvc.getMyVote(),
                { nodeId: 'val-1', height: 2, latestHash: peerBc.getLatestBlock().hash, chainFingerprint: peerFp },
                { nodeId: 'val-2', height: 2, latestHash: peerBc.getLatestBlock().hash, chainFingerprint: peerFp }
            ];

            axios.get.mockImplementation((url) => {
                if (url.startsWith('http://localhost:6002')) {
                    return Promise.reject(new Error('ETIMEDOUT'));
                }
                return Promise.resolve({ data: { chain: peerChain, chainFingerprint: peerFp } });
            });

            await syncSvc.resolveVotes();
            expect(leaderBc.getChainLength()).toBe(2);
            expect(leaderBc.checkDocument(HASH_1).status).toBe('VALID');
            logSpy.mockRestore();
        });

        it('handleApply принимает валидную цепочку и отвергает поддельную', () => {
            const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
            const bc = new Blockchain(path.join(tmpDir, 'apply.json'));
            const otherBc = new Blockchain(path.join(tmpDir, 'other.json'));
            otherBc.issueDocument('doc-2', HASH_2, '1', '2');

            const syncSvc = new SyncService(bc);
            syncSvc.handleApply(otherBc.chain.map(b => b.toJSON()));
            expect(bc.getChainLength()).toBe(2);

            const broken = JSON.parse(JSON.stringify(otherBc.chain));
            broken[1].data.holderId = 'tampered';
            syncSvc.handleApply(broken);
            expect(bc.checkDocument(HASH_2).status).toBe('VALID');
            logSpy.mockRestore();
        });
    });

    describe('/api/internal/sync & /api/node/* Routes', () => {
        it('проверяет x-network-token и отдаёт info, blocks, blocks/:index и sync endpoints', async () => {
            const bc = new Blockchain(path.join(tmpDir, 'node.json'));
            bc.issueDocument('doc-1', HASH_1, '1', '2');
            config.NODE_ID = 'node-1';
            config.NETWORK_TOKEN = 'net-tok';
            config.PEERS = ['http://localhost:6002'];

            const syncSvc = new SyncService(bc);
            const app = express();
            app.use(express.json());
            app.set('blockchain', bc);
            app.use('/api/internal/sync', syncRoutes(syncSvc, bc));
            app.use('/api/node', nodeRoutes);

            expect((await request(app).get('/api/node/info')).status).toBe(401);
            expect((await request(app).get('/api/internal/sync/chain')).status).toBe(403);

            const info = await request(app).get('/api/node/info').set('x-network-token', 'net-tok');
            expect(info.status).toBe(200);
            expect(info.body.chainLength).toBe(2);

            const blocks = await request(app)
                .get('/api/node/blocks?fromIndex=0&limit=10')
                .set('x-network-token', 'net-tok');
            expect(blocks.status).toBe(200);
            expect(blocks.body.count).toBe(2);

            expect((await request(app).get('/api/node/blocks?fromIndex=-1').set('x-network-token', 'net-tok')).status).toBe(400);
            expect((await request(app).get('/api/node/blocks?limit=2000').set('x-network-token', 'net-tok')).status).toBe(400);

            const oneBlock = await request(app).get('/api/node/blocks/1').set('x-network-token', 'net-tok');
            expect(oneBlock.status).toBe(200);
            expect(oneBlock.body.block.index).toBe(1);

            expect((await request(app).get('/api/node/blocks/abc').set('x-network-token', 'net-tok')).status).toBe(400);
            expect((await request(app).get('/api/node/blocks/999').set('x-network-token', 'net-tok')).status).toBe(404);

            const voteRes = await request(app)
                .post('/api/internal/sync/vote')
                .set('x-network-token', 'net-tok')
                .send({ nodeId: 'node-2', height: 2, chainFingerprint: 'abc' });
            expect(voteRes.status).toBe(200);

            const chainRes = await request(app)
                .get('/api/internal/sync/chain')
                .set('x-network-token', 'net-tok');
            expect(chainRes.status).toBe(200);
            expect(chainRes.body.chain).toHaveLength(2);

            const applyRes = await request(app)
                .post('/api/internal/sync/apply')
                .set('x-network-token', 'net-tok')
                .send({ chain: bc.chain.map(b => b.toJSON()) });
            expect(applyRes.status).toBe(200);
        });
    });

    describe('p2pService.getNetworkStatus()', () => {
        it('корректно обрабатывает online-пиры, несовпадение генезиса, HTTP-ошибки и сетевые таймауты', async () => {
            const bc = new Blockchain(path.join(tmpDir, 'p2p.json'));
            const localGenesis = bc.chain[0].hash;

            config.NODE_ID = 'node-1';
            config.NETWORK_TOKEN = 'tok';
            config.PEERS = ['http://peer1:6002', 'http://peer2:6003', 'http://peer3:6004'];

            global.fetch = jest.fn((url) => {
                if (url.includes('peer1')) {
                    return Promise.resolve({
                        ok: true,
                        json: async () => ({ chainLength: 5, networkId: localGenesis })
                    });
                }
                if (url.includes('peer2')) {
                    return Promise.resolve({ ok: false, status: 503 });
                }
                return Promise.reject(new Error('AbortError: timeout'));
            });

            const status = await p2pService.getNetworkStatus(bc);
            expect(status.nodeId).toBe('node-1');
            expect(status.peers).toEqual([
                { url: 'http://peer1:6002', online: true, chainLength: 5, networkMatch: true },
                { url: 'http://peer2:6003', online: false },
                { url: 'http://peer3:6004', online: false }
            ]);
        });
    });
});