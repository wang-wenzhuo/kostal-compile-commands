import * as assert from 'assert';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	buildClangdConfig,
	discoverStubHeaderNames,
	filterEntriesForClangd,
	matchGlob,
	upsertClangdConfig,
	writeStubHeaders,
} from '../compileCommands/clangdCompatibility.js';
import type { CompilationDatabaseEntry } from '../compileCommands/parser.js';

suite('Clangd Compatibility', () => {
	let tempDirectory: string;

	setup(async () => {
		tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'clangd-compatibility-'));
	});

	teardown(async () => {
		if (tempDirectory) {
			await fs.rm(tempDirectory, { recursive: true, force: true });
		}
	});

	test('matches case-insensitively and normalizes Windows separators', () => {
		assert.strictEqual(matchGlob('Rte_Main.C', ['**/rte_*.c']), true);
		assert.strictEqual(matchGlob('Source\\Core0\\Rte_Main.c', ['**/Rte_*.c']), true);
		assert.strictEqual(matchGlob('MemMap_Compatibility.h', ['*memmap*.H']), true);
		assert.strictEqual(matchGlob('Rte_A.c', ['Rte_?.c']), true);
		assert.strictEqual(matchGlob('Rte_Main.cpp', ['**/Rte_*.c']), false);
		assert.strictEqual(matchGlob('Source/Rte_Main.c', ['Rte_*.c']), false);
	});

	test('filters generated translation units by basename and full path patterns', () => {
		const entries: CompilationDatabaseEntry[] = [
			{ directory: '/project', file: '/project/Generated/Rte_Main.c', command: 'cctc.exe' },
			{ directory: '/project', file: '/project/Source/App.c', command: 'cctc.exe' },
		];
		const result = filterEntriesForClangd(entries, ['**/Rte_*.c']);

		assert.deepStrictEqual(result.excluded, [entries[0]]);
		assert.deepStrictEqual(result.kept, [entries[1]]);
		assert.deepStrictEqual(filterEntriesForClangd(entries, ['/project/Source/*.c']).excluded, [entries[1]]);
	});

	test('discovers matching headers from attached and quoted include paths', async () => {
		const firstDirectory = path.join(tempDirectory, 'Source', 'Core0', 'BSW', 'GenData_Vector');
		const secondDirectory = path.join(firstDirectory, 'Components');
		await fs.mkdir(secondDirectory, { recursive: true });
		await fs.writeFile(path.join(firstDirectory, 'MemMap_Compatibility.h'), 'header');
		await fs.writeFile(path.join(secondDirectory, 'MemMap_Component.h'), 'header');
		await fs.writeFile(path.join(secondDirectory, 'Compiler.h'), 'header');
		const entry: CompilationDatabaseEntry = {
			directory: tempDirectory,
			file: path.join(tempDirectory, 'main.c'),
			command: 'cctc.exe -ISource/Core0/BSW/GenData_Vector/ -I "Source/Core0/BSW/GenData_Vector/Components" -IMissing',
		};

		assert.deepStrictEqual(
			(await discoverStubHeaderNames([entry], ['**/MemMap*.h'])).sort(),
			['MemMap_Compatibility.h', 'MemMap_Component.h'],
		);
	});

	test('writes empty stub files without overwriting nonempty files', async () => {
		const stubDirectory = path.join(tempDirectory, 'stubs');
		await fs.mkdir(stubDirectory);
		await fs.writeFile(path.join(stubDirectory, 'Existing.h'), 'keep');
		await fs.writeFile(path.join(stubDirectory, 'Empty.h'), '');

		assert.deepStrictEqual(await writeStubHeaders(['New.h', 'Existing.h', 'Empty.h'], stubDirectory), {
			created: ['New.h'],
			total: 3,
		});
		assert.strictEqual(await fs.readFile(path.join(stubDirectory, 'Existing.h'), 'utf8'), 'keep');
	});

	test('builds a managed YAML config using POSIX separators', () => {
		assert.strictEqual(
			buildClangdConfig('.clangd-stubs\\headers'),
			'# managed by kostal-compile-commands (clangd compatibility) — do not remove\nCompileFlags:\n  Add: [-iquote.clangd-stubs/headers]\n',
		);
	});

	test('creates, updates, and preserves user-owned clangd config', async () => {
		const content = buildClangdConfig('.stubs');
		assert.strictEqual(await upsertClangdConfig(tempDirectory, content), 'created');
		assert.strictEqual(await fs.readFile(path.join(tempDirectory, '.clangd'), 'utf8'), content);

		const updated = buildClangdConfig('.other-stubs');
		assert.strictEqual(await upsertClangdConfig(tempDirectory, updated), 'updated');
		assert.strictEqual(await fs.readFile(path.join(tempDirectory, '.clangd'), 'utf8'), updated);

		await fs.writeFile(path.join(tempDirectory, '.clangd'), 'CompileFlags:\n  Add: [-Wall]\n');
		assert.strictEqual(await upsertClangdConfig(tempDirectory, content), 'skipped-user-file');
		assert.strictEqual(await fs.readFile(path.join(tempDirectory, '.clangd'), 'utf8'), 'CompileFlags:\n  Add: [-Wall]\n');
	});
});
