import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown, Folder, FolderInput, FolderOpen, FolderPlus, Layers, MessageSquare, MoreHorizontal, Pencil, Plus, Search, Trash2, X,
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
const isPhone = () => typeof window !== 'undefined' && window.innerWidth < 768;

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
      className="w-full rounded-md border border-indigo-300 bg-white px-2 py-1 text-[13px] text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200"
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
      className={`flex-shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-indigo-700 hover:bg-indigo-100/70 transition-opacity ${menu?.id === id ? 'opacity-100' : 'opacity-100 md:opacity-0 md:group-hover/row:opacity-100 focus:opacity-100'}`}
    >
      <MoreHorizontal className="w-4 h-4" />
    </button>
  );

  const menuItem = (icon: React.ReactNode, text: string, onClick: () => void, danger = false) => (
    <button
      key={text}
      type="button"
      onClick={e => { e.stopPropagation(); onClick(); }}
      className={`w-full flex items-center gap-2 px-3 py-2 text-left text-[13px] rounded-md ${danger ? 'text-rose-600 hover:bg-rose-50' : 'text-slate-700 hover:bg-slate-100'}`}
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
      left: Math.max(8, Math.min(rect.left - 8, window.innerWidth - 220)),
      ...(upwards ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    };
    return createPortal(
      <div ref={menuRef} style={style} className={`z-[100] ${width} rounded-xl border border-slate-200 bg-white p-1 shadow-xl shadow-slate-900/10`}>
        {children}
      </div>,
      document.body,
    );
  };

  const renderChat = (c: ConversationItem, nested = false) => {
    const active = c.id === activeId;
    const isMenu = menu?.kind === 'chat' && menu.id === c.id;
    return (
      <div key={c.id}>
        <div
          role="button"
          tabIndex={0}
          onClick={() => renaming !== c.id && pick(c)}
          onKeyDown={e => { if (e.key === 'Enter' && renaming !== c.id) pick(c); }}
          title={`${c.title}\n${c.document_title ?? ''}`}
          className={`group/row flex items-center gap-2 rounded-lg py-2 pr-1 cursor-pointer transition-colors ${nested ? 'pl-7' : 'pl-3'} ${active ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-indigo-100' : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'}`}
        >
          {c.document_id === 'ALL'
            ? <Layers className="w-3.5 h-3.5 flex-shrink-0 opacity-60" />
            : <MessageSquare className="w-3.5 h-3.5 flex-shrink-0 opacity-60" />}
          <span className="flex-1 min-w-0">
            {renaming === c.id ? (
              <InlineInput initial={c.title} placeholder="Chat name" onCancel={() => setRenaming(null)}
                onSave={v => { setRenaming(null); onRename(c.id, v); }} />
            ) : (
              <>
                <span className={`block truncate text-[13px] ${active ? 'font-semibold' : 'font-medium'}`}>{c.title}</span>
                <span className="block truncate text-[11px] text-slate-400">{c.document_title}</span>
              </>
            )}
          </span>
          {renaming !== c.id && menuButton('chat', c.id, `Options for ${c.title}`)}
        </div>
        {isMenu && floating('w-52', !menu.moving ? (
          <>
            {menuItem(<Pencil className="w-3.5 h-3.5" />, 'Rename', () => { setMenu(null); setRenaming(c.id); })}
            {menuItem(<FolderInput className="w-3.5 h-3.5" />, 'Move to folder', () => setMenu({ ...menu, moving: true }))}
            {menuItem(<Trash2 className="w-3.5 h-3.5" />, 'Delete', () => { setMenu(null); onDelete(c); }, true)}
          </>
        ) : (
          <>
            {folders.length === 0 && <p className="px-3 py-2 text-[12px] text-slate-500">No folders yet. Create one with the folder button at the top.</p>}
            {folders.map(f => menuItem(<Folder className="w-3.5 h-3.5" />, f.id === c.folder_id ? `${f.name} (current)` : f.name,
              () => { setMenu(null); if (f.id !== c.folder_id) onMove(c.id, f.id); }))}
            {c.folder_id && menuItem(<FolderOpen className="w-3.5 h-3.5" />, 'Remove from folder', () => { setMenu(null); onMove(c.id, null); })}
          </>
        ))}
      </div>
    );
  };

  if (!open) return null;

  return (
    <>
      {/* Phones: the panel slides over the chat with a backdrop */}
      <div className="md:hidden absolute inset-0 z-30 bg-slate-900/30 backdrop-blur-[1px] animate-fade-in" onClick={onClose} />
      <aside
        ref={rootRef}
        className="absolute md:relative inset-y-0 left-0 z-40 md:z-10 w-[85%] max-w-[300px] md:w-72 flex-shrink-0 flex flex-col bg-gradient-to-b from-indigo-50 via-[#f3f1ff] to-violet-50 border-r border-indigo-200/70 shadow-xl md:shadow-[4px_0_16px_-8px_rgba(79,70,229,0.18)] animate-slide-in-right"
        aria-label="Chat history"
      >
        <div className="px-4 pt-4 pb-3 border-b border-indigo-100">
          <div className="flex items-center justify-between mb-3">
            <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-indigo-400">Chats</span>
            <span className="flex items-center gap-1">
              <button type="button" onClick={() => setCreatingFolder(true)} title="New folder" aria-label="New folder"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-indigo-400 hover:text-indigo-700 hover:bg-white">
                <FolderPlus className="w-4 h-4" />
              </button>
              <button type="button" onClick={onClose} title="Hide chats" aria-label="Hide chats"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-indigo-400 hover:text-indigo-700 hover:bg-white">
                <X className="w-4 h-4" />
              </button>
            </span>
          </div>
          <button type="button" onClick={newChat}
            className="w-full mb-2.5 flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 px-3 py-2.5 text-[13px] font-bold text-white shadow-md shadow-indigo-500/20 hover:shadow-lg hover:shadow-indigo-500/30 transition-shadow">
            <Plus className="w-4 h-4" /> New chat
          </button>
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search chats"
              className="w-full rounded-lg border border-indigo-100 bg-white pl-8 pr-3 py-2 text-[13px] text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-2 py-2 space-y-0.5" data-lenis-prevent>
          {creatingFolder && (
            <div className="px-1 pb-2">
              <InlineInput initial="" placeholder="Folder name" onCancel={() => setCreatingFolder(false)}
                onSave={v => { setCreatingFolder(false); onCreateFolder(v); }} />
            </div>
          )}

          {searchResults ? (
            searchResults.length === 0
              ? <p className="px-3 py-6 text-center text-[13px] text-slate-400">No chats match "{query.trim()}".</p>
              : searchResults.map(c => renderChat(c))
          ) : (
            <>
              {folders.map(f => {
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
                      className="group/row flex items-center gap-2 rounded-lg pl-3 pr-1 py-2 cursor-pointer text-slate-700 hover:bg-white/70"
                    >
                      {isOpen ? <FolderOpen className="w-4 h-4 flex-shrink-0 text-indigo-500" /> : <Folder className="w-4 h-4 flex-shrink-0 text-indigo-500" />}
                      <span className="flex-1 min-w-0">
                        {renaming === f.id ? (
                          <InlineInput initial={f.name} placeholder="Folder name" onCancel={() => setRenaming(null)}
                            onSave={v => { setRenaming(null); onRenameFolder(f.id, v); }} />
                        ) : (
                          <span className="block truncate text-[13px] font-semibold">{f.name}</span>
                        )}
                      </span>
                      <span className="text-[11px] text-slate-400 tabular-nums">{inFolder.length}</span>
                      <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                      {renaming !== f.id && menuButton('folder', f.id, `Options for folder ${f.name}`)}
                    </div>
                    {isMenu && floating('w-44', (
                      <>
                        {menuItem(<Pencil className="w-3.5 h-3.5" />, 'Rename', () => { setMenu(null); setRenaming(f.id); })}
                        {menuItem(<Trash2 className="w-3.5 h-3.5" />, 'Delete folder', () => { setMenu(null); onDeleteFolder(f); }, true)}
                      </>
                    ))}
                    {isOpen && (
                      <div className="space-y-0.5 mt-0.5">
                        {inFolder.length === 0
                          ? <p className="pl-7 py-1.5 text-[12px] text-slate-400">Empty - move chats here from their ⋯ menu.</p>
                          : inFolder.map(c => renderChat(c, true))}
                      </div>
                    )}
                  </div>
                );
              })}

              {loose.length > 0 && (
                <>
                  {folders.length > 0 && <p className="px-3 pt-3 pb-1 text-[10px] font-bold uppercase tracking-[0.16em] text-indigo-400">Recent</p>}
                  {loose.map(c => renderChat(c))}
                </>
              )}
              {data && conversations.length === 0 && (
                <p className="px-3 py-6 text-center text-[13px] text-slate-400">Your chats will appear here.</p>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  );
};
