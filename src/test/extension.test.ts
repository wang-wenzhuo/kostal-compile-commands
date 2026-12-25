import * as assert from 'assert';

// You can import and use all API from the 'vscode' module
// as well as import your extension to test it
import * as vscode from 'vscode';
// import * as myExtension from '../../extension';
import { parsePatchFiles } from '../integrations/diff';

suite('Extension Test Suite', () => {
	vscode.window.showInformationMessage('Start all tests.');

	test('Sample test', () => {
		assert.strictEqual(-1, [1, 2, 3].indexOf(5));
		assert.strictEqual(-1, [1, 2, 3].indexOf(0));
	});

		test('Parses git and traditional patch hunks', () => {
			const gitPatch = [
				'diff --git a/src/example.c b/src/example.c',
				'index 1111111..2222222 100644',
				'--- a/src/example.c',
				'+++ b/src/example.c',
				'@@ -1,3 +1,3 @@',
				' int before;',
				'-int oldValue;',
				'+int newValue;',
				' int after;',
			].join('\n');

			const files = parsePatchFiles(gitPatch);
			assert.strictEqual(files.length, 1);
			assert.strictEqual(files[0].title, 'src/example.c');
			assert.strictEqual(files[0].hunks.length, 1);
			assert.deepStrictEqual(files[0].hunks[0].oldLines, ['int before;', 'int oldValue;', 'int after;']);
			assert.deepStrictEqual(files[0].hunks[0].newLines, ['int before;', 'int newValue;', 'int after;']);
		});

		test('Separates multiple traditional patch files', () => {
			const patch = [
				'--- a/one.c',
				'+++ b/one.c',
				'@@ -1 +1 @@',
				'-oldOne',
				'+newOne',
				'--- a/two.c',
				'+++ b/two.c',
				'@@ -1 +1 @@',
				'-oldTwo',
				'+newTwo',
			].join('\n');

			const files = parsePatchFiles(patch);
			assert.strictEqual(files.length, 2);
			assert.strictEqual(files[0].title, 'one.c');
			assert.strictEqual(files[1].title, 'two.c');
		});
});
