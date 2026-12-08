'use strict';

const { Blockchain, Block } = require('../blockchain');
const fs = require('fs');

jest.mock('fs', () => ({
    existsSync: jest.fn(() => false),
    mkdirSync: jest.fn(),
    readFileSync: jest.fn(() => '[]'),
    writeFileSync: jest.fn()
}));

const VALID_HASH = 'a'.repeat(64);
const VALID_HASH_2 = 'b'.repeat(64);

describe('Blockchain Extended Suite (Sprint 5)', () => {
    let bc;

    beforeEach(() => {
        jest.clearAllMocks();
        fs.existsSync.mockReturnValue(false);
        fs.readFileSync.mockReturnValue('[]');
        bc = new Blockchain('dummy-path.json');
    });

    it('должен вычислять одинаковый хэш независимо от порядка ключей в data', () => {
        const ts = '2026-01-01T00:00:00.000Z';
        const b1 = new Block(1, ts, 'ISSUE', { b: 2, a: 1, nested: { z: 9, m: 5 } }, '0');
        const b2 = new Block(1, ts, 'ISSUE', { nested: { m: 5, z: 9 }, a: 1, b: 2 }, '0');
        expect(b1.hash).toBe(b2.hash);
        expect(b1.hash).toHaveLength(64);
    });

    it('toJSON должен возвращать все поля блока', () => {
        expect(bc.getLatestBlock().toJSON()).toEqual({
            index: 0,
            timestamp: expect.any(String),
            type: 'BEGIN',
            data: {},
            previousHash: '0',
            hash: expect.stringMatching(/^[a-f0-9]{64}$/)
        });
    });

    it('load() должен создавать genesis-блок при пустом файле, загружать валидную цепочку и отклонять битый JSON', () => {
        fs.existsSync.mockReturnValue(true);
        fs.readFileSync.mockReturnValue('   \n  ');
        const loadedEmpty = new Blockchain('empty.json');
        expect(loadedEmpty.getChainLength()).toBe(1);

        bc.issueDocument('doc-1', VALID_HASH, 'issuer-1', 'holder-1');
        fs.readFileSync.mockReturnValue(JSON.stringify(bc.chain));
        const loadedValid = new Blockchain('valid.json');
        expect(loadedValid.getChainLength()).toBe(2);
        expect(loadedValid.checkDocument(VALID_HASH)).toEqual({ isValid: true, status: 'VALID' });

        fs.readFileSync.mockReturnValue('{"not":"an array"}');
        expect(() => new Blockchain('bad.json')).toThrow('Blockchain file is corrupted: expected an array');

        fs.readFileSync.mockReturnValue('{broken json');
        expect(() => new Blockchain('broken.json')).toThrow(/Failed to load blockchain:/);
    });

    it('issueDocument/revokeDocument/checkDocument должны валидировать входные типы, целостность и состояния', () => {
        expect(() => bc.issueDocument('', 'h', 'i', 'u')).toThrow(TypeError);
        expect(() => bc.issueDocument('d', ' ', 'i', 'u')).toThrow(TypeError);
        expect(() => bc.issueDocument('d', 'h', null, 'u')).toThrow(TypeError);
        expect(() => bc.issueDocument('d', 'h', 'i', 123)).toThrow(TypeError);

        expect(() => bc.revokeDocument('')).toThrow(TypeError);
        expect(() => bc.revokeDocument('unknown-doc')).toThrow('Document unknown-doc not found');

        bc.issueDocument('doc-1', VALID_HASH, 'issuer-1', 'holder-1');
        bc.revokeDocument('doc-1');
        expect(() => bc.revokeDocument('doc-1')).toThrow('Document doc-1 already revoked');

        expect(() => bc.checkDocument('')).toThrow(TypeError);
        expect(bc.checkDocument('missing-hash')).toEqual({ isValid: false, status: 'NOT_FOUND' });

        bc.chain[1].data.documentHash = 'tampered';
        expect(() => bc.issueDocument('doc-2', VALID_HASH_2, 'issuer-1', 'holder-1')).toThrow(/Blockchain integrity check failed/);
        expect(() => bc.revokeDocument('doc-1')).toThrow(/Blockchain integrity check failed/);
    });

    it('validateChain должен выявлять пустую цепочку, подмену genesis и разрыв связей', () => {
        bc.chain = [];
        expect(bc.validateChain().error.reason).toBe('Blockchain is empty');

        bc = new Blockchain('dummy.json');
        bc.chain[0].type = 'ISSUE';
        expect(bc.validateChain().error.reason).toContain('Genesis block has invalid type');

        bc = new Blockchain('dummy.json');
        bc.chain[0].previousHash = '123';
        expect(bc.validateChain().error.reason).toContain('Genesis block has invalid previousHash');

        bc = new Blockchain('dummy.json');
        bc.chain[0].index = 5;
        expect(bc.validateChain().error.reason).toContain('Genesis block has invalid index');

        bc = new Blockchain('dummy.json');
        bc.issueDocument('doc-1', VALID_HASH, 'issuer-1', 'holder-1');
        bc.chain[1].previousHash = 'wrong-prev-hash';
        expect(bc.validateChain().error.reason).toContain('previousHash mismatch');

        bc = new Blockchain('dummy.json');
        bc.issueDocument('doc-1', VALID_HASH, 'issuer-1', 'holder-1');
        bc.chain[1].index = 99;
        expect(bc.validateChain().error.reason).toContain('Index sequence broken');

        bc = new Blockchain('dummy.json');
        bc.issueDocument('doc-1', VALID_HASH, 'issuer-1', 'holder-1');
        bc.chain[1].data.documentHash = 'tampered-hash';
        expect(() => bc.checkDocument(VALID_HASH)).toThrow(/Blockchain integrity check failed/);
    });

    describe('Sprint 5: getBlocks, getChainFingerprint, replaceChain, addExternalBlock', () => {
        it('getBlocks возвращает срез цепочки и пустой массив при выходе за границы', () => {
            bc.issueDocument('doc-1', VALID_HASH, '1', '2');
            bc.issueDocument('doc-2', VALID_HASH_2, '1', '2');

            expect(bc.getBlocks(0, 2)).toHaveLength(2);
            expect(bc.getBlocks(1, 10)).toHaveLength(2);
            expect(bc.getBlocks(10, 5)).toEqual([]);
        });

        it('getChainFingerprint возвращает детерминированный SHA-256 отпечаток цепочки', () => {
            const fp1 = bc.getChainFingerprint();
            bc.issueDocument('doc-1', VALID_HASH, '1', '2');
            const fp2 = bc.getChainFingerprint();

            expect(fp1).toMatch(/^[a-f0-9]{64}$/);
            expect(fp2).toMatch(/^[a-f0-9]{64}$/);
            expect(fp1).not.toBe(fp2);
        });

        it('replaceChain корректно валидирует длину, force-флаг, генезис и целостность', () => {
            const bcOther = new Blockchain('other.json');
            bcOther.issueDocument('doc-1', VALID_HASH, '1', '2');
            const longerChain = bcOther.chain.map(b => b.toJSON());

            expect(bc.replaceChain('not-an-array')).toBe(false);
            expect(bc.replaceChain([bc.chain[0].toJSON()], false)).toBe(false);
            expect(bc.replaceChain(longerChain, false)).toBe(true);
            expect(bc.getChainLength()).toBe(2);

            const bcAlt = new Blockchain('alt.json');
            bcAlt.issueDocument('doc-alt', VALID_HASH_2, '1', '3');
            expect(bc.replaceChain(bcAlt.chain.map(b => b.toJSON()), true)).toBe(true);
            expect(bc.checkDocument(VALID_HASH_2).status).toBe('VALID');

            const tampered = bcAlt.chain.map(b => b.toJSON());
            tampered[1].data.holderId = 'hacker';
            expect(bc.replaceChain(tampered, true)).toBe(false);

            const badGenesis = [new Block(0, '2026-01-01T00:00:00.000Z', 'BEGIN', {}, '999').toJSON()];
            expect(bc.replaceChain(badGenesis, true)).toBe(false);
        });

        it('addExternalBlock принимает валидный ISSUE и REVOKE блок и отклоняет дубли/конфликты/битые форматы', () => {
            const genesis = bc.getLatestBlock();
            const issueBlock = new Block(
                1,
                '2026-01-02T00:00:00.000Z',
                'ISSUE',
                { documentId: 'doc-10', documentHash: VALID_HASH, issuerId: '1', holderId: '2' },
                genesis.hash
            ).toJSON();

            expect(bc.addExternalBlock(issueBlock)).toEqual({ accepted: true, chainLength: 2 });
            expect(bc.addExternalBlock(issueBlock)).toEqual({ accepted: false, reason: 'DUPLICATE_BLOCK', chainLength: 2 });

            const conflict = new Block(
                1,
                '2026-01-02T00:00:01.000Z',
                'ISSUE',
                { documentId: 'doc-99', documentHash: VALID_HASH_2, issuerId: '1', holderId: '2' },
                genesis.hash
            ).toJSON();
            expect(() => bc.addExternalBlock(conflict)).toThrow(/Block conflict at index 1/);

            const revokeBlock = new Block(
                2,
                '2026-01-03T00:00:00.000Z',
                'REVOKE',
                { documentId: 'doc-10' },
                issueBlock.hash
            ).toJSON();
            expect(bc.addExternalBlock(revokeBlock)).toEqual({ accepted: true, chainLength: 3 });

            const revokeAgain = new Block(
                3,
                '2026-01-04T00:00:00.000Z',
                'REVOKE',
                { documentId: 'doc-10' },
                revokeBlock.hash
            ).toJSON();
            expect(() => bc.addExternalBlock(revokeAgain)).toThrow(/already revoked/);

            expect(() => bc.addExternalBlock(null)).toThrow(/Block must be a non-null object/);
            expect(() => bc.addExternalBlock({ index: 0 })).toThrow(/Missing required field/);
            expect(() => bc.addExternalBlock({ ...issueBlock, index: -1 })).toThrow(/integer >= 0/);
            expect(() => bc.addExternalBlock({ ...issueBlock, timestamp: ' ' })).toThrow(/non-empty string/);
            expect(() => bc.addExternalBlock({ ...issueBlock, type: 'BEGIN' })).toThrow(/not allowed from network/);
            expect(() => bc.addExternalBlock({
                ...issueBlock,
                data: { documentId: 'doc-x', documentHash: 'short', issuerId: '1', holderId: '2' }
            })).toThrow(/64 lowercase hex/);

            const gapBlock = new Block(
                10,
                '2026-01-05T00:00:00.000Z',
                'ISSUE',
                { documentId: 'doc-gap', documentHash: VALID_HASH_2, issuerId: '1', holderId: '2' },
                revokeBlock.hash
            ).toJSON();
            expect(() => bc.addExternalBlock(gapBlock)).toThrow(/Chain gap/);

            const badPrev = new Block(
                3,
                '2026-01-05T00:00:00.000Z',
                'ISSUE',
                { documentId: 'doc-badprev', documentHash: VALID_HASH_2, issuerId: '1', holderId: '2' },
                'f'.repeat(64)
            ).toJSON();
            expect(() => bc.addExternalBlock(badPrev)).toThrow(/previousHash does not match/);
            expect(() => bc.addExternalBlock({ ...badPrev, hash: '0'.repeat(64) })).toThrow(/does not match recalculated hash/);

            bc.chain[1].data.holderId = 'tampered';
            expect(() => bc.addExternalBlock(badPrev)).toThrow(/Local blockchain integrity check failed/);
        });
    });
});