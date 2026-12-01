import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight, Folder, FolderInput, FolderOpen, FolderPlus, Layers, MessageSquareText, MessagesSquare,
  MoreHorizontal, Pencil, Plus, Search, Sparkles, Trash2, X,
} from 'lucide-react';
import { ChatFolder, ChatSidebarData, ConversationItem } from '../services/api';

export interface ChatsPanelProps {
  data: ChatSidebarData | null;
  activeId: string | null;
  onOpen: (conversation: ConversationItem) => void;
  onNewChat: () => void;
  onRename: (id: string, title: string) => void;
  onMove: (id: string, folderId: string | null) => void;
  onDelete: (conversation: ConversationItem) => void;
  onCreateFolder: (name: string) => void;
  onRenameFolder: (id: string, name: string) => void;
  onDeleteFolder: (folder: ChatFolder) => void;
}

interface Props extends ChatsPanelProps {
  open: boolean;
  onClose: () => void;
}

const FOLDERS_OPEN_KEY = 'mindai.chatFoldersOpen';
const DAY_MS = 24 * 60 * 60 * 1000;
const isPhone = () => typeof window !== 'undefined' && window.innerWidth < 768;

// Folder colours cycle so neighbouring folders are easy to tell apart
const FOLDER_TONES = [
  { icon: 'text-indigo-600 bg-indigo-100', chip: 'bg-indigo-100 text-indigo-700' },
  { icon: 'text-fuchsia-600 bg-fuchsia-100', chip: 'bg-fuchsia-100 text-fuchsia-700' },
  { icon: 'text-amber-600 bg-amber-100', chip: 'bg-amber-100 text-amber-700' },
  { icon: 'text-emerald-600 bg-emerald-100', chip: 'bg-emerald-100 text-emerald-700' },
  { icon: 'text-sky-600 bg-sky-100', chip: 'bg-sky-100 text-sky-700' },
];

/** "now", "5m", "3h", "2d", or a date for older chats */
const shortAgo = (ms: number) => {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return days < 7 ? `${days}d` : new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/** Group chats like ChatGPT: Today, Yesterday, Previous 7 days, Older */
const groupByDate = (items: ConversationItem[]) => {
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const today = startOfToday.getTime();
  const groups: { label: string; items: ConversationItem[] }[] = [
    { label: 'Today', items: [] }, { label: 'Yesterday', items: [] }, { label: 'Previous 7 days', items: [] }, { label: 'Older', items: [] },
  ];
  for (const c of items) {
    const t = c.updated_at;
    const g = t >= today ? 0 : t >= today - DAY_MS ? 1 : t >= today - 7 * DAY_MS ? 2 : 3;
    groups[g].items.push(c);
  }
  return groups.filter(g => g.items.length);
};

/** A text box that saves on Enter / blur and cancels on Escape. */
const InlineInput: React.FC<{ initial: string; placeholder: string; onSave: (value: string) => void; onCancel: () => void }> = ({ initial, placeholder, onSave, onCancel }) => {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = value.trim();
    if (save && v && v !== initial) onSave(v); else onCancel();
  };
  return (
    <input
      autoFocus
      value={value}
      placeholder={placeholder}
      maxLength={120}
      onChange={e => setValue(e.target.value)}
      onKeyDown={e => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); }}
      onBlur={() => finish(true)}
      onClick={e => e.stopPropagation()}
      className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-[13px] text-slate-800 placeholder:text-slate-400 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-200"
    />
  );
};

/** Chat history inside the AI Chat screen (like the left panel of ChatGPT / Claude): new chat, search, folders, chats. */
export const ChatsPanel: React.FC<Props> = ({
  open, onClose, data, activeId, onOpen, onNewChat, onRename, onMove, onDelete, onCreateFolder, onRenameFolder, onDeleteFolder,
}) => {
  // Open options menu, anchored to its button (shown in a portal so the scrolling list can't clip it)
  const [menu, setMenu] = useState<{ kind: 'chat' | 'folder'; id: string; moving?: boolean; rect: DOMRect } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [query, setQuery] = useState('');
  const [openFolders, setOpenFolders] = useState<string[]>(() => {
    try { return JSON.parse(window.localStorage.getItem(FOLDERS_OPEN_KEY) || '[]'); } catch { return []; }
  });
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setMenu(null);
    };
    const dismiss = () => setMenu(null);
    document.addEventListener('mousedown', close);
    window.addEventListener('resize', dismiss);
    window.addEventListener('scroll', dismiss, true);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('scroll', dismiss, true);
    };
  }, [menu]);

  const toggleFolder = (id: string) => setOpenFolders(prev => {
    const next = prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id];
    try { window.localStorage.setItem(FOLDERS_OPEN_KEY, JSON.stringify(next)); } catch { /* not remembered */ }
    return next;
  });

  const folders = data?.folders ?? [];
  const conversations = data?.conversations ?? [];
  const loose = conversations.filter(c => !c.folder_id || !folders.some(f => f.id === c.folder_id));
  const dateGroups = useMemo(() => groupByDate(loose), [loose]);
  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? conversations.filter(c => `${c.title} ${c.document_title ?? ''}`.toLowerCase().includes(q)) : null;
  }, [query, conversations]);

  // On phones the panel covers the chat, so close it once a chat is picked
  const pick = (c: ConversationItem) => { onOpen(c); if (isPhone()) onClose(); };
  const newChat = () => { onNewChat(); if (isPhone()) onClose(); };

  const menuButton = (kind: 'chat' | 'folder', id: string, label: string) => (
    <button
      type="button"
      onClick={e => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        setMenu(m => (m?.id === id && m.kind === kind ? null : { kind, id, rect }));
      }}
      aria-label={label}
      className={`flex-shrink-0 w-7 h-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-indigo-700 hover:bg-indigo-50 transition-all ${menu?.id === id ? 'opacity-100 bg-indigo-50 text-indigo-700' : 'opacity-100 md:opacity-0 md:group-hover/row:opacity-100 focus:opacity-100'}`}
    >
      <MoreHorizontal className="w-4 h-4" />
    </button>
  );

  const menuItem = (icon: React.ReactNode, text: string, onClick: () => void, danger = false) => (
    <button
      key={text}
      type="button"
      onClick={e => { e.stopPropagation(); onClick(); }}
      className={`w-full flex items-center gap-2.5 px-3 py-2 text-left text-[13px] font-medium rounded-lg transition-colors ${danger ? 'text-rose-600 hover:bg-rose-50' : 'text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'}`}
    >
      {icon}{text}
    </button>
  );

  const floating = (width: string, children: React.ReactNode) => {
    if (!menu) return null;
    const { rect } = menu;
    const upwards = rect.bottom > window.innerHeight * 0.6;
    const style: React.CSSProperties = {
      position: 'fixed',
      left: Math.max(8, Math.min(rect.left - 8, window.innerWidth - 230)),
      ...(upwards ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
    };
    return createPortal(
      <div ref={menuRef} style={style} className={`z-[100] ${width} rounded-2xl border border-slate-200/80 bg-white/95 backdrop-blur-xl p-1.5 shadow-2xl shadow-indigo-900/15 animate-pop`}>
        {children}
      </div>,
      document.body,
    );
  };

  const renderChat = (c: ConversationItem, nested = false) => {
    const active = c.id === activeId;
    const isMenu = menu?.kind === 'chat' && menu.id === c.id;
    const isKb = c.document_id === 'ALL';
    return (
      <div key={c.id} className={nested ? 'pl-4' : ''}>
        <div
          role="button"
          tabIndex={0}
          onClick={() => renaming !== c.id && pick(c)}
          onKeyDown={e => { if (e.key === 'Enter' && renaming !== c.id) pick(c); }}
          title={`${c.title}\n${c.document_title ?? ''}`}
          className={`group/row relative flex items-center gap-2.5 rounded-xl pl-2 pr-1.5 py-2 cursor-pointer transition-all duration-200
            ${active
              ? 'bg-white shadow-md shadow-indigo-500/10 ring-1 ring-indigo-100'
              : 'hover:bg-white/80 hover:shadow-sm'}`}
        >
          {/* Accent bar on the open chat */}
          <span className={`absolute left-0 top-2 bottom-2 w-[3px] rounded-full bg-gradient-to-b from-indigo-500 to-fuchsia-500 transition-opacity ${active ? 'opacity-100' : 'opacity-0'}`} />
          <span className={`flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-colors
            ${isKb ? 'bg-fuchsia-100 text-fuchsia-600' : active ? 'bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-sm' : 'bg-indigo-100/70 text-indigo-500 group-hover/row:bg-indigo-100'}`}>
            {isKb ? <Layers className="w-4 h-4" /> : <MessageSquareText className="w-4 h-4" />}
          </span>
          <span className="flex-1 min-w-0">
            {renaming === c.id ? (
              <InlineInput initial={c.title} placeholder="Chat name" onCancel={() => setRenaming(null)}
                onSave={v => { setRenaming(null); onRename(c.id, v); }} />
            ) : (
              <>
                <span className="flex items-baseline gap-2">
                  <span className={`flex-1 min-w-0 truncate text-[13px] ${active ? 'font-bold text-slate-900' : 'font-semibold text-slate-700'}`}>{c.title}</span>
                  <span className={`flex-shrink-0 text-[10px] tabular-nums md:group-hover/row:hidden ${active ? 'text-indigo-500' : 'text-slate-400'}`}>{shortAgo(c.updated_at)}</span>
                </span>
                <span className="block truncate text-[11px] text-slate-400">{c.document_title}</span>
              </>
            )}
          </span>
          {renaming !== c.id && menuButton('chat', c.id, `Options for ${c.title}`)}
        </div>
        {isMenu && floating('w-56', !menu.moving ? (
          <>
            {menuItem(<Pencil className="w-4 h-4" />, 'Rename', () => { setMenu(null); setRenaming(c.id); })}
            {menuItem(<FolderInput className="w-4 h-4" />, 'Move to folder', () => setMenu({ ...menu, moving: true }))}
            <div className="my-1 h-px bg-slate-100" />
            {menuItem(<Trash2 className="w-4 h-4" />, 'Delete chat', () => { setMenu(null); onDelete(c); }, true)}
          </>
        ) : (
          <>
            <p className="px-3 pt-1.5 pb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400">Move to</p>
            {folders.length === 0 && <p className="px-3 py-2 text-[12px] text-slate-500">No folders yet. Create one with the folder button at the top.</p>}
            {folders.map(f => menuItem(<Folder className="w-4 h-4" />, f.id === c.folder_id ? `${f.name} (current)` : f.name,
              () => { setMenu(null); if (f.id !== c.folder_id) onMove(c.id, f.id); }))}
            {c.folder_id && menuItem(<FolderOpen className="w-4 h-4" />, 'Remove from folder', () => { setMenu(null); onMove(c.id, null); })}
          </>
        ))}
      </div>
    );
  };

  const sectionLabel = (text: string) => (
    <p className="px-2.5 pt-4 pb-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-indigo-400/90">{text}</p>
  );

  if (!open) return null;

  return (
    <>
      {/* Phones: the panel slides over the chat with a backdrop */}
      <div className="md:hidden absolute inset-0 z-30 bg-slate-900/30 backdrop-blur-[2px] animate-fade-in" onClick={onClose} />
      <aside
        ref={rootRef}
        className="absolute md:relative inset-y-0 left-0 z-40 md:z-10 w-[86%] max-w-[310px] md:w-[19rem] flex-shrink-0 flex flex-col overflow-hidden
          bg-gradient-to-b from-[#eef0ff] via-[#f5f3ff] to-[#fbf8ff] border-r border-indigo-200/60
          shadow-2xl md:shadow-[6px_0_24px_-12px_rgba(79,70,229,0.25)] animate-slide-in-right"
        aria-label="Chat history"
      >
        {/* Soft colour glow behind the header */}
        <div className="pointer-events-none absolute -top-24 -left-16 w-64 h-64 rounded-full bg-indigo-300/30 blur-3xl" />
        <div className="pointer-events-none absolute top-10 -right-20 w-48 h-48 rounded-full bg-fuchsia-300/20 blur-3xl" />

        {/* Header */}
        <div className="relative px-4 pt-5 pb-4">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2.5">
              <span className="w-9 h-9 rounded-xl bg-gradient-to-br from-indigo-500 to-fuchsia-500 text-white flex items-center justify-center shadow-lg shadow-indigo-500/30">
                <MessagesSquare className="w-[18px] h-[18px]" />
              </span>
              <div>
                <p className="font-display font-bold text-[15px] text-slate-900 leading-tight">Your chats</p>
                <p className="text-[11px] text-slate-500">{conversations.length} chat{conversations.length === 1 ? '' : 's'}{folders.length ? ` · ${folders.length} folder${folders.length === 1 ? '' : 's'}` : ''}</p>
              </div>
            </div>
            <span className="flex items-center gap-0.5">
              <button type="button" onClick={() => setCreatingFolder(true)} title="New folder" aria-label="New folder"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-indigo-700 hover:bg-white/80 transition-colors">
                <FolderPlus className="w-[18px] h-[18px]" />
              </button>
              <button type="button" onClick={onClose} title="Hide chats" aria-label="Hide chats"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-indigo-700 hover:bg-white/80 transition-colors">
                <X className="w-[18px] h-[18px]" />
              </button>
            </span>
          </div>

          <button type="button" onClick={newChat}
            className="group w-full mb-3 flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-indigo-600 via-violet-600 to-fuchsia-600 bg-[length:200%_100%] bg-left hover:bg-right px-3 py-3 text-[13.5px] font-bold text-white shadow-lg shadow-indigo-500/30 hover:shadow-xl hover:shadow-indigo-500/40 transition-all duration-500">
            <span className="w-5 h-5 rounded-md bg-white/20 flex items-center justify-center transition-transform duration-500 group-hover:rotate-90">
              <Plus className="w-3.5 h-3.5" />
            </span>
            New chat
          </button>

          <div className="relative">
            <Search className="w-4 h-4 text-indigo-400 absolute left-3 top-1/2 -translate-y-1/2 z-10 pointer-events-none" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search chats"
              className="w-full rounded-xl border border-white bg-white/80 backdrop-blur pl-9 pr-8 py-2.5 text-[13px] text-slate-700 placeholder:text-slate-400 shadow-sm focus:outline-none focus:ring-2 focus:ring-indigo-200 focus:bg-white"
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100">
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* List */}
        <div className="relative flex-1 overflow-y-auto px-2.5 pb-3" data-lenis-prevent>
          {creatingFolder && (
            <div className="px-1 pb-2">
              <InlineInput initial="" placeholder="Folder name, e.g. Mid-term prep" onCancel={() => setCreatingFolder(false)}
                onSave={v => { setCreatingFolder(false); onCreateFolder(v); }} />
            </div>
          )}

          {searchResults ? (
            <>
              {sectionLabel(`${searchResults.length} result${searchResults.length === 1 ? '' : 's'}`)}
              {searchResults.length === 0
                ? <p className="px-3 py-6 text-center text-[13px] text-slate-400">No chats match "{query.trim()}".</p>
                : <div className="space-y-1">{searchResults.map(c => renderChat(c))}</div>}
            </>
          ) : (
            <>
              {folders.length > 0 && (
                <>
                  {sectionLabel('Folders')}
                  <div className="space-y-1">
                    {folders.map((f, i) => {
                      const tone = FOLDER_TONES[i % FOLDER_TONES.length];
                      const inFolder = conversations.filter(c => c.folder_id === f.id);
                      const isOpen = openFolders.includes(f.id);
                      const isMenu = menu?.kind === 'folder' && menu.id === f.id;
                      return (
                        <div key={f.id}>
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => renaming !== f.id && toggleFolder(f.id)}
                            onKeyDown={e => { if (e.key === 'Enter') toggleFolder(f.id); }}
                            className={`group/row flex items-center gap-2.5 rounded-xl pl-2 pr-1.5 py-2 cursor-pointer transition-all ${isOpen ? 'bg-white/70' : 'hover:bg-white/80 hover:shadow-sm'}`}
                          >
                            <span className={`flex-shrink-0 w-8 h-8 rounded-lg flex items-center justify-center ${tone.icon}`}>
                              {isOpen ? <FolderOpen className="w-4 h-4" /> : <Folder className="w-4 h-4" />}
                            </span>
                            <span className="flex-1 min-w-0">
                              {renaming === f.id ? (
                                <InlineInput initial={f.name} placeholder="Folder name" onCancel={() => setRenaming(null)}
                                  onSave={v => { setRenaming(null); onRenameFolder(f.id, v); }} />
                              ) : (
                                <span className="block truncate text-[13px] font-bold text-slate-800">{f.name}</span>
                              )}
                            </span>
                            <span className={`flex-shrink-0 min-w-[1.4rem] h-5 px-1.5 rounded-full text-[10px] font-bold flex items-center justify-center tabular-nums ${tone.chip}`}>{inFolder.length}</span>
                            <ChevronRight className={`w-4 h-4 text-slate-400 transition-transform duration-300 ${isOpen ? 'rotate-90' : ''}`} />
                            {renaming !== f.id && menuButton('folder', f.id, `Options for folder ${f.name}`)}
                          </div>
                          {isMenu && floating('w-48', (
                            <>
                              {menuItem(<Pencil className="w-4 h-4" />, 'Rename folder', () => { setMenu(null); setRenaming(f.id); })}
                              <div className="my-1 h-px bg-slate-100" />
                              {menuItem(<Trash2 className="w-4 h-4" />, 'Delete folder', () => { setMenu(null); onDeleteFolder(f); }, true)}
                            </>
                          ))}
                          {isOpen && (
                            <div className="mt-1 mb-1.5 ml-[1.15rem] pl-2 border-l-2 border-indigo-100 space-y-1 animate-fade-in">
                              {inFolder.length === 0
                                ? <p className="pl-2 py-1.5 text-[12px] text-slate-400">Empty. Use a chat's ⋯ menu to move it here.</p>
                                : inFolder.map(c => renderChat(c))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {dateGroups.map(g => (
                <div key={g.label}>
                  {sectionLabel(g.label)}
                  <div className="space-y-1">{g.items.map(c => renderChat(c))}</div>
                </div>
              ))}

              {data && conversations.length === 0 && (
                <div className="mt-10 px-4 text-center">
                  <span className="mx-auto mb-3 w-14 h-14 rounded-2xl bg-white shadow-md shadow-indigo-500/10 flex items-center justify-center">
                    <Sparkles className="w-6 h-6 text-indigo-500" />
                  </span>
                  <p className="text-[13px] font-bold text-slate-700">No chats yet</p>
                  <p className="mt-1 text-[12px] text-slate-500">Ask a question about a document and your conversation will be saved here.</p>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer tip */}
        {conversations.length > 0 && (
          <div className="relative px-4 py-3 border-t border-indigo-100/80 bg-white/40">
            <p className="text-[11px] text-slate-500 leading-snug">
              <span className="font-semibold text-indigo-600">Tip:</span> use <span className="inline-flex align-middle"><MoreHorizontal className="w-3.5 h-3.5" /></span> on a chat to rename it or move it into a folder.
            </p>
          </div>
        )}
      </aside>
    </>
  );
};
