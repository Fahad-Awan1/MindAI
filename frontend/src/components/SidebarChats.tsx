import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Folder, FolderInput, FolderOpen, FolderPlus, Layers, MessageSquare, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { ChatFolder, ChatSidebarData, ConversationItem } from '../services/api';

export interface SidebarChatsProps {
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

const FOLDERS_OPEN_KEY = 'mindai.sidebarOpenFolders';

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
      className="w-full rounded-md bg-white/10 border border-violet-400/40 px-2 py-1 text-[13px] text-white placeholder:text-slate-500 focus:outline-none focus:ring-1 focus:ring-violet-400"
    />
  );
};

/** The chats list in the sidebar: new chat, folders and recent chats (like ChatGPT / Claude). */
export const SidebarChats: React.FC<SidebarChatsProps> = ({
  data, activeId, onOpen, onNewChat, onRename, onMove, onDelete, onCreateFolder, onRenameFolder, onDeleteFolder,
}) => {
  // Open options menu, anchored to its button (shown in a portal so the scrolling sidebar can't clip it)
  const [menu, setMenu] = useState<{ kind: 'chat' | 'folder'; id: string; moving?: boolean; rect: DOMRect } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [openFolders, setOpenFolders] = useState<string[]>(() => {
    try { return JSON.parse(window.localStorage.getItem(FOLDERS_OPEN_KEY) || '[]'); } catch { return []; }
  });
  const rootRef = useRef<HTMLDivElement>(null);

  // Close an open menu when clicking anywhere else
  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setMenu(null);
    };
    const dismiss = () => setMenu(null);
    document.addEventListener('mousedown', close);
    window.addEventListener('resize', dismiss);
    // The menu is fixed to where its button was, so scrolling (e.g. the sidebar) closes it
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

  const menuButton = (kind: 'chat' | 'folder', id: string, label: string) => (
    <button
      type="button"
      onClick={e => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        setMenu(m => (m?.id === id && m.kind === kind ? null : { kind, id, rect }));
      }}
      aria-label={label}
      className={`flex-shrink-0 w-6 h-6 rounded-md flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-opacity ${menu?.id === id ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 focus:opacity-100'}`}
    >
      <MoreHorizontal className="w-4 h-4" />
    </button>
  );

  const menuItem = (icon: React.ReactNode, text: string, onClick: () => void, danger = false) => (
    <button
      type="button"
      onClick={e => { e.stopPropagation(); onClick(); }}
      className={`w-full flex items-center gap-2 px-3 py-2 text-left text-[13px] rounded-md ${danger ? 'text-rose-300 hover:bg-rose-500/15' : 'text-slate-200 hover:bg-white/10'}`}
    >
      {icon}{text}
    </button>
  );

  const floating = (width: string, children: React.ReactNode) => {
    if (!menu) return null;
    const { rect } = menu;
    // Open upwards when the button is in the lower part of the screen
    const upwards = rect.bottom > window.innerHeight * 0.55;
    const style: React.CSSProperties = {
      position: 'fixed',
      left: Math.max(8, rect.right - 208),
      ...(upwards ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
    };
    return createPortal(
      <div ref={menuRef} style={style} className={`z-[100] ${width} rounded-lg border border-white/10 bg-[#1a1735] p-1 shadow-2xl`}>
        {children}
      </div>,
      document.body,
    );
  };

  const renderChat = (c: ConversationItem, nested = false) => {
    const active = c.id === activeId;
    const isMenu = menu?.kind === 'chat' && menu.id === c.id;
    return (
      <div key={c.id} className="relative">
        <div
          role="button"
          tabIndex={0}
          onClick={() => renaming !== c.id && onOpen(c)}
          onKeyDown={e => { if (e.key === 'Enter' && renaming !== c.id) onOpen(c); }}
          title={`${c.title}\n${c.document_title ?? ''}`}
          className={`group/row flex items-center gap-2 rounded-lg py-1.5 pr-1 cursor-pointer transition-colors ${nested ? 'pl-7' : 'pl-3'} ${active ? 'bg-white/[0.10] text-white' : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'}`}
        >
          {c.document_id === 'ALL'
            ? <Layers className="w-3.5 h-3.5 flex-shrink-0 opacity-70" />
            : <MessageSquare className="w-3.5 h-3.5 flex-shrink-0 opacity-70" />}
          <span className="flex-1 min-w-0">
            {renaming === c.id ? (
              <InlineInput initial={c.title} placeholder="Chat name" onCancel={() => setRenaming(null)}
                onSave={v => { setRenaming(null); onRename(c.id, v); }} />
            ) : (
              <span className="block truncate text-[13px]">{c.title}</span>
            )}
          </span>
          {renaming !== c.id && menuButton('chat', c.id, `Options for ${c.title}`)}
        </div>
        {isMenu && floating('w-52', (
          <>
            {!menu.moving ? (
              <>
                {menuItem(<Pencil className="w-3.5 h-3.5" />, 'Rename', () => { setMenu(null); setRenaming(c.id); })}
                {menuItem(<FolderInput className="w-3.5 h-3.5" />, 'Move to folder', () => setMenu({ ...menu!, moving: true }))}
                {menuItem(<Trash2 className="w-3.5 h-3.5" />, 'Delete', () => { setMenu(null); onDelete(c); }, true)}
              </>
            ) : (
              <>
                {folders.length === 0 && <p className="px-3 py-2 text-[12px] text-slate-400">No folders yet. Create one with the folder button above.</p>}
                {folders.map(f => menuItem(<Folder className="w-3.5 h-3.5" />, f.id === c.folder_id ? `${f.name} (current)` : f.name,
                  () => { setMenu(null); if (f.id !== c.folder_id) onMove(c.id, f.id); }))}
                {c.folder_id && menuItem(<FolderOpen className="w-3.5 h-3.5" />, 'Remove from folder', () => { setMenu(null); onMove(c.id, null); })}
              </>
            )}
          </>
        ))}
      </div>
    );
  };

  return (
    <div ref={rootRef} className="mt-2 pt-3 border-t border-white/[0.06]">
      <div className="flex items-center justify-between px-4 pb-2">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.18em] text-slate-500">Chats</span>
        <span className="flex items-center gap-1">
          <button type="button" onClick={() => setCreatingFolder(true)} title="New folder" aria-label="New folder"
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10">
            <FolderPlus className="w-4 h-4" />
          </button>
          <button type="button" onClick={onNewChat} title="New chat" aria-label="New chat"
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10">
            <Plus className="w-4 h-4" />
          </button>
        </span>
      </div>

      <button type="button" onClick={onNewChat}
        className="w-full mb-2 flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-[13px] font-semibold text-slate-200 hover:bg-white/[0.06] hover:text-white transition-colors">
        <Plus className="w-4 h-4" /> New chat
      </button>

      {creatingFolder && (
        <div className="px-1 pb-2">
          <InlineInput initial="" placeholder="Folder name" onCancel={() => setCreatingFolder(false)}
            onSave={v => { setCreatingFolder(false); onCreateFolder(v); }} />
        </div>
      )}

      <div className="space-y-0.5">
        {folders.map(f => {
          const inFolder = conversations.filter(c => c.folder_id === f.id);
          const open = openFolders.includes(f.id);
          const isMenu = menu?.kind === 'folder' && menu.id === f.id;
          return (
            <div key={f.id} className="relative">
              <div
                role="button"
                tabIndex={0}
                onClick={() => renaming !== f.id && toggleFolder(f.id)}
                onKeyDown={e => { if (e.key === 'Enter') toggleFolder(f.id); }}
                className="group/row flex items-center gap-2 rounded-lg pl-3 pr-1 py-1.5 cursor-pointer text-slate-300 hover:text-white hover:bg-white/[0.04]"
              >
                {open ? <FolderOpen className="w-3.5 h-3.5 flex-shrink-0 text-violet-300" /> : <Folder className="w-3.5 h-3.5 flex-shrink-0 text-violet-300" />}
                <span className="flex-1 min-w-0">
                  {renaming === f.id ? (
                    <InlineInput initial={f.name} placeholder="Folder name" onCancel={() => setRenaming(null)}
                      onSave={v => { setRenaming(null); onRenameFolder(f.id, v); }} />
                  ) : (
                    <span className="block truncate text-[13px] font-medium">{f.name}</span>
                  )}
                </span>
                <span className="text-[10px] text-slate-500 tabular-nums">{inFolder.length}</span>
                <ChevronDown className={`w-3.5 h-3.5 text-slate-500 transition-transform ${open ? '' : '-rotate-90'}`} />
                {renaming !== f.id && menuButton('folder', f.id, `Options for folder ${f.name}`)}
              </div>
              {isMenu && floating('w-44', (
                <>
                  {menuItem(<Pencil className="w-3.5 h-3.5" />, 'Rename', () => { setMenu(null); setRenaming(f.id); })}
                  {menuItem(<Trash2 className="w-3.5 h-3.5" />, 'Delete folder', () => { setMenu(null); onDeleteFolder(f); }, true)}
                </>
              ))}
              {open && (
                <div className="space-y-0.5 mt-0.5">
                  {inFolder.length === 0
                    ? <p className="pl-7 py-1 text-[12px] text-slate-500">Empty - move chats here from their menu.</p>
                    : inFolder.map(c => renderChat(c, true))}
                </div>
              )}
            </div>
          );
        })}

        {loose.length > 0 && (
          <>
            {folders.length > 0 && <p className="px-3 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-600">Recent</p>}
            {loose.map(c => renderChat(c))}
          </>
        )}
        {data && conversations.length === 0 && (
          <p className="px-3 py-2 text-[12px] text-slate-500">Your chats will appear here.</p>
        )}
      </div>
    </div>
  );
};
