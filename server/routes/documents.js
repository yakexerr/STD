'use strict';

const express = require('express');
const { authenticateToken, requireRole } = require('../middleware/auth');
const upload = require('../middleware/upload');
const documentService = require('../services/documentService');
const config = require('../config');
const eventService = require('../services/eventService'); 

const router = express.Router();

/**
 * Выпуск нового документа.
 * Если запрос пришёл на валидатора — пересылает лидеру.
 */
router.post('/issue',
    upload.single('document'),
    authenticateToken,
    requireRole('ISSUER'),
    async (req, res) => {
        try {
            const { type, holderEmail } = req.body;

            if (!req.file) {
                return res.status(400).json({ error: 'Document file is required' });
            }
            if (!type || !['CERTIFICATE', 'DIPLOMA'].includes(type)) {
                return res.status(400).json({ error: 'Type must be CERTIFICATE or DIPLOMA' });
            }
            if (!holderEmail) {
                return res.status(400).json({ error: 'Holder email is required' });
            }

            // ====== ПЕРЕСЫЛКА ЛИДЕРУ ======
            if (config.ROLE !== 'leader') {
                try {
                    console.log(`[forward] Node ${config.NODE_ID} forwarding ISSUE request (user: ${req.user.email}) to leader ${config.LEADER_URL}`);
                    
                    const form = new FormData();
                    form.append('document', new Blob([req.file.buffer], { type: req.file.mimetype || 'application/pdf' }), req.file.originalname);
                    form.append('type', type);
                    form.append('holderEmail', holderEmail);

                    const leaderRes = await fetch(`${config.LEADER_URL}/api/documents/issue`, {
                        method: 'POST',
                        headers: {
                            'Authorization': req.headers.authorization || '',
                            'x-forwarded-by': config.NODE_ID
                        },
                        body: form
                    });

                    const data = await leaderRes.json();
                    return res.status(leaderRes.status).json(data);
                } catch (fetchErr) {
                    // Если Лидер выключен (ECONNREFUSED)
                    eventService.log('ERROR', `Не удалось связаться с Лидером (${config.LEADER_URL}). Возможно, он выключен.`);
                    return res.status(503).json({ error: 'Leader is unreachable' });
                }
            }
            // ===============================

            // Только лидер создаёт блок
            const blockchain = req.app.get('blockchain');
            const consensusService = req.app.get('consensusService');
            const result = await documentService.issueDocument(
                blockchain, consensusService, req.user.id, type, holderEmail, req.file
            );
            res.status(201).json(result);
        } catch (error) {
            console.error('ISSUE ERROR:', error.message);
            if (error.message.includes('already exists')) {
                eventService.log('WARNING', `Попытка добавить существующий документ.`);
            }
            if (error.message.includes('not found') ||
                error.message.includes('already exists') ||
                error.message.includes('must have') ||
                error.message.includes('Document already exists')) {
                return res.status(400).json({ error: error.message });
            }
            if (error.message.includes('Consensus failed')) {
                return res.status(503).json({ error: 'Network consensus failed. Document not issued.' });
            }
            res.status(500).json({ error: 'Internal server error' });
        }
    }
);

/**
 * Отзыв документа. Аналогично: пересылаем лидеру, если мы валидатор.
 */
router.post('/revoke', authenticateToken, requireRole('ISSUER'), async (req, res) => {
    try {
        const { documentId } = req.body;
        if (!documentId) {
            return res.status(400).json({ error: 'Document ID is required' });
        }

        // ====== ПЕРЕСЫЛКА ЛИДЕРУ ======
        if (config.ROLE !== 'leader') {
            console.log(`[forward] Node ${config.NODE_ID} forwarding REVOKE request (docId: ${documentId}) to leader ${config.LEADER_URL}`);
            
            const leaderRes = await fetch(`${config.LEADER_URL}/api/documents/revoke`, {
                method: 'POST',
                headers: {
                    'Authorization': req.headers.authorization || '',
                    'Content-Type': 'application/json',
                    'x-forwarded-by': config.NODE_ID
                },
                body: JSON.stringify({ documentId })
            });

            const data = await leaderRes.json();
            return res.status(leaderRes.status).json(data);
        }
        // ===============================

        const blockchain = req.app.get('blockchain');
        const consensusService = req.app.get('consensusService');
        const result = await documentService.revokeDocument(blockchain, consensusService, req.user.id, documentId);
        res.status(200).json(result);
    } catch (error) {
        if (error.message.includes('not found') || error.message.includes('not authorized')) {
            return res.status(403).json({ error: error.message });
        }
        if (error.message.includes('Consensus failed')) {
            return res.status(503).json({ error: 'Network consensus failed.' });
        }
        res.status(500).json({ error: 'Internal server error' });
    }
});

/**
 * Получение списка документов — локальная операция, форвардинг не нужен.
 */
router.get('/my', authenticateToken, async (req, res) => {
    try {
        const documents = await documentService.getMyDocuments(req.user.id, req.user.role);
        res.status(200).json({ documents });
    } catch (error) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

/**
 * Скачивание — локальная операция.
 */
const path = require('path');
const fs = require('fs');

router.get('/download/:id', authenticateToken, async (req, res) => {
    try {
        const documentId = req.params.id;
        const result = await documentService.getDocumentForDownload(req.user.id, req.user.role, documentId);
        const filePath = path.join(config.UPLOADS_DIR, result.file_name);
        
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'File not found on server disk' });
        }
        res.download(filePath, `document_${result.id}_${result.type}.pdf`);
    } catch (error) {
        if (error.message.includes('not found') || error.message.includes('Access denied') || error.message.includes('revoked')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;