import type {
  EditorMode, NavSelection, Note, NotebookGroup, SavedSearch, Settings,
  Shortcut, SidebarSections, Workspace,
} from './types';
import { MAX_VERSIONS } from './types';
import { convertContent } from './convert';
import { uid } from './utils';

export type Mutate = (fn: (draft: Workspace) => void) => void;

export interface CreateOpts {
  title?: string;
  content?: string;
  mode?: EditorMode;
  notebookId?: string | null;
  tags?: string[];
  sourceUrl?: string;
  reminderAt?: number | null;
  silent?: boolean;
}

export interface Actions {
  createNote: (opts?: CreateOpts) => string;
  updateNote: (id: string, patch: Partial<Note>) => void;
  patchNotes: (ids: string[], patch: Partial<Note>) => void;
  /** 隐藏 / 取消隐藏：隐藏的笔记不进全部笔记、搜索与各处汇总。 */
  setHidden: (ids: string[], hidden: boolean) => void;
  toggleFlag: (id: string, key: 'pinned' | 'favorite' | 'reminderDone') => void;
  moveNotes: (ids: string[], notebookId: string | null) => void;
  addTagTo: (ids: string[], tag: string) => void;
  removeTagFromAll: (tag: string) => void;
  renameTagEverywhere: (oldTag: string, newTag: string) => void;
  trash: (ids: string[]) => void;
  restore: (ids: string[]) => void;
  purge: (ids: string[]) => void;
  emptyTrash: () => void;
  switchMode: (id: string, mode: EditorMode) => void;
  addNotebook: (name: string, groupId?: string | null) => string;
  updateNotebook: (id: string, patch: { name?: string; color?: string; groupId?: string | null }) => void;
  deleteNotebook: (id: string, moveNotesToTrash?: boolean) => void;
  addGroup: (name: string) => string;
  updateGroup: (id: string, patch: Partial<NotebookGroup>) => void;
  deleteGroup: (id: string) => void;
  addTemplate: (name: string, content: string, icon?: string) => void;
  deleteTemplate: (id: string) => void;
  setSettings: (patch: Partial<Settings>) => void;
  /** 印象笔记式快捷方式：同一个目标再次调用就取消固定。 */
  toggleShortcut: (kind: Shortcut['kind'], refId: string, label: string) => void;
  removeShortcut: (id: string) => void;
  addSavedSearch: (name: string, query: string) => string;
  removeSavedSearch: (id: string) => void;
  rememberSearch: (q: string) => void;
  setSticky: (text: string) => void;
  setSidebarSection: (key: keyof SidebarSections, visible: boolean) => void;
  /** 手动存一份快照（更多菜单「保存版本」）。 */
  snapshot: (noteId: string) => void;
  restoreVersion: (noteId: string, versionId: string) => void;
  clearHistory: (noteId: string) => void;
  /** 正文里不再引用的附件回收（编辑器延迟确认后调用）。 */
  pruneAttachments: (noteId: string, attIds: string[]) => void;
  importNotes: (notes: Note[]) => void;
  replaceWorkspace: (ws: Workspace) => void;
  saveNow: () => Promise<void>;
}

interface Deps {
  mutate: Mutate;
  /** action 用于「撤销」类通知：点按钮执行回滚并自动收起。 */
  toast: (msg: string, kind?: 'ok' | 'err', action?: { label: string; run: () => void }) => void;
  setActiveId: (id: string | null) => void;
  setNav: (n: NavSelection) => void;
  setSelectedIds: (ids: string[]) => void;
  saveNow: () => Promise<void>;
  /** 读当前导航（必须走 ref，闭包里的 nav 会是旧值）。 */
  getNav?: () => NavSelection;
  /** 侧栏隐藏入口的当前文案：加锁时叫「隐私笔记」，否则「隐藏笔记」。 */
  getPrivacyLabel?: () => string;
}

/** 这些视图本来就显示笔记列表，新建后可以留在原上下文（笔记本/标签等）。 */
const CREATE_KEEP_NAV: ReadonlySet<NavSelection['kind']> = new Set([
  'all', 'notebook', 'tag', 'favorites', 'pinned', 'untagged', 'reminders',
]);

const PALETTE = ['#2F8F68', '#3B7DD8', '#C97A2B', '#8A63C9', '#C0506B', '#3E9CA8', '#8B8F45'];

export function createActions(deps: Deps): Actions {
  const { mutate, toast, setActiveId, setNav, setSelectedIds, saveNow } = deps;
  const now = () => Date.now();

  const touch = (draft: Workspace, ids: string[], patch: Partial<Note>) => {
    const set = new Set(ids);
    draft.notes = draft.notes.map((n) =>
      set.has(n.id) ? { ...n, ...patch, updatedAt: patch.updatedAt ?? now() } : n
    );
  };

  return {
    createNote(opts = {}) {
      const id = uid('note');
      const t = now();
      const curNav = deps.getNav?.();
      // 在某个笔记本视图里新建：默认就落进当前笔记本，
      // 否则笔记进了「默认笔记本」，保持导航反而看不见它。
      const effectiveNotebookId = opts.notebookId !== undefined
        ? opts.notebookId
        : curNav?.kind === 'notebook' ? curNav.id : undefined;
      mutate((d) => {
        const mode = opts.mode ?? d.settings.defaultMode;
        const notebookId =
          effectiveNotebookId !== undefined ? effectiveNotebookId : d.settings.defaultNotebookId;
        d.notes.unshift({
          id,
          title: opts.title ?? '',
          content: opts.content ?? '',
          mode,
          notebookId,
          tags: opts.tags ?? [],
          createdAt: t,
          updatedAt: t,
          pinned: false,
          favorite: false,
          trashed: false,
          trashedAt: null,
          reminderAt: opts.reminderAt ?? null,
          reminderDone: false,
          sourceUrl: opts.sourceUrl ?? '',
          attachments: [],
        });
      });
      if (!opts.silent) {
        setActiveId(id);
        // 列表类视图保持上下文（在「读书」里新建就留在「读书」）；
        // 首页/回收站/隐藏等看不到新笔记的视图才落到全部笔记。
        if (!curNav || !CREATE_KEEP_NAV.has(curNav.kind)) setNav({ kind: 'all' });
        setSelectedIds([]);
      }
      return id;
    },

    updateNote(id, patch) {
      mutate((d) => {
        let shouldSnapshot = false;
        let old: Note | null = null;
        d.notes = d.notes.map((n) => {
          if (n.id !== id) return n;
          old = n;
          // 自动快照：内容真的变了，且距上一份超过 60 秒（编辑器每次输入都会调这里）。
          if (patch.content !== undefined && patch.content !== n.content) {
            const hist = d.noteHistory[id] || [];
            shouldSnapshot = hist.length === 0 || now() - hist[hist.length - 1].at > 60_000;
          }
          return { ...n, ...patch, updatedAt: patch.updatedAt ?? now() };
        });
        if (shouldSnapshot && old) {
          const n = old as Note;
          const hist = [...(d.noteHistory[id] || [])];
          hist.push({
            id: uid('ver'), at: now(), title: n.title, content: n.content, mode: n.mode,
          });
          d.noteHistory = { ...d.noteHistory, [id]: hist.slice(-MAX_VERSIONS) };
        }
      });
    },

    patchNotes(ids, patch) {
      if (!ids.length) return;
      mutate((d) => touch(d, ids, patch));
    },

    setHidden(ids, hidden) {
      if (!ids.length) return;
      // 隐藏不是内容修改：不动 updatedAt，否则取消隐藏后笔记会莫名其妙跳到列表最前。
      const set = new Set(ids);
      mutate((d) => {
        d.notes = d.notes.map((n) => (set.has(n.id) ? { ...n, hidden } : n));
      });
      setSelectedIds([]);
      // 加锁后侧栏入口叫「隐私笔记」，文案必须跟着变，否则用户按提示找不到入口。
      const label = deps.getPrivacyLabel?.() || '隐藏笔记';
      toast(hidden
        ? `已隐藏 ${ids.length} 篇笔记，可在侧栏「${label}」里找回`
        : `已取消隐藏 ${ids.length} 篇笔记`);
    },

    toggleFlag(id, key) {
      mutate((d) => {
        d.notes = d.notes.map((n) =>
          n.id === id ? { ...n, [key]: !n[key], updatedAt: now() } : n
        );
      });
    },

    moveNotes(ids, notebookId) {
      if (!ids.length) return;
      mutate((d) => touch(d, ids, { notebookId }));
      toast(`已移动 ${ids.length} 篇笔记`);
    },

    addTagTo(ids, tag) {
      const clean = tag.trim().replace(/^#/, '');
      if (!clean || !ids.length) return;
      const set = new Set(ids);
      mutate((d) => {
        d.notes = d.notes.map((n) =>
          set.has(n.id) && !n.tags.includes(clean)
            ? { ...n, tags: [...n.tags, clean], updatedAt: now() }
            : n
        );
      });
      toast(`已给 ${ids.length} 篇笔记加标签「${clean}」`);
    },

    removeTagFromAll(tag) {
      mutate((d) => {
        d.notes = d.notes.map((n) =>
          n.tags.includes(tag) ? { ...n, tags: n.tags.filter((t) => t !== tag), updatedAt: now() } : n
        );
      });
      toast(`已移除标签「${tag}」`);
    },

    renameTagEverywhere(oldTag, newTag) {
      const clean = newTag.trim().replace(/^#/, '');
      if (!clean) return;
      mutate((d) => {
        d.notes = d.notes.map((n) =>
          n.tags.includes(oldTag)
            ? { ...n, tags: Array.from(new Set(n.tags.map((t) => (t === oldTag ? clean : t)))), updatedAt: now() }
            : n
        );
      });
      toast(`标签已改为「${clean}」`);
    },

    trash(ids) {
      if (!ids.length) return;
      mutate((d) => touch(d, ids, { trashed: true, trashedAt: now(), pinned: false }));
      setSelectedIds([]);
      // 带撤销：一步可逆的操作给一步后悔药，不用自己去回收站翻。
      toast(`已把 ${ids.length} 篇笔记移进回收站`, 'ok', {
        label: '撤销',
        run: () => {
          mutate((d) => touch(d, ids, { trashed: false, trashedAt: null }));
          toast(`已恢复 ${ids.length} 篇笔记`);
        },
      });
    },

    restore(ids) {
      if (!ids.length) return;
      mutate((d) => touch(d, ids, { trashed: false, trashedAt: null }));
      setSelectedIds([]);
      toast(`已恢复 ${ids.length} 篇笔记`);
    },

    purge(ids) {
      if (!ids.length) return;
      const set = new Set(ids);
      mutate((d) => { d.notes = d.notes.filter((n) => !set.has(n.id)); });
      setSelectedIds([]);
      toast(`已彻底删除 ${ids.length} 篇笔记`);
    },

    emptyTrash() {
      mutate((d) => { d.notes = d.notes.filter((n) => !n.trashed); });
      toast('回收站已清空');
    },

    switchMode(id, mode) {
      let changed = false;
      mutate((d) => {
        d.notes = d.notes.map((n) => {
          if (n.id !== id || n.mode === mode) return n;
          changed = true;
          return { ...n, content: convertContent(n.content, n.mode, mode, n.attachments || []), mode, updatedAt: now() };
        });
      });
      if (changed) toast(mode === 'markdown' ? '已切换到 Markdown' : '已切换到富文本');
    },

    addNotebook(name, groupId = null) {
      const id = uid('nb');
      mutate((d) => {
        d.notebooks.push({
          id,
          name: name.trim() || '新笔记本',
          groupId,
          color: PALETTE[d.notebooks.length % PALETTE.length],
          createdAt: now(),
        });
      });
      return id;
    },

    updateNotebook(id, patch) {
      mutate((d) => {
        d.notebooks = d.notebooks.map((nb) => (nb.id === id ? { ...nb, ...patch } : nb));
      });
    },

    deleteNotebook(id, moveNotesToTrash = false) {
      mutate((d) => {
        d.notebooks = d.notebooks.filter((nb) => nb.id !== id);
        d.notes = d.notes.map((n) =>
          n.notebookId === id
            ? moveNotesToTrash
              ? { ...n, trashed: true, trashedAt: now(), notebookId: null }
              : { ...n, notebookId: null }
            : n
        );
        if (d.settings.defaultNotebookId === id) d.settings.defaultNotebookId = null;
      });
      // 正停在被删的笔记本视图里时退回全部笔记，否则列表停在不存在的容器上，
      // 空态还写「这里还没有笔记」，用户会以为笔记丢了。
      const cur = deps.getNav?.();
      if (cur?.kind === 'notebook' && cur.id === id) setNav({ kind: 'all' });
      toast(moveNotesToTrash ? '笔记本已删除，里面的笔记进了回收站' : '笔记本已删除，笔记保留为「未分类」');
    },

    addGroup(name) {
      const id = uid('grp');
      mutate((d) => {
        d.groups.push({ id, name: name.trim() || '新笔记本组', collapsed: false, createdAt: now() });
      });
      return id;
    },

    updateGroup(id, patch) {
      mutate((d) => {
        d.groups = d.groups.map((g) => (g.id === id ? { ...g, ...patch } : g));
      });
    },

    deleteGroup(id) {
      mutate((d) => {
        d.groups = d.groups.filter((g) => g.id !== id);
        d.notebooks = d.notebooks.map((nb) => (nb.groupId === id ? { ...nb, groupId: null } : nb));
      });
      toast('笔记本组已删除，组内笔记本保留');
    },

    addTemplate(name, content, icon = 'custom') {
      mutate((d) => {
        d.templates.push({ id: uid('tpl'), name: name.trim() || '新模板', icon, content, builtin: false, createdAt: now() });
      });
      toast('模板已保存');
    },

    deleteTemplate(id) {
      mutate((d) => { d.templates = d.templates.filter((t) => t.id !== id); });
    },

    setSettings(patch) {
      mutate((d) => { d.settings = { ...d.settings, ...patch }; });
    },

    toggleShortcut(kind, refId, label) {
      let added = false;
      mutate((d) => {
        const hit = d.shortcuts.find((s) => s.kind === kind && s.refId === refId);
        if (hit) d.shortcuts = d.shortcuts.filter((s) => s.id !== hit.id);
        else {
          added = true;
          d.shortcuts = [...d.shortcuts, { id: uid('sc'), kind, refId, label, createdAt: now() }];
        }
      });
      toast(added ? `已把「${label}」加进快捷方式` : '已取消固定');
    },

    removeShortcut(id) {
      mutate((d) => { d.shortcuts = d.shortcuts.filter((s) => s.id !== id); });
    },

    addSavedSearch(name, query) {
      const id = uid('ss');
      mutate((d) => {
        d.savedSearches = [
          ...d.savedSearches,
          { id, name: name.trim() || query, query, createdAt: now() },
        ];
      });
      toast('搜索已保存，可在侧栏快捷方式区找到');
      return id;
    },

    removeSavedSearch(id) {
      mutate((d) => {
        d.savedSearches = d.savedSearches.filter((s) => s.id !== id);
        d.shortcuts = d.shortcuts.filter((s) => !(s.kind === 'search' && s.refId === id));
      });
      const cur = deps.getNav?.();
      if (cur?.kind === 'savedSearch' && cur.id === id) setNav({ kind: 'all' });
    },

    rememberSearch(q) {
      const clean = q.trim();
      if (!clean) return;
      mutate((d) => {
        d.recentSearches = [clean, ...d.recentSearches.filter((s) => s !== clean)].slice(0, 12);
      });
    },

    setSticky(text) {
      mutate((d) => { d.sticky = text; });
    },

    setSidebarSection(key, visible) {
      mutate((d) => { d.sidebarSections = { ...d.sidebarSections, [key]: visible }; });
    },

    snapshot(noteId) {
      mutate((d) => {
        const n = d.notes.find((x) => x.id === noteId);
        if (!n) return;
        const hist = [...(d.noteHistory[noteId] || [])];
        hist.push({ id: uid('ver'), at: now(), title: n.title, content: n.content, mode: n.mode });
        d.noteHistory = { ...d.noteHistory, [noteId]: hist.slice(-MAX_VERSIONS) };
      });
      toast('已保存一个版本');
    },

    restoreVersion(noteId, versionId) {
      mutate((d) => {
        const ver = (d.noteHistory[noteId] || []).find((v) => v.id === versionId);
        const cur = d.notes.find((n) => n.id === noteId);
        if (!ver || !cur) return;
        const hist = [...(d.noteHistory[noteId] || [])];
        hist.push({ id: uid('ver'), at: now(), title: cur.title, content: cur.content, mode: cur.mode });
        d.noteHistory = { ...d.noteHistory, [noteId]: hist.slice(-MAX_VERSIONS) };
        d.notes = d.notes.map((n) =>
          n.id === noteId
            ? { ...n, title: ver.title, content: ver.content, mode: ver.mode, updatedAt: now() }
            : n
        );
      });
      toast('已恢复到该版本（当前内容也留了快照）');
    },

    clearHistory(noteId) {
      mutate((d) => {
        const next = { ...d.noteHistory };
        delete next[noteId];
        d.noteHistory = next;
      });
      toast('已清空这篇笔记的历史');
    },

    pruneAttachments(noteId, attIds) {
      if (!attIds.length) return;
      const set = new Set(attIds);
      mutate((d) => {
        d.notes = d.notes.map((n) =>
          n.id === noteId
            ? { ...n, attachments: (n.attachments || []).filter((a) => !set.has(a.id)) }
            : n
        );
      });
    },

    importNotes(notes) {
      mutate((d) => {
        const incoming = notes.map((n) => ({ ...n, id: uid('note') }));
        d.notes = [...incoming, ...d.notes];
      });
      toast(`已导入 ${notes.length} 篇笔记`);
    },

    replaceWorkspace(ws) {
      mutate((d) => {
        d.notes = ws.notes ?? [];
        d.notebooks = ws.notebooks ?? [];
        d.groups = ws.groups ?? [];
        d.templates = ws.templates?.length ? ws.templates : d.templates;
        d.settings = { ...d.settings, ...(ws.settings ?? {}) };
        d.shortcuts = ws.shortcuts ?? [];
        d.savedSearches = ws.savedSearches ?? [];
        d.recentSearches = ws.recentSearches ?? [];
        d.noteHistory = ws.noteHistory ?? {};
        d.sidebarSections = ws.sidebarSections ?? d.sidebarSections;
        d.sticky = ws.sticky ?? '';
        d.version = ws.version ?? d.version;
      });
      setActiveId(null);
      setSelectedIds([]);
      toast('备份已恢复');
    },

    saveNow,
  };
}
