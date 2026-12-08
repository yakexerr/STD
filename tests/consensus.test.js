'use strict';

const express = require('express');
const request = require('supertest');
const fs = require('fs');
const path = require('path');
const os = require('os');
const axios = require('axios');

const config = require('../server/config');
const { Blockchain, Block } = require('../blockchain');
const ConsensusService = require('../server/services/consensusService');
const consensusRoutes = require('../server/routes/consensus');

jest.mock('axios');

const HASH_1 = '1'.repeat(64);
const HASH_2 = '2'.repeat(64);

describe('ConsensusService & /api/internal/consensus Suite', () => {
    let tmpDir;
    let chainFile;
    let originalConfig;

    beforeEach(() => {
        jest.clearAllMocks();
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'std-consensus-'));
        chainFile = path.join(tmpDir, 'chain.json');
        originalConfig = {
            NODE_ID: config.NODE_ID,
            ROLE: config.ROLE,
            QUORUM: config.QUORUM,
            PEERS: config.PEERS,
            NETWORK_TOKEN: config.NETWORK_TOKEN
        };
    });

    afterEach(() => {
        Object.assign(config, originalConfig);
        const pendingPath = path.join(__dirname, '..', 'data', `pending_${config.NODE_ID}.json`);
        if (fs.existsSync(pendingPath)) fs.unlinkSync(pendingPath);
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function createService(bc, overrides = {}) {
        config.NODE_ID = overrides.NODE_ID || 'test-node-1';
        config.ROLE = overrides.ROLE || 'leader';
        config.QUORUM = overrides.QUORUM ?? 2;
        config.PEERS = overrides.PEERS || ['http://localhost:6002', 'http://localhost:6003'];
        config.NETWORK_TOKEN = overrides.NETWORK_TOKEN ?? 'secret-token';
        const svc = new ConsensusService(bc);
        svc.pendingFile = path.join(tmpDir, `pending_${config.NODE_ID}.json`);
        svc.pendingState = svc.loadPendingState();
        return svc;
    }

    describe('Leader: initiateConsensus()', () => {
        it('выбрасывает ошибку, если инициировать консенсус пытается не leader', async () => {
            const bc = new Blockchain(chainFile);
            const svc = createService(bc, { ROLE: 'validator' });

            await expect(
                svc.initiateConsensus('ISSUE', { documentId: '1', documentHash: HASH_1, issuerId: '1', holderId: '2' })
            ).rejects.toThrow('Only leader can initiate consensus');
        });

        it('отклоняет дубликат ISSUE и несуществующий/повторный REVOKE до рассылки голосов', async () => {
            const bc = new Blockchain(chainFile);
            bc.issueDocument('1', HASH_1, '1', '2');
            const svc = createService(bc, { ROLE: 'leader' });

            await expect(
                svc.initiateConsensus('ISSUE', { documentId: '1', documentHash: HASH_2, issuerId: '1', holderId: '2' })
            ).rejects.toThrow('Document already exists in blockchain');

            await expect(
                svc.initiateConsensus('REVOKE', { documentId: '999' })
            ).rejects.toThrow('Document not found');

            bc.revokeDocument('1');
            await expect(
                svc.initiateConsensus('REVOKE', { documentId: '1' })
            ).rejects.toThrow('Document already revoked');

            expect(axios.post).not.toHaveBeenCalled();
        });

        it('собирает кворум при доступных пирах, коммитит блок локально и рассылает /commit', async () => {
            const bc = new Blockchain(chainFile);
            const svc = createService(bc, { ROLE: 'leader', QUORUM: 2 });

            axios.post.mockImplementation((url) => {
                if (url.endsWith('/propose')) {
                    return Promise.resolve({ data: { approved: true } });
                }
                return Promise.resolve({ data: { success: true } });
            });

            const res = await svc.initiateConsensus('ISSUE', {
                documentId: '10',
                documentHash: HASH_1,
                issuerId: '1',
                holderId: '2'
            });

            expect(res.success).toBe(true);
            expect(res.block.index).toBe(1);
            expect(bc.getChainLength()).toBe(2);
            expect(bc.checkDocument(HASH_1).status).toBe('VALID');
            expect(svc.pendingState.status).toBe('idle');
            expect(axios.post).toHaveBeenCalledWith(
                'http://localhost:6002/api/internal/consensus/commit',
                expect.objectContaining({ block: expect.objectContaining({ index: 1 }) }),
                expect.any(Object)
            );
        });

        it('откатывает (abort) предложение, если часть сети упала и кворум не собран', async () => {
            const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
            const bc = new Blockchain(chainFile);
            const svc = createService(bc, { ROLE: 'leader', QUORUM: 3 });

            axios.post.mockImplementation((url) => {
                if (url.startsWith('http://localhost:6002') && url.endsWith('/propose')) {
                    return Promise.reject(new Error('ETIMEDOUT'));
                }
                if (url.startsWith('http://localhost:6003') && url.endsWith('/propose')) {
                    return Promise.resolve({ data: { approved: false } });
                }
                return Promise.resolve({ data: { success: true } });
            });

            const res = await svc.initiateConsensus('ISSUE', {
                documentId: '10',
                documentHash: HASH_1,
                issuerId: '1',
                holderId: '2'
            });

            expect(res).toEqual({ success: false, reason: 'Quorum not reached' });
            expect(bc.getChainLength()).toBe(1);
            expect(svc.pendingState.status).toBe('idle');
            expect(axios.post).toHaveBeenCalledWith(
                'http://localhost:6002/api/internal/consensus/abort',
                { index: 1 },
                expect.any(Object)
            );
            warnSpy.mockRestore();
        });

        it('рассылает abort и пробрасывает ошибку, если локальный addExternalBlock упал после сбора кворума', async () => {
            const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
            const bc = new Blockchain(chainFile);
            const svc = createService(bc, { ROLE: 'leader', QUORUM: 2 });

            jest.spyOn(bc, 'addExternalBlock').mockImplementation(() => {
                throw new Error('Disk write failure');
            });
            axios.post.mockResolvedValue({ data: { approved: true } });

            await expect(
                svc.initiateConsensus('ISSUE', {
                    documentId: '10',
                    documentHash: HASH_1,
                    issuerId: '1',
                    holderId: '2'
                })
            ).rejects.toThrow('Disk write failure');

            expect(svc.pendingState.status).toBe('idle');
            expect(axios.post).toHaveBeenCalledWith(
                'http://localhost:6002/api/internal/consensus/abort',
                { index: 1 },
                expect.any(Object)
            );
            errSpy.mockRestore();
        });
    });

    describe('Validator: handleProposal, handleCommit, handleAbort & HTTP Routes', () => {
        it('обрабатывает propose, commit и abort через HTTP с проверкой x-network-token', async () => {
            const bc = new Blockchain(chainFile);
            const svc = createService(bc, { ROLE: 'validator', NODE_ID: 'val-1', NETWORK_TOKEN: 'net-secret' });

            const app = express();
            app.use(express.json());
            app.use('/api/internal/consensus', consensusRoutes(svc));

            const block = new Block(
                1,
                '2026-01-02T00:00:00.000Z',
                'ISSUE',
                { documentId: '10', documentHash: HASH_1, issuerId: '1', holderId: '2' },
                bc.getLatestBlock().hash
            ).toJSON();

            const unauth = await request(app).post('/api/internal/consensus/propose').send({ block });
            expect(unauth.status).toBe(403);

            const prop = await request(app)
                .post('/api/internal/consensus/propose')
                .set('x-network-token', 'net-secret')
                .send({ block });
            expect(prop.status).toBe(200);
            expect(prop.body).toEqual({ approved: true });
            expect(svc.pendingState.status).toBe('proposed');

            const conflictBlock = new Block(
                1,
                '2026-01-02T00:00:01.000Z',
                'ISSUE',
                { documentId: '99', documentHash: HASH_2, issuerId: '1', holderId: '2' },
                bc.getLatestBlock().hash
            ).toJSON();
            const conflictRes = await request(app)
                .post('/api/internal/consensus/propose')
                .set('x-network-token', 'net-secret')
                .send({ block: conflictBlock });
            expect(conflictRes.body.approved).toBe(false);
            expect(conflictRes.body.reason).toContain('Conflict');

            const abortRes = await request(app)
                .post('/api/internal/consensus/abort')
                .set('x-network-token', 'net-secret')
                .send({ index: 1 });
            expect(abortRes.status).toBe(200);
            expect(svc.pendingState.status).toBe('idle');

            const commitRes = await request(app)
                .post('/api/internal/consensus/commit')
                .set('x-network-token', 'net-secret')
                .send({ block });
            expect(commitRes.status).toBe(200);
            expect(bc.getChainLength()).toBe(2);

            const dupCommit = await request(app)
                .post('/api/internal/consensus/commit')
                .set('x-network-token', 'net-secret')
                .send({ block });
            expect(dupCommit.status).toBe(200);
            expect(bc.getChainLength()).toBe(2);
        });

        it('валидатор отклоняет propose при подделанной локальной цепи, неверном previousHash/index или дубле', () => {
            const bc = new Blockchain(chainFile);
            const svc = createService(bc, { ROLE: 'validator' });

            svc.role = 'leader';
            expect(svc.handleProposal({}).approved).toBe(false);
            svc.role = 'validator';

            const badPrev = new Block(
                1,
                '2026-01-02T00:00:00.000Z',
                'ISSUE',
                { documentId: '10', documentHash: HASH_1, issuerId: '1', holderId: '2' },
                'f'.repeat(64)
            ).toJSON();
            expect(svc.handleProposal(badPrev).reason).toBe('Prev hash mismatch');

            const badIdx = new Block(
                5,
                '2026-01-02T00:00:00.000Z',
                'ISSUE',
                { documentId: '10', documentHash: HASH_1, issuerId: '1', holderId: '2' },
                bc.getLatestBlock().hash
            ).toJSON();
            expect(svc.handleProposal(badIdx).reason).toBe('Index mismatch');

            const badRevoke = new Block(
                1,
                '2026-01-02T00:00:00.000Z',
                'REVOKE',
                { documentId: '404' },
                bc.getLatestBlock().hash
            ).toJSON();
            expect(svc.handleProposal(badRevoke).reason).toBe('Document not found for revoke');

            bc.chain[0].type = 'TAMPERED';
            expect(svc.handleProposal(badRevoke).reason).toContain('My local chain is tampered');
        });
    });
});