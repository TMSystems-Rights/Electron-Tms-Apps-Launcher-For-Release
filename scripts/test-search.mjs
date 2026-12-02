/**
 * 検索の正規化とハイライトを、renderer の search.js を VM で実行して検証する
 * ファイルは書かない。終了コード 0 は成功、アサーション失敗は 1
 * @file
 */
import ASSERT from 'node:assert/strict';
import FS from 'node:fs';
import PATH from 'node:path';
import VM from 'node:vm';
import { fileURLToPath } from 'node:url';

/** リポジトリルート。search.js をここから読む */
const ROOT_DIR = PATH.resolve(PATH.dirname(fileURLToPath(import.meta.url)), '..');
/** 検証する search.js のソース。ファイルは書き換えない */
const SOURCE   = FS.readFileSync(PATH.join(ROOT_DIR, 'src', 'renderer', 'main-view', 'search.js'), 'utf8');
/** VM に渡すグローバル。Search はソースが TMS_AL へ足す */
const CONTEXT  = {
	// search.js がメソッドを足す入れ物。初期は空
	TMS_AL: {}
};

VM.runInNewContext(SOURCE, CONTEXT, {
	// スタックに出すファイル名。実パスではなく表示用
	filename: 'search.js'
});

/** VM 上の検索関数。プレーンな値へ戻してから比較する */
const { Normalize: NORMALIZE, BuildHighlightParts: BUILD_HIGHLIGHT_PARTS, Contains: CONTAINS, ContainsApp: CONTAINS_APP, GetPathFileName: GET_PATH_FILE_NAME, Matches: MATCHES, MatchesApp: MATCHES_APP, MergeSearchGroups: MERGE_SEARCH_GROUPS } = CONTEXT.TMS_AL.Search;

/**
 * VMコンテキスト由来の値を通常のプレーン値へ変換する
 * @param {unknown} value 変換対象
 * @returns {unknown} プレーン値
 */
function ToPlain(value) {
	return JSON.parse(JSON.stringify(value));
}

ASSERT.equal(NORMALIZE(' Ａ b　C '), 'abc');
ASSERT.equal(MATCHES('abc', 'ab'), true);
ASSERT.equal(MATCHES('acb', 'ab'), true);
ASSERT.equal(MATCHES('bca', 'ab'), true);
ASSERT.equal(MATCHES('AaA Tool', 'aaa'), true);
ASSERT.equal(MATCHES('Aa Tool', 'aaa'), false);
ASSERT.equal(MATCHES('Ｔｅａｍｓ', 'teams'), true);
ASSERT.equal(MATCHES('Visual Studio Code', 'v c s'), true);
ASSERT.equal(MATCHES('Visual Studio Code', 'xyz'), false);
ASSERT.equal(MATCHES('anything', '   '), false);

ASSERT.equal(CONTAINS('Microsoft Teams', 'teams'), true);
ASSERT.equal(CONTAINS('ms-teams', 'teams'), true);
ASSERT.equal(CONTAINS('Microsoft Edge TMS', 'teams'), false);
ASSERT.equal(CONTAINS('TAME Sort Utility', 'teams'), false);
ASSERT.equal(MATCHES('TAME Sort Utility', 'teams'), true);
ASSERT.equal(CONTAINS('Visual Studio Code', 'v c s'), false);
ASSERT.equal(CONTAINS('anything', '   '), false);

ASSERT.deepEqual(ToPlain(BUILD_HIGHLIGHT_PARTS('LaunchFDE.bat', 'launch')), [
	{ text: 'Launch', highlight: true, kind: 'partial' },
	{ text: 'FDE.bat', highlight: false }
]);
ASSERT.deepEqual(ToPlain(BUILD_HIGHLIGHT_PARTS('Code code', 'code')), [
	{ text: 'Code', highlight: true, kind: 'partial' },
	{ text: ' ', highlight: false },
	{ text: 'code', highlight: true, kind: 'partial' }
]);
ASSERT.deepEqual(ToPlain(BUILD_HIGHLIGHT_PARTS('Ｔｅａｍｓ', 'teams')), [{ text: 'Ｔｅａｍｓ', highlight: true, kind: 'partial' }]);
ASSERT.deepEqual(ToPlain(BUILD_HIGHLIGHT_PARTS('Visual Studio Code', 'v c s')), [
	{ text: 'V', highlight: true, kind: 'character' },
	{ text: 'i', highlight: false },
	{ text: 's', highlight: true, kind: 'character' },
	{ text: 'ual Studio ', highlight: false },
	{ text: 'C', highlight: true, kind: 'character' },
	{ text: 'ode', highlight: false }
]);
ASSERT.deepEqual(ToPlain(BUILD_HIGHLIGHT_PARTS('TAME Sort Utility', 'teams')), [
	{ text: 'T', highlight: true, kind: 'character' },
	{ text: 'A', highlight: true, kind: 'character' },
	{ text: 'M', highlight: true, kind: 'character' },
	{ text: 'E', highlight: true, kind: 'character' },
	{ text: ' ', highlight: false },
	{ text: 'S', highlight: true, kind: 'character' },
	{ text: 'ort Utility', highlight: false }
]);
ASSERT.deepEqual(ToPlain(BUILD_HIGHLIGHT_PARTS('Other.exe', 'teams')), [{ text: 'Other.exe', highlight: false }]);

ASSERT.equal(GET_PATH_FILE_NAME('C:\\Program Files\\Microsoft VS Code\\Code.exe'), 'Code.exe');
ASSERT.equal(GET_PATH_FILE_NAME('C:/Tools/ms-teams.exe'), 'ms-teams.exe');
ASSERT.equal(GET_PATH_FILE_NAME('"C:\\Tools\\quoted-app.exe"'), 'quoted-app.exe');
ASSERT.equal(GET_PATH_FILE_NAME('C:\\Tools\\Trailing\\'), 'Trailing');

ASSERT.equal(MATCHES_APP('Launch Helper', 'C:\\Program Files\\Microsoft VS Code\\Code.exe', 'code'), true);
ASSERT.equal(MATCHES_APP('Launch Helper', 'C:\\Tools\\TAME Sort Utility.exe', 'teams'), true);
ASSERT.equal(MATCHES_APP('Launch Helper', 'C:\\Tools\\Other.exe', 'teams'), false);
ASSERT.equal(MATCHES_APP('anything', 'C:\\Tools\\anything.exe', '   '), false);
ASSERT.equal(CONTAINS_APP('Launch Helper', 'C:\\Program Files\\Microsoft VS Code\\Code.exe', 'code.exe'), true);
ASSERT.equal(CONTAINS_APP('Launch Helper', 'C:\\Tools\\ms-teams.exe', 'teams'), true);
ASSERT.equal(CONTAINS_APP('Launch Helper', 'C:\\Tools\\TAME Sort Utility.exe', 'teams'), false);

/** 部分一致側の 1 件。仕切りより前に残る */
const PARTIAL_A = [
	{
		// 部分一致したアプリ ID
		appId: 'a-teams',
		// 所属グループ ID。仕切り判定には使わない
		groupId: 'g1',
		// 表示ラベル。グループ名とアプリ名
		label: 'MS365：Microsoft Teams'
	}
];
/** もう 1 件の部分一致。複数件でも仕切りは 1 本 */
const PARTIAL_B = [
	{
		// 短い名前の部分一致
		appId: 'a-short',
		// partialA と同じグループ
		groupId: 'g1',
		// ファイル名に近い表示ラベル
		label: 'MS365：ms-teams'
	}
];
/** 文字の出現だけで一致した件。部分一致の後ろに置く */
const OTHER_A   = [
	{
		// 部分一致ではないアプリ ID
		appId: 'a-edge',
		// 別グループ
		groupId: 'g2',
		// 連続文字列 teams は含まないラベル
		label: 'Web：Microsoft Edge TMS'
	}
];

/** 部分一致だけ。仕切りは入らない */
const MERGED_PARTIAL_ONLY = MERGE_SEARCH_GROUPS(PARTIAL_A, []);
/** 文字一致だけ。仕切りは入らない */
const MERGED_OTHER_ONLY   = MERGE_SEARCH_GROUPS([], OTHER_A);
/** 両方あるとき仕切りが 1 本入る */
const MERGED_BOTH         = MERGE_SEARCH_GROUPS(PARTIAL_A, OTHER_A);
/** 部分一致が複数でも仕切りは 1 本 */
const MERGED_MULTI        = MERGE_SEARCH_GROUPS([...PARTIAL_A, ...PARTIAL_B], OTHER_A);

ASSERT.equal(MERGED_PARTIAL_ONLY.length, 1);
ASSERT.equal(MERGED_PARTIAL_ONLY[0].appId, 'a-teams');
ASSERT.equal(MERGED_OTHER_ONLY.length, 1);
ASSERT.equal(MERGED_OTHER_ONLY[0].appId, 'a-edge');
ASSERT.equal(MERGED_BOTH.length, 3);
ASSERT.equal(MERGED_BOTH[0].appId, 'a-teams');
ASSERT.equal(MERGED_BOTH[1].type, 'separator');
ASSERT.equal(MERGED_BOTH[2].appId, 'a-edge');
ASSERT.equal(MERGED_MULTI.length, 4);
ASSERT.equal(MERGED_MULTI[0].appId, 'a-teams');
ASSERT.equal(MERGED_MULTI[1].appId, 'a-short');
ASSERT.equal(MERGED_MULTI[2].type, 'separator');
ASSERT.equal(MERGED_MULTI[3].appId, 'a-edge');

console.log('Search tests passed');
