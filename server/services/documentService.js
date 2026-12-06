'use strict';

const fs = require('fs').promises;
const path = require('path');
const pool = require('../db');
const config = require('../config');
const { calculateFileHash } = require('../utils/fileUtils');

/**
 * Выпускает новый документ с использованием транзакций и консенсуса.
 */
async function issueDocument(blockchain, consensusService, issuerId, type, holderEmail, file) {
    const [holders] = await pool.query('SELECT id, role FROM users WHERE email = ?', [holderEmail]);

    if (holders.length === 0) throw new Error('Holder not found');
    const holder = holders[0];
    if (holder.role !== 'HOLDER') throw new Error('User must have HOLDER role');

    const holderId = holder.id;
    const crypto = require('crypto');
    const fileUUID = crypto.randomUUID();
    const fileName = `${fileUUID}.pdf`;
    const filePath = path.join(config.UPLOADS_DIR, fileName);

    await fs.writeFile(filePath, file.buffer);
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const documentHash = calculateFileHash(file.buffer);

        // 1. Вставляем в БД (пока как бы во временную транзакцию)
        const [result] = await connection.query(
            'INSERT INTO documents (type, issuer_id, holder_id, file_name, document_hash) VALUES (?, ?, ?, ?, ?)',
            [type, issuerId, holderId, fileName, documentHash]
        );

        const dbDocumentId = result.insertId;

        // 2. Запускаем консенсус!
        console.log(`[documentService] Starting consensus for document ${dbDocumentId}...`);
        const consensusResult = await consensusService.initiateConsensus('ISSUE', {
            documentId: dbDocumentId.toString(),
            documentHash: documentHash,
            issuerId: issuerId.toString(),
            holderId: holderId.toString()
        });

        if (!consensusResult.success) {
            throw new Error(`Consensus failed: ${consensusResult.reason}`);
        }

        // 3. Только если кворум собран - коммитим БД
        await connection.commit();

        return {
            documentId: dbDocumentId,
            message: 'Document issued successfully'
        };
    } catch (error) {
        await connection.rollback();
        try { await fs.unlink(filePath); } catch (e) {}
        throw error;
    } finally {
        connection.release();
    }
}

/**
 * Отзывает документ.
 */
async function revokeDocument(blockchain, consensusService, issuerId, documentId) {
    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const [documents] = await connection.query('SELECT * FROM documents WHERE id = ?', [documentId]);
        if (documents.length === 0) throw new Error('Document not found');

        const document = documents[0];
        if (document.issuer_id !== issuerId) throw new Error('Not authorized to revoke this document');

        // 1. Меняем статус в БД
        await connection.query('UPDATE documents SET status = ? WHERE id = ?', ['REVOKED', documentId]);

        // 2. Запускаем консенсус
        const consensusResult = await consensusService.initiateConsensus('REVOKE', {
            documentId: documentId.toString()
        });

        if (!consensusResult.success) {
            throw new Error(`Consensus failed: ${consensusResult.reason}`);
        }

        // 3. Коммитим БД
        await connection.commit();
        return { message: 'Document revoked successfully' };
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

async function getMyDocuments(userId, role) {
    let query;
    if (role === 'HOLDER') query = 'SELECT * FROM documents WHERE holder_id = ? ORDER BY issued_at DESC';
    else if (role === 'ISSUER') query = 'SELECT * FROM documents WHERE issuer_id = ? ORDER BY issued_at DESC';
    else return [];
    const [documents] = await pool.query(query, [userId]);
    return documents;
}

/**
 * Получает документ для скачивания с проверкой прав доступа.
 * HOLDER может скачать только свои документы, ISSUER — только выпущенные им.
 */
async function getDocumentForDownload(userId, role, documentId) {
    const [docs] = await pool.query('SELECT * FROM documents WHERE id = ?', [documentId]);
    if (docs.length === 0) throw new Error('Document not found');
    
    const doc = docs[0];

    if (doc.status === 'REVOKED') {
        throw new Error('Document is revoked and cannot be downloaded');
    }
    
    // Проверка прав
    if (role === 'HOLDER' && doc.holder_id !== userId) {
        throw new Error('Access denied: you are not the holder of this document');
    }
    if (role === 'ISSUER' && doc.issuer_id !== userId) {
        throw new Error('Access denied: you are not the issuer of this document');
    }
    
    return doc;
}

module.exports = { issueDocument, revokeDocument, getMyDocuments, getDocumentForDownload };