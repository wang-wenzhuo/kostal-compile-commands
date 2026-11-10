import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { CompilationDatabaseEntry } from './compileCommands.js';

const MANAGED_CLANGD_MARKER = '# managed by kostal-compile-commands (clangd compatibility) — do not remove';
const globRegexCache = new Map<string, RegExp>();

/** Match a filename or normalized path against case-insensitive glob patterns. */
export function matchGlob(name: string, patterns: string[]): boolean {
	const normalizedName = name.replace(/\\/g, '/');
	return patterns.some((pattern) => {
		const normalizedPattern = pattern.replace(/\\/g, '/');
		let regex = globRegexCache.get(normalizedPattern);
		if (!regex) {
			regex = globToRegExp(normalizedPattern);
			globRegexCache.set(normalizedPattern, regex);
		}
		return regex.test(normalizedName);
	});
}

/** Split compilation database entries into retained and excluded clangd entries. */
export function filterEntriesForClangd(
	entries: CompilationDatabaseEntry[],
	excludePatterns: string[],
): { kept: CompilationDatabaseEntry[]; excluded: CompilationDatabaseEntry[] } {
	const kept: CompilationDatabaseEntry[] = [];
	const excluded: CompilationDatabaseEntry[] = [];

	for (const entry of entries) {
		const isExcluded = excludePatterns.some((pattern) => {
			const normalizedPattern = pattern.replace(/\\/g, '/');
			const candidate = normalizedPattern.includes('/')
				? entry.file.replace(/\\/g, '/')
				: path.posix.basename(entry.file.replace(/\\/g, '/'));
			return matchGlob(candidate, [normalizedPattern]);
		});
		(isExcluded ? excluded : kept).push(entry);
	}

	return { kept, excluded };
}

/** Find matching header filenames in include directories used by the entries. */
export async function discoverStubHeaderNames(
	entries: CompilationDatabaseEntry[],
	headerPatterns: string[],
): Promise<string[]> {
	const includeDirectories = new Set<string>();
	for (const entry of entries) {
		const args = tokenizeCommand(entry.command);
		for (let index = 0; index < args.length; index++) {
			const arg = args[index];
			if (arg === '-I' && index + 1 < args.length) {
				includeDirectories.add(path.resolve(entry.directory, args[++index]));
			} else if (arg.startsWith('-I') && arg.length > 2) {
				includeDirectories.add(path.resolve(entry.directory, arg.slice(2)));
			}
		}
	}

	const headerNames = new Set<string>();
	for (const directory of includeDirectories) {
		let files: { name: string; isFile(): boolean }[];
		try {
			files = await fs.readdir(directory, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const file of files) {
			if (file.isFile() && matchGlob(file.name, headerPatterns)) {
				headerNames.add(file.name);
			}
		}
	}

	return [...headerNames];
}

/** Create missing empty stub files without replacing user-provided content. */
export async function writeStubHeaders(
	names: string[],
	stubDir: string,
): Promise<{ created: string[]; total: number }> {
	await fs.mkdir(stubDir, { recursive: true });
	const created: string[] = [];
	for (const name of names) {
		const fileName = path.basename(name);
		const filePath = path.join(stubDir, fileName);
		try {
			await fs.writeFile(filePath, '', { encoding: 'utf8', flag: 'wx' });
			created.push(fileName);
		} catch (error) {
			if (!isNodeError(error) || error.code !== 'EEXIST') {
				throw error;
			}
			const existing = await fs.stat(filePath);
			if (existing.size === 0) {
				continue;
			}
		}
	}
	return { created, total: names.length };
}

/** Build the managed clangd YAML configuration for a relative stub directory. */
export function buildClangdConfig(stubDirRelative: string): string {
	const posixStubDir = stubDirRelative.replace(/\\/g, '/').replace(/\/$/, '');
	return `${MANAGED_CLANGD_MARKER}\nCompileFlags:\n  Add: [-iquote${posixStubDir}]\n`;
}

/** Create or update .clangd only when it is absent or managed by this extension. */
export async function upsertClangdConfig(
	projectRoot: string,
	content: string,
): Promise<'created' | 'updated' | 'skipped-user-file'> {
	const configPath = path.join(projectRoot, '.clangd');
	let existing: string;
	try {
		existing = await fs.readFile(configPath, 'utf8');
	} catch (error) {
		if (isNodeError(error) && error.code === 'ENOENT') {
			await fs.writeFile(configPath, content, 'utf8');
			return 'created';
		}
		throw error;
	}

	if (!existing.split(/\r?\n/, 1)[0].includes(MANAGED_CLANGD_MARKER)) {
		return 'skipped-user-file';
	}
	await fs.writeFile(configPath, content, 'utf8');
	return 'updated';
}

function globToRegExp(pattern: string): RegExp {
	let source = '^';
	for (let index = 0; index < pattern.length; index++) {
		const char = pattern[index];
		if (char === '*') {
			if (pattern[index + 1] === '*') {
				index++;
				if (pattern[index + 1] === '/') {
					source += '(?:.*/)?';
					index++;
				} else {
					source += '.*';
				}
			} else {
				source += '[^/]*';
			}
		} else if (char === '?') {
			source += '[^/]';
		} else {
			source += char.replace(/[|\\{}()[\]^$+?.]/g, '\\$&');
		}
	}
	return new RegExp(`${source}$`, 'i');
}

function tokenizeCommand(command: string): string[] {
	const args: string[] = [];
	let token = '';
	let quote: string | undefined;
	let inToken = false;
	for (let index = 0; index < command.length; index++) {
		const char = command[index];
		if (quote) {
			if (char === quote) {
				quote = undefined;
			} else if (char === '\\' && command[index + 1] === quote) {
				token += command[++index];
			} else {
				token += char;
			}
			inToken = true;
		} else if (char === '"' || char === "'") {
			quote = char;
			inToken = true;
		} else if (/\s/.test(char)) {
			if (inToken) {
				args.push(token);
				token = '';
				inToken = false;
			}
		} else {
			token += char;
			inToken = true;
		}
	}
	if (inToken) {
		args.push(token);
	}
	return args;
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
	return error instanceof Error && 'code' in error;
}
