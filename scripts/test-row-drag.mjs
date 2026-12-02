/**
 * アプリ行のドラッグ並び替えを Electron 上で検証する
 * 一時 userData 以外は変更しない。終了コード 0 は成功、失敗は 1
 * @file
 */
import PATH from 'node:path';
import FS from 'node:fs';
import OS from 'node:os';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { RegisterIpcHandlers } from '../dist/main/ipc.js';

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

/** リポジトリルート。dist の画面と preload をここから読む */
const ROOT_DIR      = PATH.resolve(PATH.dirname(fileURLToPath(import.meta.url)), '..');
/** このテスト専用の userData。本番の保存先は指さない */
const USER_DATA_DIR = FS.mkdtempSync(PATH.join(OS.tmpdir(), 'tms-app-launcher-row-drag-'));
/** launcher-data.json を置く data。userData の直下 */
const DATA_DIR      = PATH.join(USER_DATA_DIR, 'data');

app.setPath('userData', USER_DATA_DIR);
FS.mkdirSync(DATA_DIR, { recursive: true });
FS.writeFileSync(
	PATH.join(DATA_DIR, 'launcher-data.json'),
	JSON.stringify(
		{
			schemaVersion: 1,
			settings: {
				toggleInitialState: 'expandAll',
				groupExpandedStates: { 'g-test': true },
				window: { width: 720, height: 720 },
				appearance: 'light',
				launchBehavior: 'stay',
				rememberWindowSizeOnLaunch: false,
				paneCount: 1,
				uncategorizedPane: 'left'
			},
			groups: [{ id: 'g-test', name: 'テスト', order: 0, isUncategorized: false, pane: 'left' }],
			apps: [
				{ id: 'a-one', name: 'One', path: 'C:\\Windows\\System32\\notepad.exe', args: '', workingDir: '', iconMode: 'auto', customIconPath: '', groupId: 'g-test', order: 0 },
				{ id: 'a-two', name: 'Two', path: 'C:\\Windows\\System32\\calc.exe', args: '', workingDir: '', iconMode: 'auto', customIconPath: '', groupId: 'g-test', order: 1 }
			]
		},
		null,
		2
	),
	'utf8'
);

app.whenReady()
	.then(async () => {
		RegisterIpcHandlers();

		// 画面を載せる非表示ウィンドウ。テストが終わったら破棄する
		const WIN = new BrowserWindow({
			// テスト中はウィンドウを出さない
			show: false,
			// ランチャー本体と同じタイトルバーなし
			titleBarStyle: 'hidden',
			// 描画プロセスの隔離。preload だけが launcherApi を渡す
			webPreferences: {
				// ビルド済み preload
				preload: PATH.join(ROOT_DIR, 'dist/preload/preload.js'),
				// ページから Node を直接触らせない
				contextIsolation: true,
				// レンダラーをサンドボックスにする
				sandbox: true
			}
		});

		await WIN.loadFile(PATH.join(ROOT_DIR, 'dist/renderer/index.html'));
		await new Promise((resolve) => setTimeout(resolve, 1500));

		// ページ内で並べ替えを実行した結果。失敗時は error が入る
		const RESULT = await WIN.webContents.executeJavaScript(`(async () => {
		// 画面上のアプリ行。2 件未満では入れ替えを見ない
		const ROWS = [...document.querySelectorAll('.tms-al-app-row')];
		// 行が 2 件未満では入れ替えを検証できない
		if (ROWS.length < 2) return {
			// 失敗理由。行数が足りない
			error: 'need 2+ rows',
			// 実際の行数
			count: ROWS.length
		};

		// 先頭行。これをリストの末尾側へ動かす
		const FIRST = ROWS[0];
		// 移動前のアプリ ID。DOM 順
		const BEFORE = ROWS.map((r) => r.getAttribute('data-app-id'));
		// 行の親リスト。無いときは並べ替えできない
		const LIST = FIRST.parentElement;
		// 行の親リストが無いときは並べ替えできない
		if (!LIST) return {
			// 失敗理由。アプリ一覧が無い
			error: 'no app list'
		};

		TMS_AL.RowDrag._placeInList(LIST, FIRST, 10000, '.tms-al-app-row');
		await TMS_AL.ScreenMain.RecalculateOrdersFromDom();

		// 移動後のアプリ ID。DOM 順。先頭が変わっていれば成功
		const AFTER = [...document.querySelectorAll('.tms-al-app-row')].map((r) => r.getAttribute('data-app-id'));
		return {
			// 移動前の ID 順
			before: BEFORE,
			// 移動後の ID 順
			after: AFTER,
			// 先頭 ID が変わったか。変わらなければ失敗
			moved: BEFORE[0] !== AFTER[0],
		};
	})()`);

		// 失敗、または先頭行が動いていないときはテスト失敗。どちらか一方で足りる
		if (RESULT.error || !RESULT.moved) {
			throw new Error(`Row drag test failed: ${JSON.stringify(RESULT)}`);
		}

		console.log('Row drag test passed');
		WIN.destroy();
		app.quit();
	})
	.catch((error) => {
		console.error(error);
		app.exit(1);
	});
