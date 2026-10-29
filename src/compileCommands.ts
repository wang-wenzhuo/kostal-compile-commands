import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const COMPILER_COMMAND = /^\s*\S*cctc\.exe\b/i;
const SOURCE_FILE = /^\s*((?:[A-Za-z]:[/\\]|\/)[^\r\n]*\.c)\s*$/i;

export interface CompilationDatabaseEntry {
	directory: string;
	file: string;
	command: string;
}

/** Translate MSYS drive paths into Windows drive paths, matching the host script. */
export function normalizeCompilationPath(value: string): string {
	return value.replace(/(?<![\w:])\/([a-zA-Z])\/(?=.)/g, '$1:/');
}

/** Parse the Make wrapper log and return TASKING C compiler entries. */
export function parseCompileCommands(log: string, projectDirectory: string): CompilationDatabaseEntry[] {
	const entries: CompilationDatabaseEntry[] = [];
	const lines = log.split(/\r?\n/);
	let index = 0;

	while (index < lines.length) {
		const line = lines[index++];
		if (!COMPILER_COMMAND.test(line)) {
			continue;
		}

		const firstPart = trimContinuation(line.trim());
		const commandParts = [firstPart];
		let source: string | undefined;
		while (index < lines.length) {
			const part = lines[index++].trim();
			const sourceMatch = SOURCE_FILE.exec(part);
			if (sourceMatch) {
				source = normalizeCompilationPath(sourceMatch[1]);
				commandParts.push(source);
				break;
			}

			const continuation = trimContinuation(part);
			if (continuation) {
				commandParts.push(continuation);
			}
		}

		const command = commandParts.join(' ');
		if (source && ` ${command} `.includes(' -o ')) {
			entries.push({
				directory: projectDirectory,
				file: source,
				command: normalizeCompilationPath(command).replace(/(?:\.\.\/){3}/g, ''),
			});
		}
	}

	return entries;
}

/** Read a wrapper log and parse its compilation database entries. */
export async function readCompileCommands(
	logPath: string,
	projectDirectory: string,
	signal?: AbortSignal,
): Promise<CompilationDatabaseEntry[]> {
	const log = await fs.readFile(logPath, { encoding: 'utf8', flag: 'r', signal });
	throwIfCancelled(signal);
	return parseCompileCommands(log, normalizeCompilationPath(projectDirectory));
}

/** Convert a Make wrapper log into a formatted compile_commands.json file. */
export async function generateCompileCommands(
	logPath: string,
	outputPath: string,
	projectDirectory: string,
	signal?: AbortSignal,
): Promise<CompilationDatabaseEntry[]> {
	const entries = await readCompileCommands(logPath, projectDirectory, signal);
	throwIfCancelled(signal);
	if (entries.length === 0) {
		throw new Error(`No TASKING C compile commands found in ${logPath}`);
	}

	await fs.writeFile(outputPath, `${JSON.stringify(entries, null, 2)}\n`, { encoding: 'utf8', signal });
	return entries;
}

function throwIfCancelled(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new Error('Compile commands generation cancelled');
	}
}

function trimContinuation(value: string): string {
	return value.endsWith('\\') ? value.slice(0, -1).trimEnd() : value;
}

export function getDefaultCompileCommandsPaths(makeDirectory: string, projectDirectory: string) {
	return {
		input: path.join(makeDirectory, 'compile_commands.txt'),
		output: path.join(makeDirectory, 'compile_commands.json'),
		projectDirectory: normalizeCompilationPath(projectDirectory),
	};
}
