import * as assert from 'node:assert/strict';
import { parseCompileCommands } from '../compileCommands/parser.js';

suite('Compile commands parser', () => {
	test('recognizes a quoted GCC executable by default', () => {
		const log = [
			'"D:/devtools/Kostal-Eclipse-SWENG/mingw/bin/gcc" \\',
			'@../../../BuildTools/Core0/Make/lists/ipath.txt \\',
			'-o output.o \\',
			'D:/project/src/main.c',
		].join('\n');

		parseCompileCommands(log, {projectDirectory:'D:/project',executeMakeDirectory:"D:/project/BuildTools/Core0/Make",compiler:"gcc"}).then(
			(entries) => {
				assert.strictEqual(entries.length, 1);
				assert.strictEqual(entries[0].file, 'D:/project/src/main.c');
				assert.match(entries[0].command, /@BuildTools/);
			}
		);
	});

	test('recognizes cctc only when selected', () => {
		const log = [
			'"D:/toolchain/bin/cctc.exe" \\',
			'-o output.o \\',
			'D:/project/src/main.c',
		].join('\n');

		parseCompileCommands(log, {projectDirectory:'D:/project',executeMakeDirectory:"D:/project/BuildTools/Core0/Make",compiler:"gcc"}).then(
			(entries) => {
				assert.strictEqual(entries.length, 0);
			}
		);

		parseCompileCommands(log, {projectDirectory:'D:/project',executeMakeDirectory:"D:/project/BuildTools/Core0/Make",compiler:"cctc"}).then(
			(entries) => {
				assert.strictEqual(entries.length, 1);
			}
		);
	});

	test('recognizes relative source paths', () => {
		const source = '	-MF ../../../BuildTools/Core0/Make/dep/FeeWrapper_ProjectSpecific.d ../../../Source/Core0/BSW/CDDs/FeeWrapper/xtn/FeeWrapper_ProjectSpecific.c ';
		const log = [
			'"D:/devtools/Kostal-Eclipse-SWENG/mingw/bin/gcc" \\',
			'-o FeeWrapper_ProjectSpecific.o \\',
			source,
		].join('\n');

		parseCompileCommands(log, {projectDirectory:'D:/project',executeMakeDirectory:"D:/project/BuildTools/Core0/Make",compiler:"gcc"}).then(
			(entries) => {
				assert.strictEqual(entries.length, 1);
				assert.strictEqual(entries[0].file, 'D:/project/../../../Source/Core0/BSW/CDDs/FeeWrapper/xtn/FeeWrapper_ProjectSpecific.c');
			}
		);
	});
});
