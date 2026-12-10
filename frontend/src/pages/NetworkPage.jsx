import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';

export default function NetworkPage() {
    const [status, setStatus] = useState(null);
    const [blocks, setBlocks] = useState([]);
    const [events, setEvents] = useState([]);
    const [error, setError] = useState('');
    const navigate = useNavigate();
    const { user } = useAuth(); // Чтобы знать, авторизован ли пользователь для кнопки "Добавить запись"

    const loadData = async () => {
        try {
            const [statusRes, blocksRes, eventsRes] = await Promise.all([
                api.dashboard.getStatus(),
                api.dashboard.getBlocks(),
                api.dashboard.getEvents()
            ]);
            setStatus(statusRes.data);
            setBlocks(blocksRes.data.blocks);
            setEvents(eventsRes.data.events);
            setError('');
        } catch (err) {
            setError('Не удалось загрузить данные дашборда. Проверьте подключение к ноде.');
        }
    };

    useEffect(() => {
        loadData();
        const interval = setInterval(loadData, 3000); // Обновление каждые 3 секунды
        return () => clearInterval(interval);
    }, []);

    if (error) return <div className="container"><div className="error-message">{error}</div></div>;
    if (!status) return <div className="container"><p>Загрузка данных сети...</p></div>;

    return (
        <div className="container container-wide">
            <div className="account-header">
                <div className="account-header-info">
                    <h2 className="account-title">Панель управления сетью</h2>
                    <div className="account-meta">
                        <span><strong>Текущая нода:</strong> {status.currentNodeId} ({status.role === 'leader' ? 'Лидер' : 'Валидатор'})</span>
                        <span className="meta-divider">•</span>
                        <span><strong>Длина цепочки:</strong> {status.chainLength} блоков</span>
                    </div>
                </div>
                <div className="account-header-actions">
                    {user && (
                        <button className="btn btn-primary btn-header" onClick={() => navigate('/account')}>
                            Добавить запись
                        </button>
                    )}
                    <button className="btn btn-secondary btn-header" onClick={() => navigate('/account')}>
                        Назад
                    </button>
                </div>
            </div>

            <div style={{ display: 'flex', gap: '20px', marginTop: '20px', flexWrap: 'wrap' }}>
                {/* Статус нод */}
                <section className="section" style={{ flex: '1 1 300px' }}>
                    <h3>Узлы сети (Nodes)</h3>
                    <div className="node-list" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ background: '#e0f7fa', padding: '12px', borderRadius: '6px', border: '1px solid #b2ebf2' }}>
                            <strong>{status.currentNodeId}</strong> (Вы) - {status.role === 'leader' ? 'Лидер' : 'Валидатор'} - ✅ ONLINE
                        </div>
                        {status.peers.map((peer, idx) => (
                            <div key={idx} style={{ padding: '12px', border: '1px solid #e0e0e0', borderRadius: '6px', background: peer.online ? '#f1f8e9' : '#ffebee' }}>
                                <strong>{peer.url}</strong> - {peer.online ? `✅ ONLINE (Высота: ${peer.chainLength})` : '❌ OFFLINE'}
                            </div>
                        ))}
                    </div>
                </section>

                {/* События и ошибки */}
                <section className="section" style={{ flex: '1 1 300px' }}>
                    <h3>События и ошибки (Live)</h3>
                    <div style={{ maxHeight: '300px', overflowY: 'auto', background: '#ffffff', color: '#000000', padding: '10px', borderWidth: '1px', borderColor: '#000000', borderRadius: '4px', fontFamily: 'monospace' }}>
                        {events.length === 0 ? <p>Нет событий</p> : events.map(e => (
                            <div key={e.id} style={{ marginBottom: '5px', color: e.type === 'ERROR' ? '#7b0000' : e.type === 'WARNING' ? '#5c6400' : '#005415' }}>
                                [{new Date(e.timestamp).toLocaleTimeString()}] [{e.type}] {e.message}
                            </div>
                        ))}
                    </div>
                </section>
            </div>

            {/* Блоки */}
            <section className="section" style={{ marginTop: '20px' }}>
                <h3>Последние блоки в цепочке (Топ-20)</h3>
                <table className="table">
                    <thead>
                        <tr>
                            <th>Индекс</th>
                            <th>Тип</th>
                            <th>Хэш (сокр.)</th>
                            <th>Пред. хэш (сокр.)</th>
                            <th>Дата</th>
                        </tr>
                    </thead>
                    <tbody>
                        {blocks.map((block) => (
                            <tr key={block.hash}>
                                <td><strong>#{block.index}</strong></td>
                                <td>{block.type}</td>
                                <td style={{ fontFamily: 'monospace' }} title={block.hash}>{block.hash.substring(0, 10)}...</td>
                                <td style={{ fontFamily: 'monospace' }} title={block.previousHash}>{block.previousHash.substring(0, 10)}...</td>
                                <td>{new Date(block.timestamp).toLocaleString('ru-RU')}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </section>
        </div>
    );
}