const vscode = require('vscode');

const RE_EPOCH = /^#(\d{10})$/;

let hintType;

function localTime(seconds, clock) {
  const date = new Date(seconds * 1000);
  const pad = n => String(n).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const hours = date.getHours();
  const minutes = pad(date.getMinutes());
  if (clock === '24h') return `${day} ${pad(hours)}:${minutes}`;
  return `${day} ${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

function applyHints(editor) {
  const doc = editor.document;
  if (!doc.fileName.endsWith('.bash_history')) return;
  const clock = vscode.workspace.getConfiguration('nnyjEditorStyling').get('epochHint.clock', '12h');
  const hints = [];
  for (let i = 0; i < doc.lineCount; i++) {
    const line = doc.lineAt(i);
    const m = line.text.match(RE_EPOCH);
    if (m) hints.push({ range: line.range, renderOptions: { after: { contentText: `  ${localTime(Number(m[1]), clock)}` } } });
  }
  editor.setDecorations(hintType, hints);
}

function register(context) {
  hintType?.dispose();
  hintType = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor('editorInlayHint.foreground') },
  });
  context.subscriptions.push(
    vscode.window.onDidChangeVisibleTextEditors(editors => editors.forEach(applyHints)),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('nnyjEditorStyling.epochHint.clock')) vscode.window.visibleTextEditors.forEach(applyHints);
    }),
    vscode.workspace.onDidChangeTextDocument(e => {
      vscode.window.visibleTextEditors.filter(editor => editor.document === e.document).forEach(applyHints);
    })
  );
  vscode.window.visibleTextEditors.forEach(applyHints);
}

function dispose() {
  hintType?.dispose();
}

module.exports = { register, dispose };
