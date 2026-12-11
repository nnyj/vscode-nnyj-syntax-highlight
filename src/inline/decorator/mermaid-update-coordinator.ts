import { createHash } from 'crypto';
import { randomBytes } from 'crypto';
import { ColorThemeKind, Position, Range, TextDocumentChangeEvent, TextEditor, ViewColumn, WebviewPanel, window, workspace } from 'vscode';
import type { MermaidBlock } from '../parser';
import { mapNormalizedToOriginal } from '../position-mapping';
import {
  renderMermaidSvg,
  renderMermaidSvgNatural,
  svgToDataUri,
  svgToDataUriBase64,
  createErrorSvg,
  getEditorLineHeight,
} from '../mermaid/mermaid-renderer';
import { processSvg } from '../mermaid/svg-processor';
import { LRUCache } from '../utils/lru-cache';
import { MermaidDiagramDecorations } from './mermaid-diagram-decorations';
import { createRange, isSelectionOrCursorInsideOffsets } from './editor-decoration-applier';
import { EditorInsets, InsetSpec, OpenBlocks, visualColumn, workbenchHidesRows } from './editor_insets';
import { logWarn } from '../logging';

type MermaidBlockKeyCacheEntry = {
  theme: 'default' | 'dark';
  fontFamily?: string;
  numLines: number;
  key: string;
};

/** Natural-size diagram, scaled down to maxWidth only. */
type SizedSvg = { svg: string; height: number };

const mermaidBlockKeyCache = new WeakMap<MermaidBlock, MermaidBlockKeyCacheEntry>();

function getMermaidBlockCacheKey(
  block: MermaidBlock,
  theme: 'default' | 'dark',
  fontFamily?: string
): string {
  const cached = mermaidBlockKeyCache.get(block);
  if (
    cached &&
    cached.theme === theme &&
    cached.fontFamily === fontFamily &&
    cached.numLines === block.numLines
  ) {
    return cached.key;
  }

  const keySource = `${block.source}\n${theme}\n${fontFamily ?? ''}\n${block.numLines}`;
  const key = createHash('sha256').update(keySource).digest('hex');
  mermaidBlockKeyCache.set(block, { theme, fontFamily, numLines: block.numLines, key });
  return key;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= items.length) {
        return;
      }
      results[index] = await mapper(items[index], index);
    }
  };

  const concurrency = Math.max(1, Math.min(maxConcurrency, items.length));
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

function errorMessageOf(error: unknown): string {
  const message = error instanceof Error
    ? (error.message || error.toString() || 'Rendering failed')
    : (typeof error === 'string' ? error : String(error) || 'Rendering failed');
  return message.trim().length > 0 ? message : 'Unknown rendering error occurred';
}

function sizeSvg(naturalSvg: string, maxWidth: number): SizedSvg | undefined {
  const viewBox = /<svg\b[^>]*\sviewBox\s*=\s*["']([^"']+)["']/i.exec(naturalSvg)?.[1].trim().split(/[\s,]+/).map(Number);
  if (!viewBox || viewBox.length !== 4 || !(viewBox[2] > 0) || !(viewBox[3] > 0)) {
    return undefined;
  }
  const scale = Math.min(1, maxWidth / viewBox[2]);
  const height = Math.max(1, Math.round(viewBox[3] * scale));
  return { svg: processSvg(naturalSvg, height, maxWidth), height };
}

let diagram_tab: WebviewPanel | undefined;

/** Shows a diagram in one reused tab in the active editor group: drag pans, wheel zooms at the pointer, double click fits it to the tab. */
function showDiagramTab(data_uri: string): void {
  if (diagram_tab) {
    diagram_tab.reveal(ViewColumn.Active);
  } else {
    diagram_tab = window.createWebviewPanel('mdInline.mermaidDiagram', 'Mermaid Diagram', ViewColumn.Active, { enableScripts: true });
    diagram_tab.onDidDispose(() => { diagram_tab = undefined; });
  }
  const nonce = randomBytes(16).toString('base64');
  diagram_tab.webview.html = '<!DOCTYPE html><html><head>' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">` +
    '</head><body style="margin: 0; padding: 0; height: 100vh; overflow: hidden; cursor: grab;">' +
    `<img src="${data_uri}" draggable="false" style="display: block; max-width: none; max-height: none; transform-origin: 0 0;">` +
    `<script nonce="${nonce}">
      const img = document.querySelector('img');
      let scale = 1, x = 0, y = 0;
      // Width, not a scale transform, so the svg stays sharp
      const apply = () => {
        img.style.width = img.naturalWidth * scale + 'px';
        img.style.transform = 'translate(' + x + 'px, ' + y + 'px)';
      };
      const fit = () => {
        scale = Math.min(innerWidth / img.naturalWidth, innerHeight / img.naturalHeight) * 0.95;
        x = (innerWidth - img.naturalWidth * scale) / 2;
        y = (innerHeight - img.naturalHeight * scale) / 2;
        apply();
      };
      img.complete ? fit() : img.addEventListener('load', fit);
      addEventListener('dblclick', fit);
      addEventListener('pointerdown', event => document.body.setPointerCapture(event.pointerId));
      addEventListener('pointermove', event => {
        if (!event.buttons) return;
        x += event.movementX;
        y += event.movementY;
        apply();
      });
      addEventListener('wheel', event => {
        event.preventDefault();
        const factor = Math.min(20, Math.max(0.05, scale * Math.exp(-event.deltaY * 0.002))) / scale;
        x = event.clientX - (event.clientX - x) * factor;
        y = event.clientY - (event.clientY - y) * factor;
        scale *= factor;
        apply();
      }, { passive: false });
    </script></body></html>`;
}

/**
 * Renders Mermaid blocks.
 * Inset mode (workbench patch extension installed and enabled, running workbench with the patch): the natural-size
 * diagram shows in an inset below the opening fence, whose text is hidden, and the workbench hides the rest of the block.
 * A selection in the block shows the source, with the diagram in an inset below the closing fence as a live preview.
 * Fallback: diagram squeezed into the code block lines.
 */
export class MermaidUpdateCoordinator {
  // Per editor, so a background editor's render keeps the active editor's render current
  private updateTokens = new WeakMap<TextEditor, number>();
  private nextToken = 0;
  private readonly insets: EditorInsets;
  private readonly openBlocks = new OpenBlocks();
  private readonly naturalSvgCache = new LRUCache<string, Promise<string>>(50);
  private readonly hideFence = window.createTextEditorDecorationType({ opacity: '0' });
  private hidesRows = false;

  /** Drops pending renders of `editor`, or of every editor. */
  cancel(editor?: TextEditor): void {
    if (editor) this.updateTokens.delete(editor);
    else this.updateTokens = new WeakMap();
  }

  constructor(
    private readonly mermaidDecorations: MermaidDiagramDecorations,
    private readonly maxConcurrency: number,
    onInsetsChange: () => void
  ) {
    this.insets = new EditorInsets(onInsetsChange);
    void workbenchHidesRows().then(hides => {
      this.hidesRows = hides;
      if (hides) onInsetsChange();
    });
  }

  /** Call before the render of a content change. */
  documentChanged(event: TextDocumentChangeEvent): void {
    for (const editor of window.visibleTextEditors) {
      if (editor.document === event.document) this.insets.dropTouched(editor, event.contentChanges);
    }
  }

  clear(editor: TextEditor): void {
    this.insets.dispose(editor);
    this.mermaidDecorations.clear(editor);
    editor.setDecorations(this.hideFence, []);
  }

  dispose(): void {
    this.cancel();
    this.insets.dispose();
    this.mermaidDecorations.dispose();
    this.hideFence.dispose();
    diagram_tab?.dispose();
  }

  async update(
    editor: TextEditor,
    mermaidBlocks: MermaidBlock[],
    normalizedText: string,
    documentVersion: number,
    hoverIndicatorDecorationType: { dispose(): void } & { key?: string },
  ): Promise<void> {
    const token = ++this.nextToken;
    this.updateTokens.set(editor, token);
    const isStale = () => this.updateTokens.get(editor) !== token || editor.document.version !== documentVersion;
    if (mermaidBlocks.length === 0) {
      this.clear(editor);
      editor.setDecorations(hoverIndicatorDecorationType as never, []);
      return;
    }

    const theme = window.activeColorTheme.kind === ColorThemeKind.Dark ||
      window.activeColorTheme.kind === ColorThemeKind.HighContrast
      ? 'dark'
      : 'default';
    const fontFamily = workspace.getConfiguration('editor').get<string>('fontFamily');

    if (this.hidesRows && this.insets.supported) {
      await this.updateWithInsets(editor, mermaidBlocks, normalizedText, isStale, theme, fontFamily, hoverIndicatorDecorationType);
      return;
    }

    const rangesByKey = new Map<string, Range[]>();
    const dataUrisByKey = new Map<string, string>();
    const indicatorRanges: Range[] = [];
    const originalText = editor.document.getText();
    const dataUriPromisesByKey = new Map<string, Promise<string>>();

    const results = await mapWithConcurrency(
      mermaidBlocks,
      this.maxConcurrency,
      async (block): Promise<{ key: string; range: Range; dataUri: string; indicatorRange: Range } | null> => {
        if (isStale()) {
          return null;
        }

        if (isSelectionOrCursorInsideOffsets(block.startPos, block.endPos, normalizedText, editor.selections, editor.document)) {
          return null;
        }

        const range = createRange(editor, block.startPos, block.endPos, normalizedText);
        if (!range) {
          return null;
        }

        const blockStart = mapNormalizedToOriginal(block.startPos, originalText);
        const openingFenceLineEnd = originalText.indexOf('\n', blockStart);
        const contentStart = openingFenceLineEnd !== -1 ? openingFenceLineEnd + 1 : blockStart;
        const contentStartPos = editor.document.positionAt(contentStart);
        const line = editor.document.lineAt(contentStartPos.line);
        const indicatorEndChar = Math.min(contentStartPos.character + 1, line.text.length);
        const indicatorRange = new Range(
          contentStartPos,
          new Position(contentStartPos.line, indicatorEndChar)
        );

        const key = getMermaidBlockCacheKey(block, theme, fontFamily);
        let dataUriPromise = dataUriPromisesByKey.get(key);
        if (!dataUriPromise) {
          dataUriPromise = (async () => {
            try {
              const svg = await renderMermaidSvg(block.source, { theme, fontFamily, numLines: block.numLines });
              return svgToDataUri(svg);
            } catch (error) {
              logWarn('Mermaid render failed', error);
              const errorSvg = createErrorSvg(
                errorMessageOf(error),
                Math.max(400, block.numLines * 20),
                block.numLines * 20,
                theme === 'dark'
              );
              return svgToDataUri(errorSvg);
            }
          })();
          dataUriPromisesByKey.set(key, dataUriPromise);
        }

        const dataUri = await dataUriPromise;
        if (isStale()) {
          return null;
        }

        return { key, range, dataUri, indicatorRange };
      }
    );

    for (const result of results) {
      if (!result) {
        continue;
      }
      dataUrisByKey.set(result.key, result.dataUri);
      const ranges = rangesByKey.get(result.key) || [];
      ranges.push(result.range);
      rangesByKey.set(result.key, ranges);
      indicatorRanges.push(result.indicatorRange);
    }

    if (isStale()) {
      return;
    }

    this.mermaidDecorations.apply(editor, rangesByKey, dataUrisByKey);
    editor.setDecorations(this.hideFence, []);
    editor.setDecorations(hoverIndicatorDecorationType as never, indicatorRanges);
  }

  private async updateWithInsets(
    editor: TextEditor,
    mermaidBlocks: MermaidBlock[],
    normalizedText: string,
    isStale: () => boolean,
    theme: 'default' | 'dark',
    fontFamily: string | undefined,
    hoverIndicatorDecorationType: { dispose(): void } & { key?: string },
  ): Promise<void> {
    const lineHeight = getEditorLineHeight();
    const fontSize = workspace.getConfiguration('editor').get<number>('fontSize', 14);
    const maxWidth = Math.round(fontSize * 0.6 * 200);
    const wantedInsets = new Map<string, InsetSpec>();
    const fenceLines: Range[] = [];
    const open = this.openBlocks.get(editor, mermaidBlocks.flatMap(block => {
      const range = createRange(editor, block.startPos, block.endPos, normalizedText);
      return range ? [{ startLine: range.start.line, endLine: range.end.line }] : [];
    }));

    await mapWithConcurrency(mermaidBlocks, this.maxConcurrency, async (block) => {
      if (isStale()) return;
      const range = createRange(editor, block.startPos, block.endPos, normalizedText);
      if (!range) return;

      const key = getMermaidBlockCacheKey(block, theme, fontFamily);
      let sized: SizedSvg | undefined;
      try {
        sized = sizeSvg(await this.getNaturalSvg(key, block.source, theme, fontFamily), maxWidth);
      } catch (error) {
        logWarn('Mermaid render failed', error);
        const width = Math.max(400, block.numLines * 20);
        const height = Math.max(3, block.numLines) * 20;
        sized = { svg: createErrorSvg(errorMessageOf(error), width, height, theme === 'dark'), height };
      }
      if (!sized || isStale()) return;

      const document = editor.document;
      const fenceEndLine = document.positionAt(mapNormalizedToOriginal(block.endPos - 1, normalizedText)).line;
      const indent = visualColumn(editor, range.start.line, range.start.character);
      // Open: source with the diagram below the closing fence. Closed: diagram below the hidden opening fence text,
      // the patched workbench hides the rows through the closing fence.
      const cursorInside = open.has(range.start.line);
      const line = cursorInside ? fenceEndLine : range.start.line;
      if (!cursorInside) fenceLines.push(document.lineAt(line).range);
      const data_uri = svgToDataUriBase64(sized.svg);
      wantedInsets.set(`${line}|${indent}|${key}`, {
        line,
        lines: Math.ceil(sized.height / lineHeight),
        indent,
        body: `<img data-cell="" src="${data_uri}" style="display: block;">`,
        onClick: () => showDiagramTab(data_uri),
        hiddenRows: cursorInside ? undefined : fenceEndLine - line,
      });
    });

    if (isStale()) return;
    this.insets.sync(editor, wantedInsets);
    this.mermaidDecorations.clear(editor);
    editor.setDecorations(this.hideFence, fenceLines);
    editor.setDecorations(hoverIndicatorDecorationType as never, []);
  }

  private getNaturalSvg(key: string, source: string, theme: 'default' | 'dark', fontFamily?: string): Promise<string> {
    let promise = this.naturalSvgCache.get(key);
    if (!promise) {
      promise = renderMermaidSvgNatural(source, { theme, fontFamily });
      this.naturalSvgCache.set(key, promise);
      promise.catch(() => this.naturalSvgCache.delete(key));
    }
    return promise;
  }
}
