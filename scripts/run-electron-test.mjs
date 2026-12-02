/**
 * 引数のテストスクリプトを Electron で実行する
 * テストファイル以外は変更しない
 * 終了コードは子プロセスの終了コード。引数が無いときは例外になり 1
 * @file
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import FS from 'node:fs';
import OS from 'node:os';
import PATH from 'node:path';

/** このファイルの URL から require する。ESM のまま Electron の実体パスを取る */
const REQUIRE       = createRequire(import.meta.url);
/** Electron 実行ファイル。ELECTRON_RUN_AS_NODE が無い状態でテストを起動する */
const ELECTRON_PATH = REQUIRE('electron');
/** 実行するテストスクリプト。未指定なら起動しない */
const TARGET        = process.argv[2];
/** 子プロセスへ渡す環境。ELECTRON_RUN_AS_NODE は直後に消す */
const CHILD_ENV     = { ...process.env };

// テストスクリプトが無いときは起動せず例外にする。終了コードは 1
if (!TARGET) {
	throw new Error('Electron test target is required');
}

delete CHILD_ENV.ELECTRON_RUN_AS_NODE;

/** 起動結果。error があるときはプロセスを開始できていない。status が null のときはシグナル死 */
const RESULT = spawnSync(ELECTRON_PATH, ['--in-process-gpu', '--disable-gpu', '--disable-software-rasterizer', '--no-sandbox', PATH.resolve(TARGET)], {
	// ELECTRON_RUN_AS_NODE を消した環境
	env: CHILD_ENV,
	// テストの標準入出力をそのまま親へ出す
	stdio: 'inherit',
	// コンソールウィンドウを出さない
	windowsHide: true
});

/** OS の一時ディレクトリ。この直下のテスト用フォルダだけ消す */
const TEMP_ROOT = PATH.resolve(OS.tmpdir());

// 一時ディレクトリ直下の名前。テスト接頭辞以外は触らない
for (const ENTRY of FS.readdirSync(TEMP_ROOT)) {
	// 行ドラッグ、UI、アイコンキャッシュの接頭辞のどれでもないとき残す。一つでも一致すると削除候補になる
	if (!ENTRY.startsWith('tms-app-launcher-row-drag-') && !ENTRY.startsWith('tms-app-launcher-ui-') && !ENTRY.startsWith('tms-al-icon-cache-')) {
		continue;
	}

	// 削除候補の絶対パス。一時ディレクトリの外へ出ていないかを次で確認する
	const CANDIDATE = PATH.resolve(TEMP_ROOT, ENTRY);

	// 解決後も一時ディレクトリ直下のときだけ消す
	if (PATH.dirname(CANDIDATE) === TEMP_ROOT) {
		try {
			FS.rmSync(CANDIDATE, {
				// 中のファイルも消す
				recursive: true,
				// 既に無い場合はエラーにしない
				force: true,
				// ロックで失敗したときの再試行回数
				maxRetries: 3
			});
		} catch (error) {
			console.warn(`Could not remove test directory: ${CANDIDATE}`, error);
		}
	}
}

// 起動そのものが失敗したときはその例外で落とす。テスト本体の終了コードより先に見る
if (RESULT.error) {
	throw RESULT.error;
}

process.exit(RESULT.status ?? 1);
