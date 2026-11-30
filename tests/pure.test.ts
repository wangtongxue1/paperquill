import { describe, expect, it } from 'vitest';
import { seedWorkspace } from '../src/data';
import { matchFilters, parseQuery, searchNotes } from '../src/search';
import { noteInNav } from '../src/notes-filter';
import { plainOf } from '../src/utils';
import type { Note } from '../src/types';

const base = seedWorkspace().notes[0] as Note;
const note = (patch: Partial<Note> = {}): Note => ({ ...base, ...patch });

describe('parseQuery', () => {
  it('解析已知运算符与排除前缀', () => {
    const p = parseQuery('tag:读书 has:attachment -is:trash 周报');
    expect(p.filters).toEqual([
      { key: 'tag', value: '读书', negate: false },
      { key: 'has', value: 'attachment', negate: false },
      { key: 'is', value: 'trash', negate: true },
    ]);
    expect(p.text).toBe('周报');
    expect(p.unknown).toEqual([]);
  });

  it('未知运算符进入 unknown 且不再污染全文检索', () => {
    const p = parseQuery('author:张三 关键 词');
    expect(p.unknown).toEqual(['author:张三']);
    expect(p.text).toBe('关键 词');
  });

  it('URL 中的冒号不当成未知运算符', () => {
    const p = parseQuery('https://example.com 的页面');
    expect(p.unknown).toEqual([]);
    expect(p.text).toContain('https://example.com');
  });

  it('引号包裹的值可含空格', () => {
    const p = parseQuery('notebook:"会议 记录"');
    expect(p.filters).toEqual([{ key: 'notebook', value: '会议 记录', negate: false }]);
  });
});

describe('searchNotes', () => {
  it('标题命中比正文命中排得靠前', () => {
    const notes = [
      note({ id: 'a', title: '随便', content: '正文里提到季度总结' }),
      note({ id: 'b', title: '季度总结', content: '正文随便写点' }),
    ];
    expect(searchNotes(notes, '季度总结')[0].note.id).toBe('b');
  });

  it('空查询不过滤，原样返回全部笔记（列表视图依赖这一行为）', () => {
    const all = [note({ id: 'a' }), note({ id: 'b' })];
    expect(searchNotes(all, '   ').map((h) => h.note.id)).toEqual(['a', 'b']);
  });
});

describe('matchFilters', () => {
  it('has:attachment 只匹配有附件的笔记', () => {
    const withAtt = note({ attachments: [{ id: 'x', name: 'a.pdf', type: 'application/pdf', dataUrl: '', size: 1, createdAt: 0 }] });
    expect(matchFilters(withAtt, parseQuery('has:attachment'), () => '未分类')).toBe(true);
    expect(matchFilters(note({ attachments: [] }), parseQuery('has:attachment'), () => '未分类')).toBe(false);
  });

  it('tag 过滤区分大小写与排除前缀', () => {
    const tagged = note({ tags: ['读书'] });
    expect(matchFilters(tagged, parseQuery('tag:读书'), () => '未分类')).toBe(true);
    expect(matchFilters(tagged, parseQuery('-tag:读书'), () => '未分类')).toBe(false);
  });
});

describe('noteInNav', () => {
  it('隐藏与回收站笔记不进常规视图', () => {
    expect(noteInNav(note({ hidden: true }), { kind: 'all' })).toBe(false);
    expect(noteInNav(note({ trashed: true }), { kind: 'all' })).toBe(false);
    expect(noteInNav(note({ hidden: true }), { kind: 'hidden' })).toBe(true);
  });
});

describe('plainOf', () => {
  it('缓存按笔记对象命中，改动内容后新对象给出新结果', () => {
    const a = note({ content: '<p>甲</p>' });
    const b = { ...a, content: '<p>乙</p>' };
    expect(plainOf(a)).toBe('甲');
    expect(plainOf(a)).toBe('甲');
    expect(plainOf(b)).toBe('乙');
  });
});
