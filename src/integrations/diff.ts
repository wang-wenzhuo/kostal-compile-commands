import * as vscode from 'vscode';

interface PatchFile {
	title: string;
	oldTitle: string;
	newTitle: string;
	hunks: PatchHunk[];
}

interface PatchHunk {
	header: string;
	oldStart: number;
	newStart: number;
	oldLines: string[];
	newLines: string[];
}

interface ContentProviderDocument {
	side: 'left' | 'right';
	lines: string[];
}

const providerScheme = 'kostal-patch';
const documents = new Map<string, ContentProviderDocument>();

export function registerDiffIntegration(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.workspace.registerTextDocumentContentProvider(providerScheme, {
			provideTextDocumentContent(uri: vscode.Uri): string {
				return documents.get(uri.toString())?.lines.join('\n') ?? '';
			},
		}),
		vscode.commands.registerCommand(
			'kostal-compile-commands.openDiffInDiffEditor',
			async (resource?: vscode.Uri) => openPatchInDiffEditor(resource),
		),
	);
}

export async function openPatchInDiffEditor(resource?: vscode.Uri): Promise<void> {
	const uri = resource ?? vscode.window.activeTextEditor?.document.uri;
	if (!uri) {
		void vscode.window.showWarningMessage(vscode.l10n.t('Open or select a .diff or .patch file first.'));
		return;
	}

	let patchText: string;
	try {
		const bytes = await vscode.workspace.fs.readFile(uri);
		patchText = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
	} catch (error) {
		void vscode.window.showErrorMessage(vscode.l10n.t('Unable to read the patch file: {0}', getErrorMessage(error)));
		return;
	}

	const patchFiles = parsePatchFiles(patchText);
	if (patchFiles.length === 0) {
		void vscode.window.showWarningMessage(vscode.l10n.t('No unified diff hunks were found in this patch file.'));
		return;
	}

	const selected = patchFiles.length === 1
		? patchFiles[0]
		: await vscode.window.showQuickPick(patchFiles.map((patchFile) => ({
			label: patchFile.title,
			description: patchFile.oldTitle === patchFile.newTitle ? patchFile.oldTitle : `${patchFile.oldTitle} → ${patchFile.newTitle}`,
			patchFile,
		})), {
			placeHolder: vscode.l10n.t('Select a file from the patch'),
		});

	if (!selected) {
		return;
	}

	const patchFile = 'patchFile' in selected ? selected.patchFile : selected;
	await vscode.commands.executeCommand(
		'vscode.diff',
		await createDocumentUri(patchFile, 'left'),
		await createDocumentUri(patchFile, 'right'),
		`${patchFile.title} (Diff)`,
	);
}

export function parsePatchFiles(patchText: string): PatchFile[] {
	const normalized = patchText.replace(/\r\n?/g, '\n');
	const lines = normalized.split('\n');
	const files: PatchFile[] = [];
	let current: PatchFile | undefined;
	let hunks: PatchHunk[] = [];
	let hunk: PatchHunk | undefined;

	const flushHunk = (): void => {
		if (hunk) {
			hunks.push(hunk);
			hunk = undefined;
		}
	};
	const flushFile = (): void => {
		flushHunk();
		if (current && hunks.length > 0) {
			files.push({ ...current, hunks });
		}
		current = undefined;
		hunks = [];
	};

	for (const line of lines) {
		if (line.startsWith('diff --git ')) {
			flushFile();
			const names = parseGitDiffNames(line);
			current = {
				title: names.newName === '/dev/null' ? names.oldName : names.newName,
				oldTitle: names.oldName,
				newTitle: names.newName,
				hunks: [],
			};
			continue;
		}

		if (line.startsWith('--- ')) {
			if (hunk || hunks.length > 0) {
				flushFile();
			}
			if (!current) {
				current = {
					title: '',
					oldTitle: '',
					newTitle: '',
					hunks: [],
				};
			}
			current.oldTitle = stripPatchPrefix(line.slice(4));
			continue;
		}

		if (line.startsWith('+++ ') && current) {
			current.newTitle = stripPatchPrefix(line.slice(4));
			current.title = current.newTitle === '/dev/null' ? current.oldTitle : current.newTitle;
			continue;
		}

		const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
		if (hunkMatch) {
			flushHunk();
			hunk = {
				header: line,
				oldStart: Number(hunkMatch[1]),
				newStart: Number(hunkMatch[3]),
				oldLines: [],
				newLines: [],
			};
			continue;
		}

		if (hunk) {
			if (line.startsWith('+')) {
				hunk.newLines.push(line.slice(1));
			} else if (line.startsWith('-')) {
				hunk.oldLines.push(line.slice(1));
			} else if (line.startsWith(' ')) {
				const value = line.slice(1);
				hunk.oldLines.push(value);
				hunk.newLines.push(value);
			} else if (line.startsWith('\\ No newline at end of file')) {
				continue;
			} else if (/^@@ /.test(line)) {
				continue;
			} else {
				flushHunk();
			}
		}

		if (!current && (line.startsWith('--- ') || line.startsWith('+++ '))) {
			const maybeOld = line.startsWith('--- ') ? stripPatchPrefix(line.slice(4)) : '';
			const maybeNew = line.startsWith('+++ ') ? stripPatchPrefix(line.slice(4)) : '';
			if (maybeOld || maybeNew) {
				current = {
					title: maybeNew || maybeOld,
					oldTitle: maybeOld,
					newTitle: maybeNew,
					hunks: [],
				};
			}
		}
	}

	flushFile();
	return files;
}

async function createDocumentUri(patchFile: PatchFile, side: 'left' | 'right'): Promise<vscode.Uri> {
	const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
	const resolvedUri = await resolveProjectFileUri(patchFile);
	let lines: string[];

	if (resolvedUri) {
		const bytes = await vscode.workspace.fs.readFile(resolvedUri);
		const currentLines = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
		const oldContentMatches = patchFile.hunks.every((hunk) =>
			findHunkStart(currentLines, hunk.oldLines, hunk.oldStart - 1) >= 0);
		const newContentMatches = patchFile.hunks.every((hunk) =>
			findHunkStart(currentLines, hunk.newLines, hunk.newStart - 1) >= 0);

		if (side === 'left') {
			lines = oldContentMatches ? currentLines : reconstructOldContent(currentLines, patchFile.hunks);
		} else if (oldContentMatches && !newContentMatches) {
			lines = reconstructNewContent(currentLines, patchFile.hunks);
		} else {
			lines = currentLines;
		}
	} else if (side === 'left') {
		lines = patchFile.hunks.flatMap((hunk) => hunk.oldLines);
	} else {
		lines = patchFile.hunks.flatMap((hunk) => hunk.newLines);
	}
	const uri = vscode.Uri.from({
		scheme: providerScheme,
		path: `/${side}/${encodeURIComponent(patchFile.title)}/${key}`,
	});
	documents.set(uri.toString(), { side, lines });
	return uri;
}

async function resolveProjectFileUri(patchFile: PatchFile): Promise<vscode.Uri | undefined> {
	const names = [patchFile.newTitle, patchFile.oldTitle, patchFile.title]
		.map(normalizePatchPath)
		.filter((name, index, names) => name.length > 0 && names.indexOf(name) === index);

	for (const workspaceFolder of vscode.workspace.workspaceFolders ?? []) {
		for (const name of names) {
			const exactUri = vscode.Uri.joinPath(workspaceFolder.uri, name);
			try {
				await vscode.workspace.fs.stat(exactUri);
				return exactUri;
			} catch {
				// Try the next workspace-relative path.
			}
		}
	}

	for (const name of names) {
		const basename = name.split('/').pop();
		if (!basename) {
			continue;
		}
		const escapedBasename = basename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const matches = await vscode.workspace.findFiles(`**/${escapedBasename}`, '**/{node_modules,.git,out}/**', 100);
		for (const match of matches) {
			const normalizedMatch = normalizePatchPath(match.fsPath);
			if (names.some((candidate) => normalizedMatch.endsWith(`/${candidate}`) || normalizedMatch === candidate)) {
				return match;
			}
		}
	}

	return undefined;
}

function normalizePatchPath(name: string): string {
	return name
		.replace(/\\/g, '/')
		.replace(/^([a-zA-Z]:)?\/+/, '')
		.replace(/^(?:a|b)\//, '')
		.replace(/\/+$/, '')
		.toLowerCase();
}

function reconstructOldContent(currentLines: string[], hunks: PatchHunk[]): string[] {
	const oldLines = [...currentLines];
	const sortedHunks = [...hunks].sort((left, right) => right.newStart - left.newStart);

	for (const hunk of sortedHunks) {
		const desiredStart = hunk.newStart - 1;
		const start = findHunkStart(oldLines, hunk.newLines, desiredStart);
		if (start < 0) {
			continue;
		}
		const end = start + hunk.newLines.length;
		oldLines.splice(start, end - start, ...hunk.oldLines);
	}

	return oldLines;
}

function reconstructNewContent(currentLines: string[], hunks: PatchHunk[]): string[] {
	const newLines = [...currentLines];
	const sortedHunks = [...hunks].sort((left, right) => right.oldStart - left.oldStart);

	for (const hunk of sortedHunks) {
		const desiredStart = hunk.oldStart - 1;
		const start = findHunkStart(newLines, hunk.oldLines, desiredStart);
		if (start < 0) {
			continue;
		}
		const end = start + hunk.oldLines.length;
		newLines.splice(start, end - start, ...hunk.newLines);
	}

	return newLines;
}

function findHunkStart(lines: string[], hunkLines: string[], desiredStart: number): number {
	if (hunkLines.length === 0) {
		return desiredStart;
	}
	const normalizedEnd = Math.min(desiredStart, lines.length - hunkLines.length);
	for (let offset = 0; offset <= lines.length - hunkLines.length; offset++) {
		const candidates = [normalizedEnd - offset, normalizedEnd + offset];
		for (const candidate of candidates) {
			if (candidate < 0 || candidate > lines.length - hunkLines.length) {
				continue;
			}
			if (lines.slice(candidate, candidate + hunkLines.length).every((line, index) => line === hunkLines[index])) {
				return candidate;
			}
		}
	}
	return -1;
}

function parseGitDiffNames(line: string): { oldName: string; newName: string } {
	const match = /^diff --git (?:a\/)?(.+?) (?:b\/)?(.+)$/.exec(line);
	if (!match) {
		return { oldName: 'original', newName: 'modified' };
	}
	return { oldName: match[1], newName: match[2] };
}

function stripPatchPrefix(name: string): string {
	return name.replace(/\t.*$/, '').replace(/^[ab]\//, '');
}

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
