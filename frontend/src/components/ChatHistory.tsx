import React, { useEffect, useMemo, useState } from 'react';
import { History, Layers, Loader2, MessageSquareText, Search, Trash2 } from 'lucide-react';
import { chatAPI, ChatConversation, getErrorMessage } from '../services/api';
import { PageHeader, Reveal } from '../motion';

interface ChatHistoryProps {
  /** Open a conversation in the chat screen ("ALL" = the knowledge-base chat) */
  onOpen: (documentId: string) => void;
}

const timeAgo = (ms: number) => {
  const minutes = Math.round((Date.now() - ms) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days < 7 ? `${days} day${days === 1 ? '' : 's'} ago` : new Date(ms).toLocaleDateString();
};

/** Every saved chat, newest first, so earlier conversations are easy to find and reopen. */
export const ChatHistory: React.FC<ChatHistoryProps> = ({ onOpen }) => {
  const [items, setItems] = useState<ChatConversation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [deleting, setDeleting] = useState<string | null>(null);

  useEffect(() => {
    chatAPI.getConversations()
      .then(setItems)
      .catch(err => setError(getErrorMessage(err, 'Could not load your chats.')));
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!items || !q) return items || [];
    return items.filter(c => [c.title, c.first_question, c.last_message].some(t => t.toLowerCase().includes(q)));
  }, [items, query]);

  const remove = async (c: ChatConversation) => {
    if (!window.confirm(`Delete the chat about "${c.title}"? This can't be undone.`)) return;
    setDeleting(c.document_id);
    try {
      await chatAPI.clearHistory(c.document_id);
      setItems(prev => (prev || []).filter(x => x.document_id !== c.document_id));
    } catch (err) {
      setError(getErrorMessage(err, 'Could not delete this chat.'));
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="p-5 md:p-10 w-full max-w-5xl mx-auto pb-24">
      <PageHeader
        className="mb-8"
        eyebrow="Chat history"
        title="Your earlier conversations"
        accent={['earlier']}
        tone="text-primary-600"
        icon={<History className="w-4 h-4 text-primary-600" />}
        subtitle="Every chat is saved with its document. Open one to carry on where you left off."
      />

      <div className="relative mb-6">
        <Search className="w-4 h-4 text-slate-400 absolute left-4 top-1/2 -translate-y-1/2" />
        <input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search your chats"
          className="w-full rounded-2xl border border-slate-200 bg-white pl-11 pr-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary-200"
        />
      </div>

      {error && <p className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm">{error}</p>}

      {items === null && !error ? (
        <div className="flex justify-center py-16"><Loader2 className="w-8 h-8 text-primary-500 animate-spin" /></div>
      ) : shown.length === 0 ? (
        <div className="text-center py-16 text-slate-400">
          <MessageSquareText className="w-10 h-10 mx-auto mb-3 text-slate-300" />
          <p className="font-medium">{query ? 'No chats match your search.' : 'No chats yet.'}</p>
          {!query && <p className="text-sm mt-1">Open a document in AI Chat and ask a question - it will be saved here.</p>}
        </div>
      ) : (
        <ul className="space-y-3">
          {shown.map((c, i) => (
            <Reveal as="li" key={c.document_id} delay={Math.min(i, 10) * 40}>
              <div className="group bg-white/90 rounded-2xl border border-slate-100 shadow-sm hover:border-primary-200 hover:shadow-md transition-all">
                <div className="flex items-start gap-4 p-5">
                  <button onClick={() => onOpen(c.document_id)} className="flex items-start gap-4 flex-1 min-w-0 text-left">
                    <span className={`w-11 h-11 rounded-xl flex items-center justify-center flex-shrink-0 ${c.document_id === 'ALL' ? 'bg-violet-50 text-violet-600' : 'bg-primary-50 text-primary-600'}`}>
                      {c.document_id === 'ALL' ? <Layers className="w-5 h-5" /> : <MessageSquareText className="w-5 h-5" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-3">
                        <span className="font-bold text-slate-900 truncate group-hover:text-primary-700">{c.title}</span>
                        <span className="text-xs text-slate-400 flex-shrink-0">{timeAgo(c.last_at)}</span>
                      </span>
                      {c.first_question && (
                        <span className="block text-sm text-slate-600 mt-1 truncate">First question: {c.first_question}</span>
                      )}
                      <span className="block text-xs text-slate-400 mt-1 truncate">
                        {c.last_role === 'model' ? 'MindAI: ' : 'You: '}{c.last_message.replace(/[#*`|>[\]]/g, '').trim()}
                      </span>
                      <span className="block text-[11px] text-slate-400 mt-2">
                        {c.questions} question{c.questions === 1 ? '' : 's'} · started {new Date(c.started_at).toLocaleDateString()}
                      </span>
                    </span>
                  </button>
                  <button
                    onClick={() => remove(c)}
                    disabled={deleting === c.document_id}
                    aria-label={`Delete chat about ${c.title}`}
                    className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-300 hover:bg-rose-50 hover:text-rose-500 transition-colors flex-shrink-0"
                  >
                    {deleting === c.document_id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </Reveal>
          ))}
        </ul>
      )}
    </div>
  );
};
