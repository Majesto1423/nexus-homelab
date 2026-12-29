import { useRef } from 'react';
import { EditorContent, Extension, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { OrderedList, TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import {
  Bold, Italic, Underline as UnderlineIcon, Strikethrough, Heading1, Heading2, Heading3, List, ListOrdered, ListChecks,
  Quote, Code, SquareCode, Link as LinkIcon, ImagePlus, Table as TableIcon, Minus, Undo, Redo, Rows3, Columns3, Trash2,
} from 'lucide-react';
import { uploadImage } from '../api.js';
import { toast } from './ui.jsx';

async function insertImages(view, files, pos) {
  for (const file of files) {
    try {
      const src = await uploadImage(file, 2560);
      const node = view.state.schema.nodes.image.create({ src, alt: file.name });
      const tr = pos === undefined ? view.state.tr.replaceSelectionWith(node) : view.state.tr.insert(pos, node);
      view.dispatch(tr);
    } catch (e) {
      toast(e.message, true);
    }
  }
}

const imageFiles = (list) => [...(list || [])].filter((f) => f.type.startsWith('image/'));

// Without http:// the browser would look for „10.0.0.1/admin“ inside Nexus. IP addresses and names without a dot
// (nas:5000) are devices at home, which seldom have https.
function toHref(typed) {
  const s = typed.trim();
  if (/^([a-z][a-z\d+.-]*:\/\/|mailto:|tel:|[/#])/i.test(s)) return s;
  if (/^[^\s@/]+@[^\s@/]+$/.test(s)) return `mailto:${s}`;
  const host = s.split(/[/?#]/)[0].replace(/:\d+$/, '');
  return `${/^[\d.]+$|^\[/.test(host) || !host.includes('.') ? 'http' : 'https'}://${s}`;
}

// Tiptap 3 sees no text in a line break, so **bold** typed right after one (Shift+Enter) would stay as it is
const BreakAsText = Extension.create({
  name: 'breakAsText',
  extendNodeSchema: (node) => (node.name === 'hardBreak' ? { leafText: () => '\n' } : {}),
});

export default function Editor({ content, onChange, placeholder, minimal = false, readOnly = false }) {
  const fileInput = useRef();
  const editor = useEditor({
    editable: !readOnly,
    // the toolbar shows what the cursor stands in
    shouldRerenderOnTransaction: true,
    extensions: [
      // trailingNode would add an empty line to every text as soon as it is opened
      StarterKit.configure({ link: { openOnClick: false, autolink: true }, orderedList: false, trailingNode: false }),
      // its plugin turns pasted text like „24. Dezember“ into a list, even inside a code block
      OrderedList.extend({ addProseMirrorPlugins: () => [] }),
      BreakAsText,
      Image.configure({ inline: false }),
      Placeholder.configure({ placeholder: placeholder || 'Hier schreiben… Bilder kannst du einfach hineinziehen oder einfügen.' }),
      Table.configure({ resizable: true }),
      TableRow, TableHeader, TableCell,
      TaskList, TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => `Erledigt: ${node.firstChild?.textContent || 'leerer Punkt'}` } }),
    ],
    content,
    editorProps: {
      attributes: { class: 'prose' },
      handleDrop(view, event, slice, moved) {
        const files = imageFiles(event.dataTransfer?.files);
        if (moved || !files.length) return false;
        event.preventDefault();
        const pos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        insertImages(view, files, pos);
        return true;
      },
      handlePaste(view, event) {
        const files = imageFiles(event.clipboardData?.files);
        if (!files.length) return false;
        event.preventDefault();
        insertImages(view, files);
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => onChange(ed.getHTML()),
  });

  if (!editor) return null;

  const btn = (title, Icon, action, active) => (
    <button type="button" title={title} className={active ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={action}>
      <Icon size={16} />
    </button>
  );
  const chain = () => editor.chain().focus();

  const setLink = () => {
    const prev = editor.getAttributes('link').href || '';
    const url = window.prompt('Link-Adresse (leer = Link entfernen)', prev);
    if (url === null) return;
    if (!url.trim()) chain().extendMarkRange('link').unsetLink().run();
    else if (!chain().extendMarkRange('link').setLink({ href: toHref(url) }).run()) toast('Diese Adresse lässt sich nicht verlinken', true);
  };

  const inTable = editor.isActive('table');

  return (
    <div>
      <div className="toolbar" hidden={readOnly}>
        {btn('Fett', Bold, () => chain().toggleBold().run(), editor.isActive('bold'))}
        {btn('Kursiv', Italic, () => chain().toggleItalic().run(), editor.isActive('italic'))}
        {btn('Unterstrichen', UnderlineIcon, () => chain().toggleUnderline().run(), editor.isActive('underline'))}
        {btn('Durchgestrichen', Strikethrough, () => chain().toggleStrike().run(), editor.isActive('strike'))}
        {!minimal && btn('Inline-Code', Code, () => chain().toggleCode().run(), editor.isActive('code'))}
        <span className="sep" />
        {!minimal && btn('Überschrift 1', Heading1, () => chain().toggleHeading({ level: 1 }).run(), editor.isActive('heading', { level: 1 }))}
        {btn('Überschrift 2', Heading2, () => chain().toggleHeading({ level: 2 }).run(), editor.isActive('heading', { level: 2 }))}
        {btn('Überschrift 3', Heading3, () => chain().toggleHeading({ level: 3 }).run(), editor.isActive('heading', { level: 3 }))}
        <span className="sep" />
        {btn('Aufzählung', List, () => chain().toggleBulletList().run(), editor.isActive('bulletList'))}
        {btn('Nummerierte Liste', ListOrdered, () => chain().toggleOrderedList().run(), editor.isActive('orderedList'))}
        {btn('Checkliste', ListChecks, () => chain().toggleTaskList().run(), editor.isActive('taskList'))}
        {btn('Zitat / Hinweis', Quote, () => chain().toggleBlockquote().run(), editor.isActive('blockquote'))}
        {!minimal && btn('Code-Block', SquareCode, () => chain().toggleCodeBlock().run(), editor.isActive('codeBlock'))}
        {btn('Trennlinie', Minus, () => chain().setHorizontalRule().run())}
        <span className="sep" />
        {btn('Link', LinkIcon, setLink, editor.isActive('link'))}
        {btn('Bild einfügen', ImagePlus, () => fileInput.current.click())}
        {!minimal && btn('Tabelle einfügen', TableIcon, () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}
        {inTable && (
          <>
            {btn('Zeile darunter einfügen', Rows3, () => chain().addRowAfter().run())}
            {btn('Spalte rechts einfügen', Columns3, () => chain().addColumnAfter().run())}
            {btn('Zeile löschen', Minus, () => chain().deleteRow().run())}
            {btn('Tabelle löschen', Trash2, () => chain().deleteTable().run())}
          </>
        )}
        <span className="spacer" />
        {btn('Rückgängig', Undo, () => chain().undo().run())}
        {btn('Wiederholen', Redo, () => chain().redo().run())}
      </div>
      <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => {
        insertImages(editor.view, imageFiles(e.target.files));
        e.target.value = '';
      }} />
      <EditorContent editor={editor} />
    </div>
  );
}
