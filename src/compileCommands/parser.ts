import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

const SOURCE_FILE = /((?:(?:[A-Za-z]:[/\\]|\/|(?:\.\.?[/\\])+)?[^\s\r\n\'\"]*)\.c)/gi;
const RESPONSE_FILE = /@((?:(?:[A-Za-z]:[/\\]|\/|(?:\.\.?[/\\])+)?[^\s\r\n\'\"]*)\.[^\s\r\n\'\"]*)/gi;
const INCLUDE_PATH = /-I((?:(?:[A-Za-z]:[/\\]|\/|(?:\.\.?[/\\])+)?[^\s\r\n\'\"]*)\/)/gi;
const ANY_PATH = /((?:(?:[A-Za-z]:[/\\]|\/|(?:\.\.?[/\\])+)?(?:[^\s\r\n\'\"]\/|\.)+)\.[^\s\r\n\'\"]*)/gi;

export type CompilerType = 'gcc' | 'cctc';

export interface CompilationDatabaseEntry {
	directory: string;
	file: string;
	command: string;
}

export interface CompileCommandsArguments {
	projectDirectory: string,
	executeMakeDirectory: string,
	compiler: CompilerType,
}

/** Translate MSYS drive paths into Windows drive paths, matching the host script. */
export function normalizeCompilationPath(value: string): string {
	return value.replace(/(?<![\w:])\/([a-zA-Z])\/(?=.)/g, '$1:/');
}

/** Parse the Make wrapper log and return entries for the selected compiler. */
export async function parseCompileCommands(
	log: string,
	compilerCommandsArguments: CompileCommandsArguments,
	signal?: AbortSignal,
): Promise<CompilationDatabaseEntry[]> {
	if (compilerCommandsArguments.compiler === undefined) {
		compilerCommandsArguments.compiler = 'gcc';
	}
	const entries: CompilationDatabaseEntry[] = [];
	const fileCache = new Map<string, string>();
	const lines = log.split(/\r?\n/);
	let index = 0;

	while (index < lines.length) {
		const line = lines[index++];
		if (!isCompilerCommand(line, compilerCommandsArguments.compiler)) {
			continue;
		}

		const firstPart = trimQuotes(trimContinuation(line.trim()));
		const commandParts = [firstPart];
		let source: string | undefined;
		let continuation = isContinuationLine(line.trim());
		while (index < lines.length && continuation) {
			const part = lines[index++].trim();
			const sourceMatch = SOURCE_FILE.exec(part);

			if (isResponseLine(part)) {
				console.info(`response file line in compile commands: ${part}`);
				const responseFilePathRaw = part.match(RESPONSE_FILE)?.[0]?.replace("@","");
				let responseFilePath: string | undefined;
				let resolvedResponseFilePath: string | undefined;
				let responseFileContent: string | undefined;
				if (responseFilePathRaw) {
					responseFilePath = normalizeCompilationPath(responseFilePathRaw);
				}
				else{
					throw new Error(vscode.l10n.t('Failed to parse response file path from line: {0}', part));
				}
				if (responseFilePath) {
					if (!path.isAbsolute(responseFilePath)) {
						resolvedResponseFilePath = path.resolve(compilerCommandsArguments.executeMakeDirectory, responseFilePath);
					}
					if (!fileCache.has(responseFilePath)) {
						responseFileContent = await fs.readFile(resolvedResponseFilePath || responseFilePath, { encoding: 'utf8', flag: 'r', signal });
						throwIfCancelled(signal);
						fileCache.set(responseFilePath, responseFileContent);
					}
					else {
						responseFileContent = fileCache.get(responseFilePath);
					}
				}
				commandParts.push(responseFileContent?.replaceAll(/\r?\n/g, ' ') || '');
			}

			if (isResponseLine(part) && isContinuationLine(part)) {
				continuation = true;
			}
			else if (isContinuationLine(part)) {
				commandParts.push(trimContinuation(part));
				continuation = true;
			}
			else if (sourceMatch) {
				source = normalizeCompilationPath(sourceMatch[1]);
				commandParts.push(part);
				continuation = false;
			}
			else {
				commandParts.push(part);
				continuation = false;
			}
		}

		const command = commandParts.join(' ');
		if (commandParts.length > 0 && source) {
			const relativeSourcePath = command.replaceAll(ANY_PATH, (match, capturedPath) =>
				resolveCommandPath(
					capturedPath,
					compilerCommandsArguments.executeMakeDirectory,
					compilerCommandsArguments.projectDirectory
				)
			);
			entries.push({
				directory: compilerCommandsArguments.projectDirectory,
				file: resolveCommandPath(source, compilerCommandsArguments.executeMakeDirectory, compilerCommandsArguments.projectDirectory),
				command: relativeSourcePath,
			});
		}
	}

	return entries;
}

/** Read a wrapper log and parse its compilation database entries. */
export async function readCompileCommands(
	logPath: string,
	compilerCommandsArguments: CompileCommandsArguments,
	signal?: AbortSignal,
): Promise<CompilationDatabaseEntry[]> {
	const log = await fs.readFile(logPath, { encoding: 'utf8', flag: 'r', signal });
	throwIfCancelled(signal);
	return await parseCompileCommands(log, compilerCommandsArguments, signal);
}

/** Convert a Make wrapper log into a formatted compile_commands.json file. */
export async function generateCompileCommands(
	logPath: string,
	outputPath: string,
	projectDirectory: string,
	executeMakeDirectory: string,
	compiler: CompilerType = 'gcc',
	signal?: AbortSignal,
): Promise<CompilationDatabaseEntry[]> {
	const entries = await readCompileCommands(logPath, { projectDirectory, executeMakeDirectory, compiler }, signal);
	throwIfCancelled(signal);
	if (entries.length === 0) {
		throw new Error(vscode.l10n.t(`No ${0} compile commands found in ${1}`,compiler,logPath));
	}

	await fs.writeFile(outputPath, `${JSON.stringify(entries, null, 2)}\n`, { encoding: 'utf8', signal });
	return entries;
}

function throwIfCancelled(signal?: AbortSignal): void {
	if (signal?.aborted) {
		throw new Error(vscode.l10n.t('Compile commands generation cancelled'));
	}
}

function trimContinuation(value: string): string {
	return value.endsWith('\\') ? value.slice(0, -1).trimEnd() : value;
}

function trimQuotes(value: string): string {
	return value.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
}

function isContinuationLine(line: string): boolean {
	return line.trim().endsWith('\\');
}

function isResponseLine(line: string): boolean {
	return line.trim().startsWith('@');
}

function isCompilerCommand(line: string, compiler: CompilerType): boolean {
	const commandMatch = /^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(line);
	if (!commandMatch) {
		return false;
	}

	const executable = commandMatch[1] ?? commandMatch[2] ?? commandMatch[3];
	const basename = path.posix.basename(executable.replace(/\\/g, '/'));
	return compiler === 'gcc'
		? /^gcc(?:\.exe)?$/i.test(basename)
		: /^cctc(?:\.exe)?$/i.test(basename);
}

function resolveCommandPath(command: string, executeMakeDirectory: string, baseDirectory: string): string {
	return absoluteToRelativePath(path.resolve(executeMakeDirectory, command), baseDirectory);
}

function absoluteToRelativePath(absolutePath: string, baseDirectory: string): string {
	return path.relative(baseDirectory, absolutePath);
}

export function getDefaultCompileCommandsPaths(makeDirectory: string, projectDirectory: string) {
	return {
		input: path.join(makeDirectory, 'compile_commands.txt'),
		output: path.join(makeDirectory, 'compile_commands.json'),
		projectDirectory: normalizeCompilationPath(projectDirectory),
	};
}
