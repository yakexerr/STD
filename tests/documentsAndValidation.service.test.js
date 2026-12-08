'use strict';

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const os = require('os');

const config = require('../server/config');
const pool = require('../server/db');
const { Blockchain } = require('../blockchain');
const documentService = require('../server/services/documentService');
const validationService = require('../server/services/validationService');
const { calculateFileHash } = require('../server/utils/fileUtils');

const documentsRoutes = require('../server/routes/documents');
const validationRoutes = require('../server/routes/validation');

jest.mock('../server/db', () => ({
    query: jest.fn(),
    getConnection: jest.fn()
}));

function buildApp(blockchain, consensusService = {}) {
    const app = express();
    app.use(express.json());
    app.set('blockchain', blockchain);
    app.set('consensusService', consensusService);
    app.use('/api/documents', documentsRoutes);
    app.use('/api/validation', validationRoutes);
    app.use((err, req, res, next) => {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ error: 'File too large' });
        }
        return res.status(400).json({ error: err.message });
    });
    return app;
}

describe('Documents & Validation Services + Remaining Checklist Coverage (Sprint 5)', () => {
    let tmpDir;
    let chainFile;
    let issuerToken;
    let otherIssuerToken;
    let holderToken;

    beforeEach(() => {
        jest.clearAllMocks();
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'std-sprint5-svc-'));
        chainFile = path.join(tmpDir, 'blockchain.json');
        issuerToken = jwt.sign({ id: 1, email: 'uni@test.ru', role: 'ISSUER' }, config.JWT_SECRET);
        otherIssuerToken = jwt.sign({ id: 99, email: 'other@test.ru', role: 'ISSUER' }, config.JWT_SECRET);
        holderToken = jwt.sign({ id: 2, email: 'student@test.ru', role: 'HOLDER' }, config.JWT_SECRET);
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('п.6, п.19: issueDocument сохраняет PDF, вычисляет SHA-256, пишет в БД, запускает консенсус ISSUE и делает commit', async () => {
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const writeSpy = jest.spyOn(fsPromises, 'writeFile').mockResolvedValue();
        const mockConn = {
            beginTransaction: jest.fn().mockResolvedValue(),
            query: jest.fn().mockResolvedValueOnce([{ insertId: 77 }]),
            commit: jest.fn().mockResolvedValue(),
            rollback: jest.fn(),
            release: jest.fn()
        };
        pool.query.mockResolvedValueOnce([[{ id: 2, role: 'HOLDER' }]]);
        pool.getConnection.mockResolvedValueOnce(mockConn);

        const bc = new Blockchain(chainFile);
        const pdfBuffer = Buffer.from('%PDF-1.4 diploma-content');
        const expectedHash = calculateFileHash(pdfBuffer);

        const consensusService = {
            initiateConsensus: jest.fn().mockImplementation(async (type, data) => {
                bc.issueDocument(data.documentId, data.documentHash, data.issuerId, data.holderId);
                return { success: true };
            })
        };

        const app = buildApp(bc, consensusService);
        const res = await request(app)
            .post('/api/documents/issue')
            .set('Authorization', `Bearer ${issuerToken}`)
            .field('type', 'DIPLOMA')
            .field('holderEmail', 'student@test.ru')
            .attach('document', pdfBuffer, { filename: 'diploma.pdf', contentType: 'application/pdf' });

        expect(res.status).toBe(201);
        expect(res.body).toEqual({ documentId: 77, message: 'Document issued successfully' });
        expect(writeSpy).toHaveBeenCalledTimes(1);
        expect(mockConn.query).toHaveBeenCalledWith(
            'INSERT INTO documents (type, issuer_id, holder_id, file_name, document_hash) VALUES (?, ?, ?, ?, ?)',
            ['DIPLOMA', 1, 2, expect.stringMatching(/\.pdf$/), expectedHash]
        );
        expect(consensusService.initiateConsensus).toHaveBeenCalledWith('ISSUE', {
            documentId: '77',
            documentHash: expectedHash,
            issuerId: '1',
            holderId: '2'
        });
        expect(mockConn.commit).toHaveBeenCalledTimes(1);
        expect(mockConn.release).toHaveBeenCalledTimes(1);
        expect(bc.checkDocument(expectedHash)).toEqual({ isValid: true, status: 'VALID' });

        writeSpy.mockRestore();
        logSpy.mockRestore();
    });

    it('п.6 (негатив): issueDocument отклоняет несуществующего holder и пользователя без роли HOLDER', async () => {
        const bc = new Blockchain(chainFile);
        pool.query.mockResolvedValueOnce([[]]);
        await expect(
            documentService.issueDocument(bc, {}, 1, 'DIPLOMA', 'missing@test.ru', { buffer: Buffer.from('%PDF') })
        ).rejects.toThrow('Holder not found');

        pool.query.mockResolvedValueOnce([[{ id: 5, role: 'ISSUER' }]]);
        await expect(
            documentService.issueDocument(bc, {}, 1, 'DIPLOMA', 'uni2@test.ru', { buffer: Buffer.from('%PDF') })
        ).rejects.toThrow('User must have HOLDER role');
    });

    it('п.8: отклоняет PDF файл размером больше 10 МБ (LIMIT_FILE_SIZE)', async () => {
        const app = buildApp({});
        const oversizedBuffer = Buffer.alloc(10 * 1024 * 1024 + 1);

        const res = await request(app)
            .post('/api/documents/issue')
            .set('Authorization', `Bearer ${issuerToken}`)
            .field('type', 'CERTIFICATE')
            .field('holderEmail', 'student@test.ru')
            .attach('document', oversizedBuffer, { filename: 'huge.pdf', contentType: 'application/pdf' });

        expect(res.status).toBe(413);
        expect(res.body.error).toBe('File too large');
        expect(pool.query).not.toHaveBeenCalled();
    });

    it('п.9, п.22: revokeDocument владельцем-эмитентом обновляет статус в БД на REVOKED, запускает консенсус REVOKE и делает commit', async () => {
        const bc = new Blockchain(chainFile);
        bc.issueDocument('55', 'a'.repeat(64), '1', '2');

        const mockConn = {
            beginTransaction: jest.fn().mockResolvedValue(),
            query: jest.fn()
                .mockResolvedValueOnce([[{ id: 55, issuer_id: 1, status: 'VALID' }]])
                .mockResolvedValueOnce([{}]),
            commit: jest.fn().mockResolvedValue(),
            rollback: jest.fn(),
            release: jest.fn()
        };
        pool.getConnection.mockResolvedValueOnce(mockConn);

        const consensusService = {
            initiateConsensus: jest.fn().mockImplementation(async (type, data) => {
                bc.revokeDocument(data.documentId);
                return { success: true };
            })
        };

        const app = buildApp(bc, consensusService);
        const res = await request(app)
            .post('/api/documents/revoke')
            .set('Authorization', `Bearer ${issuerToken}`)
            .send({ documentId: 55 });

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ message: 'Document revoked successfully' });
        expect(mockConn.query).toHaveBeenNthCalledWith(2, 'UPDATE documents SET status = ? WHERE id = ?', ['REVOKED', 55]);
        expect(consensusService.initiateConsensus).toHaveBeenCalledWith('REVOKE', { documentId: '55' });
        expect(mockConn.commit).toHaveBeenCalledTimes(1);
        expect(bc.getLatestBlock().type).toBe('REVOKE');
        expect(bc.checkDocument('a'.repeat(64))).toEqual({ isValid: false, status: 'REVOKED' });
    });

    it('п.10: попытка отзыва чужого документа другим эмитентом возвращает 403', async () => {
        const mockConn = {
            beginTransaction: jest.fn().mockResolvedValue(),
            query: jest.fn().mockResolvedValueOnce([[{ id: 55, issuer_id: 1 }]]),
            commit: jest.fn(),
            rollback: jest.fn().mockResolvedValue(),
            release: jest.fn()
        };
        pool.getConnection.mockResolvedValueOnce(mockConn);

        const app = buildApp({}, {});
        const res = await request(app)
            .post('/api/documents/revoke')
            .set('Authorization', `Bearer ${otherIssuerToken}`)
            .send({ documentId: 55 });

        expect(res.status).toBe(403);
        expect(res.body.error).toBe('Not authorized to revoke this document');
        expect(mockConn.rollback).toHaveBeenCalledTimes(1);
    });

    it('п.12, п.13, п.14, п.15: POST /api/validation/check проверяет VALID/REVOKED/NOT_FOUND и сохраняет историю в verification_requests', async () => {
        const bc = new Blockchain(chainFile);
        const validPdf = Buffer.from('%PDF-1.4 valid');
        const revokedPdf = Buffer.from('%PDF-1.4 revoked');
        const unknownPdf = Buffer.from('%PDF-1.4 unknown');

        const validHash = calculateFileHash(validPdf);
        const revokedHash = calculateFileHash(revokedPdf);

        bc.issueDocument('10', validHash, '1', '2');
        bc.issueDocument('11', revokedHash, '1', '2');
        bc.revokeDocument('11');

        const app = buildApp(bc);
        pool.query.mockResolvedValue([{ insertId: 1 }]);

        const r1 = await request(app)
            .post('/api/validation/check')
            .set('Authorization', `Bearer ${holderToken}`)
            .attach('document', validPdf, { filename: 'v.pdf', contentType: 'application/pdf' });
        expect(r1.status).toBe(200);
        expect(r1.body.status).toBe('VALID');
        expect(pool.query).toHaveBeenCalledWith(
            'INSERT INTO verification_requests (user_id, document_hash, result) VALUES (?, ?, ?)',
            [2, validHash, 'VALID']
        );

        const r2 = await request(app)
            .post('/api/validation/check')
            .attach('document', revokedPdf, { filename: 'r.pdf', contentType: 'application/pdf' });
        expect(r2.status).toBe(200);
        expect(r2.body.status).toBe('REVOKED');

        const r3 = await request(app)
            .post('/api/validation/check')
            .attach('document', unknownPdf, { filename: 'u.pdf', contentType: 'application/pdf' });
        expect(r3.status).toBe(200);
        expect(r3.body.status).toBe('NOT_FOUND');
    });

    it('п.11, п.16: getMyDocuments и getVerificationHistory формируют корректные SQL-запросы', async () => {
        pool.query.mockResolvedValueOnce([[{ id: 10 }]]);
        expect(await documentService.getMyDocuments(2, 'HOLDER')).toEqual([{ id: 10 }]);
        expect(pool.query).toHaveBeenLastCalledWith(
            'SELECT * FROM documents WHERE holder_id = ? ORDER BY issued_at DESC',
            [2]
        );

        pool.query.mockResolvedValueOnce([[{ id: 11 }]]);
        expect(await documentService.getMyDocuments(1, 'ISSUER')).toEqual([{ id: 11 }]);
        expect(pool.query).toHaveBeenLastCalledWith(
            'SELECT * FROM documents WHERE issuer_id = ? ORDER BY issued_at DESC',
            [1]
        );

        pool.query.mockResolvedValueOnce([[{ id: 99, result: 'VALID' }]]);
        expect(await validationService.getVerificationHistory(2)).toEqual([{ id: 99, result: 'VALID' }]);
        expect(pool.query).toHaveBeenLastCalledWith(
            'SELECT * FROM verification_requests WHERE user_id = ? ORDER BY created_at DESC',
            [2]
        );
    });

    it('GET /api/documents/download/:id отдаёт файл (200), если он существует и права HOLDER валидны', async () => {
        const origUploadsDir = config.UPLOADS_DIR;
        config.UPLOADS_DIR = tmpDir;
        const fileName = 'saved-diploma.pdf';
        fs.writeFileSync(path.join(tmpDir, fileName), Buffer.from('%PDF-1.4 content'));

        pool.query.mockResolvedValueOnce([[{
            id: 77,
            type: 'DIPLOMA',
            holder_id: 2,
            issuer_id: 1,
            status: 'VALID',
            file_name: fileName
        }]]);

        const app = buildApp({});
        const res = await request(app)
            .get('/api/documents/download/77')
            .set('Authorization', `Bearer ${holderToken}`);

        expect(res.status).toBe(200);
        expect(res.headers['content-disposition']).toContain('document_77_DIPLOMA.pdf');

        config.UPLOADS_DIR = origUploadsDir;
    });
});