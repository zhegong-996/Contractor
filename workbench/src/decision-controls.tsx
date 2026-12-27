import { api, uid, type Ticket } from './api.ts';
import { Button } from './components/button.tsx';
import { Input } from './components/input.tsx';
import { KnowledgeGrantStatus, short, useActions, useStored } from './ui.tsx';

type Question = Pick<Ticket['questions'][number], 'id' | 'title' | 'options'>;
type Grant = Ticket['requests'][number];

export function AnswerControls({ ticket, question, onExisting }: {
  ticket: string; question: Question; onExisting?: (reply: string) => void;
}) {
  const [text, setText, finish] = useStored('answer:' + ticket + ':' + question.id, '');
  const { busy, run } = useActions();
  async function answer(choice?: number) {
    if (busy || (choice === undefined && !text.trim())) return;
    const origin = window.location.hash;
    const response = await run(() => api<{ status: 'submitted' | 'already-handled'; reply?: string }>('ticket/' + ticket + '/answer',
      { card: question.id, nonce: uid(), ...(choice === undefined ? { text: text.trim() } : { choice }) }),
      result => result.status === 'already-handled' ? '问题已处理，已保留原答复' : '答复已提交');
    if (response?.status === 'submitted') finish('');
    if (response?.status !== 'already-handled' || !response.reply || window.location.hash !== origin) return;
    if (onExisting) { onExisting(response.reply); return; }
    const [path, query] = origin.split('?');
    const params = new URLSearchParams(query);
    params.set('reply', response.reply);
    window.location.hash = path + '?' + params;
  }
  return <>
    {question.options.length > 0 && <div className="actions">
      {question.options.map((value, i) => <Button key={i} size="sm" type="button" variant="outline"
        disabled={busy} onClick={() => void answer(i)}>{value}</Button>)}
    </div>}
    <form className="reply-form" onSubmit={event => { event.preventDefault(); void answer(); }}>
      <Input aria-label={'答复：' + question.title} placeholder="补充答复" value={text} onChange={e => setText(e.target.value)} maxLength={3500} />
      <Button size="sm" type="submit" disabled={busy || !text.trim()}>回复 Agent</Button>
    </form>
  </>;
}

export function GrantScope({ request }: { request: Grant }) {
  return <>
    <div><strong>{request.title}</strong><p>{request.readerOwner || '原执行者'} · {request.purpose === 'review' ? '仅查阅本版成果' : '仅本工单执行'} · 版本 {short(request.revision)}</p></div>
    <KnowledgeGrantStatus {...request} />
  </>;
}

export function GrantButton({ ticket, request }: { ticket: string; request: Grant }) {
  const { busy, run } = useActions();
  if (!request.canGrant) return null;
  return <Button type="button" size="sm" disabled={busy} onClick={() => void run(() =>
    api('ticket/' + ticket + '/access/' + request.id, { state: 'granted', hours: request.hours }), '已授权本工单')}>
    授权 {request.hours} 小时
  </Button>;
}

export function AcceptDevelopment({ ticket, offer }: { ticket: string; offer: string }) {
  const { busy, run } = useActions();
  return <Button size="sm" type="button" disabled={busy} onClick={() => void run(() =>
    api('ticket/' + ticket + '/approve-development', { offer }), '已确认接单')}>接单</Button>;
}
