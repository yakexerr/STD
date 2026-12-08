const express = require('express');
const { authenticateToken, requireRole } = require('../middleware/auth');
const upload = require('../middleware/upload');
const documentService = require('../services/documentService');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const config = require('../config');

router.post('/issue', upload.single('document'), authenticateToken, requireRole('ISSUER'), async (req, res) => {
    try {
        const { type, holderEmail } = req.body;
        if (!req.file) return res.status(400).json({ error: 'Document file is required' });
        if (!type || !['CERTIFICATE', 'DIPLOMA'].includes(type)) return res.status(400).json({ error: 'Type must be CERTIFICATE or DIPLOMA' });
        if (!holderEmail) return res.status(400).json({ error: 'Holder email is required' });

        const blockchain = req.app.get('blockchain');
        const consensusService = req.app.get('consensusService'); // <-- Берем сервис консенсуса

        const result = await documentService.issueDocument(
            blockchain, consensusService, req.user.id, type, holderEmail, req.file
        );
        res.status(201).json(result);
    } catch (error) {
        if (error.message.includes('not found') || error.message.includes('already exists') || error.message.includes('must have')) {
            return res.status(400).json({ error: error.message });
        }
        if (error.message.includes('Consensus failed')) {
            return res.status(503).json({ error: 'Network consensus failed. Document not issued.' });
        }
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/revoke', authenticateToken, requireRole('ISSUER'), async (req, res) => {
    try {
        const { documentId } = req.body;
        if (!documentId) return res.status(400).json({ error: 'Document ID is required' });

        const blockchain = req.app.get('blockchain');
        const consensusService = req.app.get('consensusService');

        const result = await documentService.revokeDocument(blockchain, consensusService, req.user.id, documentId);
        res.status(200).json(result);
    } catch (error) {
        if (error.message.includes('not found') || error.message.toLowerCase().includes('not authorized')) return res.status(403).json({ error: error.message });
        if (error.message.includes('Consensus failed')) return res.status(503).json({ error: 'Network consensus failed.' });
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.get('/my', authenticateToken, async (req, res) => {
    try {
        const documents = await documentService.getMyDocuments(req.user.id, req.user.role);
        res.status(200).json({ documents });
    } catch (error) {
        res.status(500).json({ error: 'Internal server error' });
    }
});

/**
 * Скачивание файла документа.
 * @route GET /api/documents/download/:id
 */
router.get('/download/:id', authenticateToken, async (req, res) => {
    try {
        const documentId = req.params.id;
        const result = await documentService.getDocumentForDownload(req.user.id, req.user.role, documentId);
        
        // Формируем полный путь к файлу
        const filePath = path.join(config.UPLOADS_DIR, result.file_name);
        
        // Проверяем, существует ли файл на диске
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'File not found on server disk' });
        }

        // Отдаем файл клиенту (браузер сам начнет скачивание)
        res.download(filePath, `document_${result.id}_${result.type}.pdf`);
    } catch (error) {
        if (error.message.includes('not found') || error.message.toLowerCase().includes('access denied')) {
            return res.status(403).json({ error: error.message });
        }
        res.status(500).json({ error: 'Internal server error' });
    }
});

module.exports = router;