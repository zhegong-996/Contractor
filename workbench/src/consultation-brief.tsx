import { ArrowUpRight, UsersRound } from 'lucide-react';
import type { ConversationMessage } from './api.ts';
import { compareAnswers } from './consultation-summary.ts';
import { routeFor, withConversationOrigin, type Route } from './navigation.ts';
import { SignedTopicReply } from './octop/SignedTopicReply.tsx';
import { recoveryLabel } from './ui.tsx';

export function ConsultationBrief({ replies, route }: {
  replies: NonNullable<ConversationMessage['consultations']>; route: Route;
}) {
  if (replies.length < 2) return replies.map(reply => <SignedTopicReply key={reply.ticket} origin={route} reply={reply} />);
  const summary = compareAnswers(replies);
  const complete = summary.quotes.length;
  return <section className="consultation-brief" aria-label="联合咨询">
    <header><UsersRound size={16} /><strong>联合咨询</strong>
      <span role="status">{complete} / {replies.length} 已回复</span></header>
    {summary.conflicts.length > 0 && <p className="difference">结论不同，请核对 {summary.conflicts.join('、')}</p>}
    {summary.common.length > 0 && <p><strong>共同提到</strong> {summary.common[0]}</p>}
    {replies.map(reply => {
      const quote = summary.quotes.find(item => item.ticket === reply.ticket);
      return <div key={reply.ticket} className="consultation-line">
        <a href={withConversationOrigin(routeFor(route.project, 'work', reply.ticket), route)}>{reply.speaker.name} <ArrowUpRight size={13} /></a>
        {quote ? <><span>{quote.excerpt}</span><small>{quote.sources ? quote.sources + ' 项依据' : '未附依据'}</small></>
          : <span>{reply.recovery && recoveryLabel(reply.recovery) || ({ unavailable: '依据不可读', blocked: '等待处理', stopped: '已停止',
            failed: '未能完成', answer: '等待答复', queued: '排队中' } as Record<string, string>)[reply.status] || '正在核对'}</span>}
      </div>;
    })}
    {summary.pending.length > 0 && <small>尚未核实 {summary.pending.join('、')} 的结论</small>}
    <details className="minor-disclosure"><summary>查看各自回复、依据和执行记录</summary>
      {replies.map(reply => <SignedTopicReply key={reply.ticket} origin={route} reply={reply} />)}</details>
  </section>;
}
