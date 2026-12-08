import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi, describe, it, expect, beforeEach } from 'vitest';
import App from './App';
import api from './services/api';

vi.mock('./services/api', () => ({
    default: {
        auth: { login: vi.fn(), register: vi.fn() },
        documents: {
            getMy: vi.fn(),
            issue: vi.fn(),
            revoke: vi.fn(),
            download: vi.fn()
        },
        validation: {
            check: vi.fn(),
            getHistory: vi.fn()
        }
    }
}));

describe('UI Checklist Coverage (пп. 25–28)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        window.history.pushState({}, '', '/');
    });

    it('п.28: перенаправляет неавторизованного пользователя с /account на /login', async () => {
        window.history.pushState({}, '', '/account');
        render(<App />);
        expect(await screen.findByText('Вход в систему')).toBeInTheDocument();
    });

    it('п.25: рендерит кабинет ISSUER с формой выпуска и таблицей с кнопкой «Отозвать»', async () => {
        localStorage.setItem('token', 'jwt-issuer');
        localStorage.setItem('user', JSON.stringify({ id: 1, email: 'uni@test.ru', role: 'ISSUER' }));
        api.documents.getMy.mockResolvedValue({
            data: {
                documents: [{
                    id: 10,
                    type: 'DIPLOMA',
                    holder_id: 2,
                    document_hash: 'a'.repeat(64),
                    status: 'VALID',
                    issued_at: '2026-01-01T00:00:00Z'
                }]
            }
        });
        api.validation.getHistory.mockResolvedValue({ data: { requests: [] } });

        window.history.pushState({}, '', '/account');
        render(<App />);

        expect(await screen.findByText('Выпуск нового документа')).toBeInTheDocument();
        expect(screen.getByText('Выпущенные документы')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Отозвать' })).toBeInTheDocument();
    });

    it('п.26: рендерит кабинет HOLDER с таблицей «Мои документы» и кнопкой «Скачать»', async () => {
        localStorage.setItem('token', 'jwt-holder');
        localStorage.setItem('user', JSON.stringify({ id: 2, email: 'student@test.ru', role: 'HOLDER' }));
        api.documents.getMy.mockResolvedValue({
            data: {
                documents: [{
                    id: 10,
                    type: 'CERTIFICATE',
                    issuer_id: 1,
                    document_hash: 'b'.repeat(64),
                    status: 'VALID',
                    issued_at: '2026-01-01T00:00:00Z'
                }]
            }
        });
        api.validation.getHistory.mockResolvedValue({ data: { requests: [] } });

        window.history.pushState({}, '', '/account');
        render(<App />);

        expect(await screen.findByText('Мои документы')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Скачать' })).toBeInTheDocument();
        expect(screen.queryByText('Выпуск нового документа')).not.toBeInTheDocument();
    });

    it('п.27: страница /validation отображает статусы VALID, REVOKED и NOT_FOUND', async () => {
        window.history.pushState({}, '', '/validation');
        const { container } = render(<App />);

        const input = container.querySelector('input[type="file"]');
        const file = new File(['%PDF-1.4'], 'diploma.pdf', { type: 'application/pdf' });
        fireEvent.change(input, { target: { files: [file] } });

        const submitBtn = screen.getByRole('button', { name: 'Проверить подлинность' });

        api.validation.check.mockResolvedValueOnce({ data: { status: 'VALID', message: 'Document is authentic' } });
        fireEvent.click(submitBtn);
        expect(await screen.findByText('Документ подлинный')).toBeInTheDocument();

        api.validation.check.mockResolvedValueOnce({ data: { status: 'REVOKED', message: 'Document has been revoked' } });
        fireEvent.click(submitBtn);
        await waitFor(() => expect(screen.getByText('Документ отозван')).toBeInTheDocument());

        api.validation.check.mockResolvedValueOnce({ data: { status: 'NOT_FOUND', message: 'Document not found' } });
        fireEvent.click(submitBtn);
        await waitFor(() => expect(screen.getByText('Документ не найден')).toBeInTheDocument());
    });
});