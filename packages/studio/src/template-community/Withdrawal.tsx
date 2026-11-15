import {useState} from 'react';
import {useCommunity} from './context.js';
import {useOperation} from './hooks.js';
import type {HubClient} from './model.js';
import {ErrorNotice} from './shared.js';

export function Withdrawal({client, templateId, csrfToken, withdrawn = false, onWithdraw}: {client: HubClient; templateId: string; csrfToken: string; withdrawn?: boolean; onWithdraw?: () => void}) {
  const {t} = useCommunity();
  const [view, setView] = useState<'idle' | 'confirming' | 'withdrawn'>('idle');
  const operation = useOperation();
  async function withdraw() {
    const result = await operation.run(`withdraw:${templateId}`, (signal, idempotencyKey) => client.withdraw(templateId, {csrfToken, signal, idempotencyKey}));
    if (result) {setView('withdrawn'); onWithdraw?.();}
  }
  if (withdrawn || view === 'withdrawn') return <p className="hub-withdrawn" role="status">{t('模板已停止新的公开授权。缓存与已下载副本不会立即收回。')}</p>;
  return <div className="hub-withdrawal">
    {view === 'idle' ? <button data-telemetry-id="studio.community.withdrawal.confirm-withdrawal" className="hub-button hub-danger" onClick={() => setView('confirming')}>{t('下架模板')}</button>
      : <div className="hub-withdraw-confirm"><p>{t('下架将停止此模板的新发现、运行与下载授权。已发出的链接、缓存和下载副本仍可能可用。')}</p>
        <button data-telemetry-id="studio.community.withdrawal.withdraw" className="hub-button hub-danger" disabled={operation.pending} onClick={() => void withdraw()}>{t('确认下架整个模板')}</button><button data-telemetry-id="studio.community.withdrawal.keep-published" className="hub-button" disabled={operation.pending} onClick={() => setView('idle')}>{t('保留公开')}</button>
      </div>}
    {operation.error != null && <ErrorNotice error={operation.error}/>}
  </div>;
}
